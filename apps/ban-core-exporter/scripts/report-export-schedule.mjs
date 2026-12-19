import { pathToFileURL } from 'node:url'

/** Decisions use Paris civil dates even when the scheduler host runs in UTC. */
export const scheduledReportExports = (date = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris',
      weekday: 'short',
      day: 'numeric',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  )
  if (parts.weekday !== 'Mon') return []
  return Number(parts.day) <= 7 ? ['full', 'diff'] : ['diff']
}

export const requestScheduledReportExports = async (
  env = process.env,
  args = process.argv.slice(2),
  request = fetch,
  date = new Date(),
) => {
  const url = new URL(env.BAN_REPORT_API_URL ?? 'http://127.0.0.1:3000')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Use HTTPS or an explicit loopback development endpoint')
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('Invalid API URL')
  if (!env.BAN_REPORT_TOKEN) throw new Error('BAN_REPORT_TOKEN is required')
  const departments = [...new Set((env.BAN_REPORT_DEPARTMENTS ?? '').split(','))]
  if (
    departments.length < 1 ||
    departments.length > 10 ||
    departments.some((value) => !/^(?:[0-9]{2,3}|2[AB])$/.test(value))
  ) {
    throw new Error('BAN_REPORT_DEPARTMENTS must contain one to ten department codes')
  }
  const kinds =
    args.length === 1 && args[0] === '--scheduled'
      ? scheduledReportExports(date)
      : args.length === 2 && args[0] === '--type' && ['full', 'diff'].includes(args[1])
        ? [args[1]]
        : null
  if (!kinds) throw new Error('Use --scheduled or --type full|diff')
  for (const kind of kinds) {
    const target = new URL(`/api/data/change-reports/${kind}/${departments.join(',')}`, url)
    const response = await request(target, {
      headers: { Authorization: `Bearer ${env.BAN_REPORT_TOKEN}` },
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    })
    if (response.status !== 202) throw new Error('Report export request was not accepted')
  }
  return kinds
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  requestScheduledReportExports()
    .then((kinds) => {
      console.info(`Demandes d’export acceptées : ${kinds.join(', ') || 'aucune échéance'}`)
    })
    .catch(() => {
      console.error('Échec de la demande d’export de signalements')
      process.exitCode = 1
    })
}
