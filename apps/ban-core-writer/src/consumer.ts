import { setTimeout as pause } from 'node:timers/promises'

import type { Pool } from 'pg'

import { type BalMessage, type PublishBroker, publishConfirmed } from '@ban/rabbitmq'

import { type DepositProgress, parseWriterMessage, withDeposit } from './deposit.js'
import { isPermanentWriterError } from './errors.js'
import { publications } from './publications.js'

export type Acknowledge = (error?: Error, recovery?: { strategy: 'nack'; requeue: true }) => void

export function createWriterConsumer(
  pool: Pool,
  broker: PublishBroker,
  process: (message: BalMessage, progress: DepositProgress) => Promise<void>,
  options: {
    wait?: (ms: number) => Promise<unknown>
    now?: () => number
    receive?: typeof withDeposit
    report?: (event: string) => void
  } = {},
) {
  const receive = options.receive ?? withDeposit
  const now = options.now ?? Date.now
  const wait = options.wait ?? pause
  const transfer = (content: unknown, attempt: number, quarantine: boolean) =>
    publishConfirmed(broker, quarantine ? publications.quarantine : publications.retry, content, {
      'writer-attempt': attempt,
    })

  return async (content: unknown, incoming: unknown, acknowledge: Acknowledge) => {
    try {
      let message: BalMessage
      try {
        message = parseWriterMessage(content)
      } catch (error) {
        if (!isPermanentWriterError(error)) throw error
        await transfer(content, 0, true)
        return acknowledge()
      }
      try {
        await receive(pool, message, async (progress) => {
          const { client, deposit } = progress
          if (deposit.completed) return
          if (deposit.disposition === 'quarantine') {
            await transfer(message, deposit.retry_count, true)
            return
          }
          const attempt = incoming === undefined ? 0 : incoming
          if (!Number.isInteger(attempt) || Number(attempt) < 0 || Number(attempt) > 3) {
            await transfer(message, deposit.retry_count, true)
            return
          }
          if (
            attempt !== deposit.retry_count ||
            (deposit.disposition === 'waiting' && Number(deposit.due_at) > now())
          ) {
            // Livraison ancienne ou trop tôt : retransfert du même essai, sans budget neuf.
            await transfer(message, deposit.retry_count, false)
            return
          }
          await client.query("UPDATE ban.writer_deposit SET disposition='ready' WHERE id=$1", [
            message.id,
          ])
          try {
            await process(message, progress)
          } catch (error) {
            const quarantine = isPermanentWriterError(error) || deposit.retry_count === 3
            const next = quarantine ? deposit.retry_count : deposit.retry_count + 1
            await client.query(
              'UPDATE ban.writer_deposit SET retry_count=$2, disposition=$3, due_at=$4 WHERE id=$1',
              [
                message.id,
                next,
                quarantine ? 'quarantine' : 'waiting',
                quarantine ? null : new Date(now() + 30_000),
              ],
            )
            await transfer(message, next, quarantine)
          }
        })
      } catch (error) {
        // Un conflit d'identité ne doit jamais changer le reçu du dépôt original.
        if (!isPermanentWriterError(error)) throw error
        await transfer(message, 0, true)
      }
    } catch {
      options.report?.('transfer-or-journal-unavailable')
      // Conservation de l'original : la pause précède un NACK explicite avec remise en file.
      await wait(30_000)
      acknowledge(new Error('Writer transfer or journal unavailable'), {
        strategy: 'nack',
        requeue: true,
      })
      return
    }
    acknowledge()
  }
}
