import { expect, it, vi } from 'vitest'

import { createDestinationPolicy, parseDestinationExceptions } from './destinations.js'

it('rejects all nonpublic IPv4/IPv6 including encapsulation and special ranges', async () => {
  const policy = createDestinationPolicy()
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '198.18.0.1',
    '192.0.2.1',
    '0.2.3.4',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '64:ff9b::a00:1',
    '64:ff9b:1::1',
    '2002:a00:1::',
    '2001:db8::1',
    '3fff::1',
    '5f00::1',
    '4000::1',
    '6000::1',
    'a000::1',
    'f000::1',
    '1000::1',
  ]) {
    await expect(policy(`https://${ip.includes(':') ? `[${ip}]` : ip}/hook`)).rejects.toThrow(
      'refused',
    )
  }
})
it('checks every DNS answer and rechecks on every admission or attempt', async () => {
  const resolve = vi
    .fn()
    .mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
    .mockResolvedValueOnce([
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])
  const policy = createDestinationPolicy([], resolve)
  expect((await policy('https://webhook.example.test/path')).address).toBe('8.8.8.8')
  await expect(policy('https://webhook.example.test/path')).rejects.toThrow('refused')
  expect(resolve).toHaveBeenCalledTimes(2)
})
it('allows only exact server exceptions and refuses credentials or client-defined bypasses', async () => {
  const policy = createDestinationPolicy([
    { origin: 'http://127.0.0.1:12345', addresses: ['127.0.0.1'] },
  ])
  expect((await policy('http://127.0.0.1:12345/hook')).address).toBe('127.0.0.1')
  for (const url of [
    'http://127.0.0.1:12346/hook',
    'https://fixture:secret@webhook.example.test/',
    'http://webhook.example.test',
    'broken-sensitive-fixture',
  ])
    await expect(policy(url)).rejects.toThrow(/^Webhook destination refused$/)
  expect(() =>
    parseDestinationExceptions([{ origin: 'http://*.example.test', addresses: ['*'] }]),
  ).toThrow('refused')
})
