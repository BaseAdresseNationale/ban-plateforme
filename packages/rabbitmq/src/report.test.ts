import { expect, it } from 'vitest'

import { reportTopology } from './report.js'

it('names production resources and permits a fully isolated test namespace', () => {
  expect(reportTopology()).toMatchObject({
    exchange: 'ban.report.events',
    queue: 'ban.report.collect',
    routingKey: 'report.event.v1',
  })
  expect(
    Object.values(reportTopology('test-fictional-report')).filter((name) =>
      name.startsWith('ban.'),
    ),
  ).toEqual([])
})
