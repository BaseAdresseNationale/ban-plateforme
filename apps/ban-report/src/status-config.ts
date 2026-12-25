export interface StatusConfiguration {
  mongoUri: string
  mongoDb: string
  depotUrl: string
}

export function statusConfiguration(
  environment: NodeJS.ProcessEnv,
): StatusConfiguration | undefined {
  const mongoUri = environment.BAN_REPORT_LOOKUP_MONGO_URI
  const mongoDb = environment.BAN_REPORT_LOOKUP_MONGO_DB
  const depotUrl = environment.API_DEPOT_URL
  if ([mongoUri, mongoDb, depotUrl].every((value) => value === undefined || value === ''))
    return undefined
  if (
    !mongoUri ||
    !/^mongodb(?:\+srv)?:\/\//.test(mongoUri) ||
    !mongoDb ||
    !/^[A-Za-z0-9_-]{1,63}$/.test(mongoDb) ||
    !depotUrl
  )
    throw new Error('Invalid commune status configuration')
  return { mongoUri, mongoDb, depotUrl }
}
