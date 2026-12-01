import { describe, expect, it, vi } from 'vitest'

import { createReportExportConsumer } from './consumer.js'
import { reportPublications } from './rabbitmq.config.js'
import { reportExportCommand } from './test-support.js'

describe('report export message recovery', () => {
  it('acknowledges a completed export without recovery publication', async () => {
    const execute = vi.fn().mockResolvedValue('success')
    const publish = vi.fn()
    const ack = vi.fn()
    await createReportExportConsumer({ execute, publish })(reportExportCommand, 0, ack)
    expect(execute).toHaveBeenCalledWith(reportExportCommand)
    expect(publish).not.toHaveBeenCalled()
    expect(ack).toHaveBeenCalledWith()
  })

  it('confirms the retry publication before acknowledging the original', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('fixture temporary failure'))
    const ack = vi.fn()
    const publish = vi.fn().mockImplementation(async () => {
      expect(ack).not.toHaveBeenCalled()
    })
    await createReportExportConsumer({ execute, publish })(reportExportCommand, 1, ack)
    expect(publish).toHaveBeenCalledWith(reportPublications.retry, reportExportCommand, {
      'report-export-attempts': 2,
    })
    expect(ack).toHaveBeenCalledWith()
  })

  it('quarantines invalid and exhausted commands', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('fixture failure'))
    const publish = vi.fn()
    const ack = vi.fn()
    await createReportExportConsumer({ execute, publish })(reportExportCommand, 3, ack)
    expect(publish).toHaveBeenCalledWith(reportPublications.failed, {
      reason: 'retry-exhausted',
      original: reportExportCommand,
    })
    publish.mockClear()
    execute.mockClear()
    await createReportExportConsumer({ execute, publish })({ invalid: true }, 0, ack)
    expect(execute).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledWith(reportPublications.failed, {
      reason: 'invalid-command',
      original: { invalid: true },
    })
  })

  it('requeues the original if recovery publication fails', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('fixture failure'))
    const publish = vi.fn().mockRejectedValue(new Error('fixture broker unavailable'))
    const ack = vi.fn()
    await createReportExportConsumer({ execute, publish })(reportExportCommand, 0, ack)
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
})
