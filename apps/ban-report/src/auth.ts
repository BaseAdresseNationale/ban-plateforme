import { timingSafeEqual } from 'node:crypto'

export const validInternalToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value)

export const authorized = (header: string | undefined, token: string): boolean => {
  if (!validInternalToken(token)) return false
  const match = /^Token ([A-Za-z0-9_-]{32,128})$/i.exec(header ?? '')
  if (!match) return false
  const left = Buffer.from(match[1])
  const right = Buffer.from(token)
  return left.length === right.length && timingSafeEqual(left, right)
}
