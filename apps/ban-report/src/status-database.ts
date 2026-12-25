import type { Database, DatabaseClient, QueryResult } from './repository.js'

// Le délai réseau couvre aussi l’acquisition et les commandes de transaction.
export function createStatusDatabase(
  database: Pick<Database, 'connect'>,
  signal: AbortSignal,
): Pick<Database, 'query'> {
  return {
    async query(sql, values): Promise<QueryResult> {
      signal.throwIfAborted()
      let client: DatabaseClient | undefined
      let discard = false
      let abort!: () => void
      const deadline = new Promise<never>((_, reject) => {
        abort = () => reject(new Error('Status read deadline exceeded'))
        signal.addEventListener('abort', abort, { once: true })
      })
      const read = async () => {
        const connection = await database.connect()
        if (signal.aborted) {
          connection.release()
          throw new Error('Status read deadline exceeded')
        }
        client = connection
        const send = (statement: string, params?: unknown[]) => {
          signal.throwIfAborted()
          return params === undefined
            ? connection.query(statement)
            : connection.query(statement, params)
        }
        try {
          await send('BEGIN READ ONLY')
          await send("SET LOCAL statement_timeout = '3000ms'")
          await send("SET LOCAL lock_timeout = '1000ms'")
          const result = await send(sql, values)
          await send('COMMIT')
          return result
        } catch (error) {
          if (!signal.aborted) {
            try {
              await send('ROLLBACK')
            } catch {
              discard = true
            }
          }
          throw error
        }
      }
      try {
        return await Promise.race([read(), deadline])
      } finally {
        signal.removeEventListener('abort', abort)
        // pg-pool détruit le client si une commande est encore en vol ou l’état incertain.
        client?.release(signal.aborted || discard)
      }
    },
  }
}
