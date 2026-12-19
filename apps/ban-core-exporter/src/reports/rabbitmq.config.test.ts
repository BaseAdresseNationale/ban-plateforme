import { describe, expect, it } from 'vitest'

import { reportPublications, reportRabbitConfig, reportSubscriptions } from './rabbitmq.config.js'

describe('report exporter messaging', () => {
  it('routes retries back only to the report export input queue', () => {
    const input = reportRabbitConfig.subscriptions[reportSubscriptions.requested].queue
    const retry = reportRabbitConfig.publications[reportPublications.retry].queue
    expect(reportRabbitConfig.queues[retry].options).toMatchObject({
      messageTtl: 30_000,
      deadLetterExchange: '',
      deadLetterRoutingKey: input,
    })
    expect(reportRabbitConfig.bindings.reportExportInput).toMatchObject({
      source: 'ban.commands',
      destination: input,
      bindingKey: 'report.export.requested',
    })
  })

  it('requires persistent routable confirms for retry and quarantine publications', () => {
    for (const publication of Object.values(reportRabbitConfig.publications)) {
      expect(publication).toMatchObject({
        confirm: true,
        options: { persistent: true, mandatory: true },
      })
    }
  })
})
