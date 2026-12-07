import ms from 'ms'
import {purgeExpiredSessions} from '../session/models.js'

const REGISTRATION_RETRY_DELAY_MS = ms('1h')

// A worker that keeps running without this schedule would keep sessions past their retention: retried until it lands.
export function schedulePurgeSessions(purgeQueue) {
  return purgeQueue.add({}, {jobId: 'purgeSessionsJobId', repeat: {every: ms('1d')}, removeOnComplete: true})
    .then(() => console.log('[worker] Cron purge-sessions enregistré (tous les jours)'))
    .catch(error => {
      console.error(`[worker] Enregistrement du cron purge-sessions impossible, nouvel essai dans 1 h : ${error.message}`)
      setTimeout(() => schedulePurgeSessions(purgeQueue), REGISTRATION_RETRY_DELAY_MS)
    })
}

// Errors are rethrown so that Bull marks the job as failed instead of reporting a silent success.
export default async function purgeSessionsConsumer() {
  try {
    const count = await purgeExpiredSessions(new Date())
    console.log(`[purge-sessions] ${count} session(s) supprimée(s)`)
  } catch (error) {
    console.error(`[purge-sessions] échec : ${error.message}`)
    throw error
  }
}
