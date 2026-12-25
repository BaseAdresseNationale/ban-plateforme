import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { publishConfirmed } from '@ban/rabbitmq'

import { createMerger } from './consumer.js'
import { bodyCleanupIntervalSeconds, createMongoMergerStore } from './mongoStore.js'
import {
  publications,
  rabbitmqConfig,
  reportExchange,
  subscriptions,
  withReports,
} from './rabbitmq.config.js'
import { blockageEvent } from './report.js'

export async function startMerger() {
  const url = process.env.MERGER_MONGO_URL
  const database = process.env.MERGER_MONGO_DB
  if (!url || !database) throw new Error('MERGER_MONGO_URL et MERGER_MONGO_DB sont requis')
  const retention = process.env.MERGER_BODY_RETENTION_SECONDS ?? '0'
  const retentionSeconds = Number(retention)
  if (!/^\d+$/.test(retention) || retentionSeconds > 2_147_483_647) {
    throw new Error('MERGER_BODY_RETENTION_SECONDS doit être un entier de 0 à 2147483647')
  }

  const stall = process.env.MERGER_STALL_SECONDS ?? '3600'
  if (!/^[1-9]\d*$/.test(stall) || Number(stall) > 2_147_483_647) {
    throw new Error('MERGER_STALL_SECONDS doit être un entier de 1 à 2147483647')
  }

  const exchange = reportExchange(process.env)
  const client = new MongoClient(url)
  try {
    await client.connect()
    const store = createMongoMergerStore(client.db(database), retentionSeconds)
    await store.initializeCleanup()
    const broker = await rascal.BrokerAsPromised.create(
      exchange ? withReports(exchange) : rabbitmqConfig,
    )
    broker.on('error', () => console.error('[merger] Courtier indisponible'))
    try {
      const subscription = await broker.subscribe(subscriptions.balEnriched)
      const merge = createMerger(store, broker)
      subscription.on('message', (message, content, acknowledge) =>
        merge(message.fields.routingKey, content, acknowledge),
      )
    } catch (error) {
      await broker.shutdown()
      throw error
    }

    async function monitorDeposits() {
      try {
        const detected = await store.detectStalls(Number(stall))
        if (detected) console.warn('[merger] Dépôts en attente prolongée', { detected })
      } catch {
        console.error('[merger] Détection des dépôts en attente indisponible')
      }
      if (exchange) {
        try {
          await store.reportBlockages((item, missing) =>
            publishConfirmed(broker, publications.report, blockageEvent(item, missing)),
          )
        } catch {
          console.error('[merger] Signalement différé')
        }
      }
      setTimeout(() => void monitorDeposits(), bodyCleanupIntervalSeconds * 1_000).unref()
    }
    void monitorDeposits()

    async function cleanPublishedBodies() {
      try {
        const summary = await store.cleanPublishedBatch()
        if (summary.failed || summary.overdue) {
          console.error('[merger] Nettoyage périodique incomplet', summary)
        } else if (summary.cleaned) console.log('[merger] Nettoyage périodique terminé', summary)
      } catch {
        console.error('[merger] Nettoyage périodique indisponible')
      } finally {
        setTimeout(() => void cleanPublishedBodies(), bodyCleanupIntervalSeconds * 1_000).unref()
      }
    }

    void cleanPublishedBodies()
    console.log('[merger] En écoute...')
  } catch (error) {
    await client.close()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startMerger()
  } catch {
    console.error('[merger] Démarrage impossible : vérifier la configuration du merger')
    process.exitCode = 1
  }
}
