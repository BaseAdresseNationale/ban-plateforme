import { lookup } from 'node:dns/promises'
import { open } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'

import ipaddr from 'ipaddr.js'

export class UnsafeDestination extends Error {}
export interface DestinationException {
  origin: string
  addresses: string[]
}
export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>
// Complément des plages spéciales IANA non connues de la version embarquée du parseur.
const special = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['198.18.0.0', 15],
] as const)
  special.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
] as const)
  special.addSubnet(network, prefix, 'ipv6')
const fail = () => new UnsafeDestination('Webhook destination refused')
function address(raw: string) {
  if (!isIP(raw)) throw fail()
  return ipaddr.process(raw)
}
export function parseDestinationExceptions(input: unknown): DestinationException[] {
  if (!Array.isArray(input) || input.length > 100) throw fail()
  const origins = new Set<string>()
  return input.map((item: unknown) => {
    if (!item || typeof item !== 'object') throw fail()
    const row = item as Record<string, unknown>
    if (
      Object.keys(row).sort().join(',') !== 'addresses,origin' ||
      typeof row.origin !== 'string' ||
      !Array.isArray(row.addresses) ||
      row.addresses.length < 1 ||
      row.addresses.length > 16
    )
      throw fail()
    const url = parseUrl(row.origin)
    if (url.origin !== row.origin || origins.has(url.origin)) throw fail()
    const addresses = row.addresses.map((value: unknown) => {
      if (typeof value !== 'string') throw fail()
      return address(value).toString()
    })
    origins.add(url.origin)
    return { origin: url.origin, addresses }
  })
}
export async function loadDestinationExceptions(path?: string) {
  if (!path) return []
  let file: Awaited<ReturnType<typeof open>> | undefined
  try {
    file = await open(path, 'r')
    if (!(await file.stat()).isFile()) throw fail()
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 64 * 1024) throw fail()
    return parseDestinationExceptions(JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')))
  } catch {
    throw new Error('Invalid webhook destination configuration')
  } finally {
    await file?.close()
  }
}
function parseUrl(input: string) {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw fail()
  }
  if (
    input.length > 500 ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw fail()
  return url
}
export function createDestinationPolicy(
  exceptions: readonly DestinationException[] = [],
  resolve: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
) {
  const allowed = parseDestinationExceptions(exceptions)
  return async (input: string) => {
    const url = parseUrl(input)
    const exception = allowed.find((item) => item.origin === url.origin)
    if (url.protocol !== 'https:' && !exception) throw fail()
    const host = url.hostname.replace(/^\[|\]$/g, '')
    let records: { address: string; family: number }[]
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      records = isIP(host)
        ? [{ address: host, family: isIP(host) }]
        : await Promise.race([
            resolve(host),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(fail()), 3000)
              timer.unref()
            }),
          ])
    } catch {
      throw fail()
    } finally {
      clearTimeout(timer)
    }
    if (!records.length || records.length > 64) throw fail()
    for (const record of records) {
      const ip = address(record.address)
      if (
        (ip.range() !== 'unicast' ||
          special.check(ip.toString(), ip.kind()) ||
          (ip instanceof ipaddr.IPv6 && !ip.match(ipaddr.IPv6.parse('2000::'), 3))) &&
        !exception?.addresses.includes(ip.toString())
      )
        throw fail()
      if (exception && !exception.addresses.includes(ip.toString())) throw fail()
    }
    // Le transport doit utiliser cette adresse, sans seconde résolution DNS.
    return { url, address: records[0].address, family: isIP(records[0].address) }
  }
}
export type DestinationPolicy = ReturnType<typeof createDestinationPolicy>
