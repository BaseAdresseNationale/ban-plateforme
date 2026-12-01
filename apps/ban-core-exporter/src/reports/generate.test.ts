import { Writable } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

import { reportExportQuery, writeReportExport } from './generate.js'
import { reportExportCommand, reportExportFixture } from './test-support.js'
import type { ReportExportClient, ReportExportRow } from './types.js'

const snapshot = '2026-12-01T02:00:00.000Z'
const capture = () => {
  const chunks: string[] = []
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk))
      queueMicrotask(callback)
    },
  })
  return {
    output,
    lines: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  }
}
const clientWithRows = (pages: ReportExportRow[][]) => {
  const query = vi.fn().mockImplementation(async () => ({ rows: pages.shift() ?? [] }))
  return { query, release: vi.fn() } as unknown as ReportExportClient & { query: typeof query }
}

describe('report export streaming', () => {
  it('writes a complete empty stream with zero counters', async () => {
    const target = capture()
    const stats = await writeReportExport(
      clientWithRows([]),
      reportExportCommand,
      snapshot,
      target.output,
      new AbortController().signal,
    )
    expect(stats).toEqual({ count: 0, pending: 0, obsolete: 0, conflict: 0 })
    expect(target.lines()).toEqual([
      {
        meta: {
          note: 'stream-start',
          format: 'ban-change-reports',
          formatVersion: '1.0',
          exportType: 'diff',
          snapshotAt: snapshot,
          departments: ['96'],
        },
      },
      { meta: { note: 'stream-end', generatedAt: expect.any(String), stats } },
    ])
  })

  it('paginates without losing PostgreSQL microseconds and respects backpressure', async () => {
    const page = Array.from({ length: 500 }, (_, index) =>
      reportExportFixture({
        id: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
      }),
    )
    const client = clientWithRows([
      page,
      [
        reportExportFixture({
          id: '33333333-3333-4333-8333-333333333333',
          current: { number: 1, status: 'active' },
        }),
      ],
    ])
    const target = capture()
    const stats = await writeReportExport(
      client,
      reportExportCommand,
      snapshot,
      target.output,
      new AbortController().signal,
    )
    expect(stats).toEqual({ count: 501, pending: 500, obsolete: 1, conflict: 0 })
    expect(client.query).toHaveBeenLastCalledWith(reportExportQuery, [
      ['96'],
      2,
      page[499].received_cursor,
      page[499].id,
      500,
    ])
    expect(target.lines()).toHaveLength(503)
  })

  it('propagates SQL errors and never appends a success closure', async () => {
    const client = clientWithRows([])
    client.query.mockRejectedValue(new Error('fixture SQL failure'))
    const target = capture()
    await expect(
      writeReportExport(
        client,
        reportExportCommand,
        snapshot,
        target.output,
        new AbortController().signal,
      ),
    ).rejects.toThrow('fixture SQL failure')
    expect(target.lines()).toHaveLength(1)
  })
})
