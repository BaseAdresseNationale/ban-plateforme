import type { BrokerAsPromised } from 'rascal'

export const publishConfirmed = async (
  broker: Pick<BrokerAsPromised, 'publish'>,
  publication: string,
  content: unknown,
  options?: { headers: Record<string, unknown> },
) => {
  const session = await broker.publish(publication, content, options ? { options } : undefined)
  await new Promise<void>((resolve, reject) => {
    session.once('error', () => reject(new Error('Publication failed')))
    session.once('return', () => reject(new Error('Publication unroutable')))
    session.once('success', () => resolve())
  })
}
