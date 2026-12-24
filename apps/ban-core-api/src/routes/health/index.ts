import express from 'express'

const app = express.Router()

type Dependency = 'mongodb' | 'postgresql' | 'rabbitmq'
export type HealthCheck = () => Promise<string[]>

/** Share one in-flight check across concurrent callers. No polling outside /health. */
export function createHealthCheck(
  probes: Partial<Record<Dependency, () => Promise<unknown> | boolean>>,
): HealthCheck {
  let pending: Promise<string[]> | undefined
  const check = async () => {
    const entries = Object.entries(probes)
    const results = await Promise.allSettled(entries.map(async ([, probe]) => probe?.()))
    return results.flatMap((result, index) =>
      result.status === 'rejected' || result.value === false ? [entries[index][0]] : [],
    )
  }
  return () =>
    (pending ??= check().finally(() => {
      pending = undefined
    }))
}

app.get('/ping', (_req, res) => {
  res.status(200).send('pong')
})

app.get('/health', async (req, res) => {
  const health: HealthCheck | undefined = req.app.locals.health
  const unavailable = await health?.()
  if (unavailable?.length) return res.status(503).json({ status: 'degraded', unavailable })
  res.status(200).json({ status: 'ok' })
})

export default app
