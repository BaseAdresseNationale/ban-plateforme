import type { Database, DatabaseClient, QueryResult } from './repository.js'

// Le délai SQL reste local à la transaction de lecture, sans modifier le pool partagé.
export function createStatusDatabase(
  database: Database,
  signal: AbortSignal,
): Pick<Database, 'query'> {
  return {
    async query(sql, values): Promise<QueryResult> {
      signal.throwIfAborted()
      let abandoned = false
      let abort: (() => void) | undefined
      const acquisition = database.connect().then((client) => {
        if (abandoned) client.release()
        return client
      })
      let client: DatabaseClient
      try {
        client = await Promise.race([
          acquisition,
          new Promise<never>((_resolve, reject) => {
            abort = () => {
              abandoned = true
              reject(new Error('Status read deadline exceeded'))
            }
            signal.addEventListener('abort', abort, { once: true })
            if (signal.aborted) abort()
          }),
        ])
      } finally {
        if (abort) signal.removeEventListener('abort', abort)
      }
      try {
        signal.throwIfAborted()
        await client.query('BEGIN READ ONLY')
        await client.query("SET LOCAL statement_timeout = '3000ms'")
        await client.query("SET LOCAL lock_timeout = '1000ms'")
        signal.throwIfAborted()
        const result = await client.query(sql, values)
        signal.throwIfAborted()
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
  }
}
