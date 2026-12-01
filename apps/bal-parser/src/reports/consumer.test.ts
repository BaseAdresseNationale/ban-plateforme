import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { handleReportImport } from './consumer.js'
import { reportPublications } from './rabbitmq.js'

vi.mock('@ban/rabbitmq/pipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ban/rabbitmq/pipeline')>()),
  publishConfirmed: vi.fn(),
}))

const broker = {} as PublishBroker
const command = {
  version: 1,
  importId: '00000000-0000-4000-8000-000000000001',
  sourceId: 'fixture-producer',
  format: 'json',
  receivedAt: '2026-11-17T10:00:00Z',
  payload: JSON.stringify({
    type: 'district',
    operation: 'update',
    targetId: '00000000-0000-4000-8000-000000000002',
    districtId: '00000000-0000-4000-8000-000000000002',
    changes: { inseeCode: '96001' },
  }),
}

describe('handleReportImport', () => {
  beforeEach(() => {
    vi.mocked(publishConfirmed).mockReset()
  })

  it('attend la confirmation de publication avant ACK', async () => {
    let confirm: () => void = () => {}
    vi.mocked(publishConfirmed).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = resolve
        }),
    )
    const ack = vi.fn()
    const pending = handleReportImport(broker, command, ack)
    expect(ack).not.toHaveBeenCalled()
    confirm()
    await pending
    expect(publishConfirmed).toHaveBeenCalledWith(
      broker,
      reportPublications.parsed,
      expect.objectContaining({
        sourceId: command.sourceId,
        reports: expect.any(Array),
        errors: [],
      }),
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('transmet au writer les erreurs métier sans rejouer indéfiniment le fichier', async () => {
    vi.mocked(publishConfirmed).mockResolvedValue()
    const ack = vi.fn()
    await handleReportImport(broker, { ...command, payload: '{malformed' }, ack)
    expect(publishConfirmed).toHaveBeenCalledWith(
      broker,
      reportPublications.parsed,
      expect.objectContaining({
        reports: [],
        errors: [expect.objectContaining({ code: 'invalid_json' })],
      }),
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('place une commande de transport invalide en quarantaine après confirmation', async () => {
    vi.mocked(publishConfirmed).mockResolvedValue()
    const ack = vi.fn()
    await handleReportImport(broker, {}, ack)
    expect(publishConfirmed).toHaveBeenCalledWith(
      broker,
      reportPublications.failed,
      {},
      { 'x-report-parser-attempt': 1 },
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('reprogramme une erreur de publication et borne les reprises', async () => {
    vi.mocked(publishConfirmed)
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce()
    const ack = vi.fn()
    await handleReportImport(broker, command, ack)
    expect(publishConfirmed).toHaveBeenLastCalledWith(broker, reportPublications.retry, command, {
      'x-report-parser-attempt': 1,
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
    vi.mocked(publishConfirmed)
      .mockReset()
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce()
    await handleReportImport(broker, command, ack, { 'x-report-parser-attempt': 3 })
    expect(publishConfirmed).toHaveBeenLastCalledWith(broker, reportPublications.failed, command, {
      'x-report-parser-attempt': 4,
    })
  })

  it('ne confirme pas la réussite si la publication de secours échoue aussi', async () => {
    vi.mocked(publishConfirmed).mockRejectedValue(new Error('Unavailable'))
    const ack = vi.fn()
    await handleReportImport(broker, command, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
  })

  it('ne republie pas un résultat déjà confirmé lorsque ACK échoue', async () => {
    vi.mocked(publishConfirmed).mockResolvedValue()
    const ack = vi.fn().mockRejectedValue(new Error('ACK unavailable'))
    await expect(handleReportImport(broker, command, ack)).rejects.toThrow('ACK unavailable')
    expect(publishConfirmed).toHaveBeenCalledTimes(1)
  })
})
