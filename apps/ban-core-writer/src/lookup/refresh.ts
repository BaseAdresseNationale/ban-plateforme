import { setTimeout as pause } from 'node:timers/promises'

import type { Db } from 'mongodb'

import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

import { AdministrativeCodeChanged } from '../administrative-context.js'
import type { AdministrativeContext } from './contracts.js'

type Cached = {
  _id: string
  revision: number
  lookupRefresh?: { dueAt: Date; attempts: number }
}

export function createRefreshQueue(
  db: Db,
  publish: (context: AdministrativeContext) => Promise<unknown>,
  report: (event: string) => void,
) {
  const cache = db.collection<Cached>('administrativeContexts', {
    readPreference: 'primary',
    writeConcern: { w: 'majority' },
  })

  async function clearPublished(districtId: string, revision: number) {
    await cache.updateOne(
      { _id: districtId, revision: { $lte: revision }, lookupRefresh: { $exists: true } },
      { $unset: { lookupRefresh: '' } },
    )
  }

  async function refresh(context: AdministrativeContext) {
    // Une mise à jour concurrente doit conserver sa propre échéance.
    const key = { _id: context.districtId, revision: context.revision }
    try {
      await publish(context)
    } catch (error) {
      if (error instanceof AdministrativeCodeChanged) {
        report('lookup-new-bal-required')
        await cache.updateOne(
          { ...key, lookupRefresh: { $exists: true } },
          { $set: { 'lookupRefresh.attempts': 4 } },
        )
      }
      throw error
    }
    await clearPublished(context.districtId, context.revision)
  }

  async function sweep(now = new Date()) {
    for (let count = 0; count < 25; count++) {
      const entry = await cache.findOneAndUpdate(
        { 'lookupRefresh.dueAt': { $lte: now }, 'lookupRefresh.attempts': { $lt: 4 } },
        {
          $inc: { 'lookupRefresh.attempts': 1 },
          $set: { 'lookupRefresh.dueAt': new Date(now.getTime() + 300_000) },
        },
        { sort: { 'lookupRefresh.dueAt': 1 }, returnDocument: 'after' },
      )
      if (!entry) return
      const { lookupRefresh, ...context } = entry
      try {
        await refresh(parseAdministrativeContextUpdate(context))
      } catch (error) {
        if (!(error instanceof AdministrativeCodeChanged))
          report(
            lookupRefresh?.attempts === 4 ? 'lookup-refresh-blocked' : 'lookup-refresh-deferred',
          )
      }
    }
  }

  function start() {
    const controller = new AbortController()
    const { signal } = controller
    const running = (async () => {
      while (!signal.aborted) {
        await sweep().catch(() => report('lookup-refresh-unavailable'))
        await pause(60_000, undefined, { signal }).catch(() => {})
      }
    })()
    return () => {
      controller.abort()
      return running
    }
  }
  return { cache, refresh, clearPublished, sweep, start }
}
