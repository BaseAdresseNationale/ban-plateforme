/** Les UUID de même valeur partagent une identité, indépendamment de leur casse. */
export const canonicalBanUuid = (value: string): string =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : value
