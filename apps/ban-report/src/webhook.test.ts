import { expect, it, vi } from 'vitest'

import { UnsafeDestination } from './destinations.js'
import { createWebhookSender, webhookPayload } from './webhook.js'

const event = {
  schemaVersion: 1 as const,
  eventId: 'fixture',
  producer: 'test',
  type: 'operation.changed',
  occurredAt: '2026-01-01T00:00:00Z',
  severity: 'warning' as const,
  message: '{"fixture":true}',
}
it('preserves the text payload without fictitious revision or municipality', () => {
  const body = webhookPayload(event)
  expect(body.text).toContain('**Status:** WARNING')
  expect(body.text).toContain('```json')
  expect(body.text).not.toContain('**COG:**')
  expect(body.text).not.toContain('**Revision:**')
  expect(
    webhookPayload({ ...event, cog: '96001', revisionId: 'fictional-revision', message: 'fixture' })
      .text,
  ).toContain('**Revision:** fictional-revision')
})
it('rechecks destinations for every delivery and returns a sanitized failure before networking', async () => {
  const policy = vi.fn().mockRejectedValue(new UnsafeDestination('private fixture'))
  const sender = createWebhookSender(policy)
  const delivery = {
    id: 'fixture',
    claimToken: 'fixture',
    attempts: 1,
    webhookUrl: 'https://fixture.example.test',
    event,
  }
  expect(await sender(delivery)).toEqual({ ok: false, reason: 'destination_refused' })
  expect(await sender({ ...delivery, attempts: 2 })).toEqual({
    ok: false,
    reason: 'destination_refused',
  })
  expect(policy).toHaveBeenCalledTimes(2)
})
it('pins the authorized IP and does not follow redirects or forward authentication', async () => {
  const { default: https } = await import('node:https')
  const { EventEmitter } = await import('node:events')
  const request = new EventEmitter() as import('node:http').ClientRequest
  request.destroy = vi.fn().mockReturnValue(request)
  const response = new EventEmitter() as import('node:http').IncomingMessage
  response.statusCode = 307
  const transport = vi.spyOn(https, 'request').mockImplementation(((
    url: URL,
    options: import('node:https').RequestOptions,
    callback: (response: import('node:http').IncomingMessage) => void,
  ) => {
    expect(url.hostname).toBe('webhook.example.test')
    const lookup = options.lookup
    expect(lookup).toBeDefined()
    const done = vi.fn()
    lookup?.('other-host', {}, done)
    expect(done).toHaveBeenCalledWith(null, '8.8.8.8', 4)
    expect(options.headers).not.toHaveProperty('authorization')
    expect(options.headers).not.toHaveProperty('x-ban-account-id')
    request.end = (() => {
      queueMicrotask(() => {
        callback(response)
        response.emit('end')
      })
      return request
    }) as typeof request.end
    return request
  }) as typeof https.request)
  try {
    const sender = createWebhookSender(async () => ({
      url: new URL('https://webhook.example.test/hook'),
      address: '8.8.8.8',
      family: 4,
    }))
    expect(
      await sender({
        id: 'fixture',
        claimToken: 'fixture',
        attempts: 1,
        webhookUrl: 'https://webhook.example.test/hook',
        event,
      }),
    ).toEqual({ ok: false, reason: 'http_failure', status: 307 })
    expect(transport).toHaveBeenCalledOnce()
  } finally {
    transport.mockRestore()
  }
})

it('preserves the complete legacy text for optional values, JSON and ordinary messages', () => {
  const cases: [string | null | undefined, string][] = [
    [undefined, '```json\nnull\n```'],
    [null, '```json\nnull\n```'],
    ['{"fixture":true}', '```json\n{\n  "fixture": true\n}\n```'],
    ['Texte fictif', '**Texte fictif**'],
    ['', '****'],
    ['"fictif"', '```json\n"fictif"\n```'],
  ]
  for (const [message, expected] of cases) {
    for (const districtName of [undefined, null, 'Commune fictive']) {
      const body = webhookPayload({
        ...event,
        cog: '2A999',
        revisionId: 'fictional-revision',
        occurredAt: '2026-01-01T00:00:00.000Z',
        districtName,
        message,
      })
      expect(body).toEqual({
        text: `- **COG:** 2A999\n- **Commune:** ${districtName || 'N/A'}\n- **Status:** WARNING\n- **Revision:** fictional-revision\n- **Date:** 2026-01-01T00:00:00.000Z\n\n- **Message :**\n${expected}`,
      })
    }
  }
})
