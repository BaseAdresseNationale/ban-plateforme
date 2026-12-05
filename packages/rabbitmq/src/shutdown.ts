/** Rascal20 exposes a partially initialized broker through the symbol in error.broker. */
export const shutdownFailedBroker = async (error: unknown): Promise<void> => {
  if (
    !error ||
    typeof error !== 'object' ||
    !('broker' in error) ||
    typeof error.broker !== 'symbol'
  )
    return
  const broker = (error as Record<symbol, unknown>)[error.broker]
  if (
    broker &&
    typeof broker === 'object' &&
    'shutdown' in broker &&
    typeof broker.shutdown === 'function'
  )
    await broker.shutdown()
}
