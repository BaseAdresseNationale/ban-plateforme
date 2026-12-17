import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createOrchestrator } from './index.js'
import { publications, rabbitmqConfig } from './rabbitmq.config.js'

function setup() {
  const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
  const broker = {
    config: { publications: rabbitmqConfig.vhosts['/'].publications },
    publish: vi.fn().mockResolvedValue(session),
  }
  const wait = vi.fn().mockResolvedValue(undefined)
  return { broker, session, wait, orchestrate: createOrchestrator(broker, wait) }
}

const input = { id: 'synthetic-bal', rows: [{ __balRowIndex: 0 }], meta: { filename: 'fictive' } }

describe('orchestrator publication', () => {
  it('forwards the original envelope on every delivery and acknowledges after confirmation', async () => {
    const { broker, session, orchestrate } = setup()
    const acknowledge = vi.fn()
    for (let delivery = 0; delivery < 2; delivery++) {
      const transfer = orchestrate(input, acknowledge)
      await Promise.resolve()
      expect(acknowledge).toHaveBeenCalledTimes(delivery)
      session.emit('success')
      await transfer
    }
    expect(broker.publish.mock.calls).toEqual([
      [publications.fanoutEnrichments, input, { options: { headers: {} } }],
      [publications.fanoutEnrichments, input, { options: { headers: {} } }],
    ])
    expect(acknowledge.mock.calls).toEqual([[], []])
  })

  it('requeues a transfer returned by the broker after the retry delay', async () => {
    const { session, wait, orchestrate } = setup()
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const acknowledge = vi.fn()
      const transfer = orchestrate(input, acknowledge)
      await Promise.resolve()
      session.emit('return')
      await transfer
      expect(wait).toHaveBeenCalledExactlyOnceWith(30_000)
      expect(acknowledge).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
        strategy: 'nack',
        requeue: true,
      })
      expect(JSON.stringify(report.mock.calls)).not.toContain(input.id)
    } finally {
      report.mockRestore()
    }
  })
})
