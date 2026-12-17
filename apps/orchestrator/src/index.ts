import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import { type BalMessage, type PublishBroker, publishConfirmed, retryPolicy } from '@ban/rabbitmq'

import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

type Acknowledge = (error?: Error, recovery?: { strategy: 'nack'; requeue: true }) => void

export function createOrchestrator(
  broker: PublishBroker,
  wait: (ms: number) => Promise<unknown> = pause,
) {
  return async (content: BalMessage, acknowledge: Acknowledge) => {
    try {
      await publishConfirmed(broker, publications.fanoutEnrichments, content)
    } catch {
      console.error('[orchestrator] Échec du transfert vers les enrichisseurs')
      await wait(retryPolicy.delayMs)
      acknowledge(new Error('Enrichment dispatch failed'), { strategy: 'nack', requeue: true })
      return
    }
    acknowledge()
  }
}

async function startOrchestrator() {
  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
  const subscription = await broker.subscribe(subscriptions.balParsed)
  const orchestrate = createOrchestrator(broker)
  subscription.on('message', (_message, content: BalMessage, acknowledge) =>
    orchestrate(content, acknowledge),
  )
  console.log('[orchestrator] En écoute...')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startOrchestrator()
  } catch {
    console.error('[orchestrator] Démarrage impossible')
    process.exitCode = 1
  }
}
