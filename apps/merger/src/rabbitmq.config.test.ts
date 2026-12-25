import { expect, it } from 'vitest'

import { rabbitmqConfig, reportExchange, withReports } from './rabbitmq.config.js'

it('selects only the requested destination and requires confirmed routing', () => {
  expect(reportExchange({})).toBeUndefined()
  expect(reportExchange({ BAN_REPORT_ENABLED: '0' })).toBeUndefined()
  expect(() => reportExchange({ BAN_REPORT_ENABLED: 'true' })).toThrow('BAN_REPORT_ENABLED')
  const enabled = { BAN_REPORT_ENABLED: '1' }
  expect(reportExchange(enabled)).toBe('ban.report.events')
  expect(reportExchange({ ...enabled, BAN_REPORT_NAMESPACE: 'fixture' })).toBe('fixture.events')
  expect(reportExchange({ ...enabled, BAN_REPORT_EXCHANGE: 'dedicated' })).toBe('dedicated')
  expect(() => reportExchange({ ...enabled, BAN_REPORT_EXCHANGE: '' })).toThrow()
  const config = withReports('dedicated')
  expect(config.vhosts?.['/'].publications).toMatchObject({
    report: {
      exchange: 'dedicated',
      routingKey: 'report.event.v1',
      confirm: true,
      options: { persistent: true, mandatory: true },
    },
  })
  expect(rabbitmqConfig.vhosts['/'].publications).not.toHaveProperty('report')
})
