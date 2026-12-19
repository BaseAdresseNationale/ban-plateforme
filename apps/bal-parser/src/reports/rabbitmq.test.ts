import { describe, expect, it } from 'vitest'

import { rabbitExchanges, routingKeys } from '@ban/rabbitmq/pipeline'

import { reportPublications, reportSubscriptions, reportTopology } from './rabbitmq.js'

describe('reportTopology', () => {
  it('isole le flux des signalements du pipeline BAL classique', () => {
    expect(reportTopology.bindings.reportImports).toEqual({
      source: rabbitExchanges.commands,
      destination: 'ban.report-parser',
      bindingKey: routingKeys.reportImportRequested,
    })
    expect(reportTopology.subscriptions[reportSubscriptions.imports].queue).toBe(
      'ban.report-parser',
    )
    expect(reportTopology.publications[reportPublications.parsed]).toMatchObject({
      exchange: rabbitExchanges.commands,
      routingKey: routingKeys.reportParsed,
      confirm: true,
      options: { mandatory: true, persistent: true },
    })
  })

  it('raccorde la reprise uniquement à la queue d’entrée et conserve une DLQ durable', () => {
    expect(reportTopology.queues['ban.report-parser.retry']).toMatchObject({
      options: {
        durable: true,
        messageTtl: 30_000,
        deadLetterExchange: '',
        deadLetterRoutingKey: 'ban.report-parser',
      },
    })
    expect(reportTopology.publications[reportPublications.retry]).toMatchObject({
      queue: 'ban.report-parser.retry',
      confirm: true,
      options: { mandatory: true, persistent: true },
    })
    expect(reportTopology.queues['ban.report-parser.dead-letter'].options.durable).toBe(true)
  })
})
