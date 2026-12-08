import type Cursor from 'pg-cursor';

import type { BanFormatter } from '../types.js';
import { writeChunk, type WritableTarget } from './write-chunk.js';

function readCursor(cursor: Cursor, size: number) {
  return new Promise<Record<string, unknown>[]>((resolve, reject) => {
    cursor.read(size, (error, rows) => (error ? reject(error) : resolve(rows as Record<string, unknown>[])));
  });
}

export function closeCursor(cursor: Cursor | null) {
  return new Promise(resolve => {
    if (!cursor) {
      resolve(false);
      return;
    }

    try {
      cursor.close(() => resolve(true));
    } catch {
      resolve(false);
    }
  });
}

export async function streamCursorData({
  cursor,
  fetchSize,
  dataName,
  output,
  banFormatter,
  signal,
}: {
  cursor: Cursor;
  fetchSize: number;
  dataName: string;
  output: WritableTarget;
  banFormatter: BanFormatter;
  signal?: AbortSignal;
}) {
  const stats: Record<string, number> = {
    count: 0,
  };

  while (true) {
    signal?.throwIfAborted();
    const rows = await readCursor(cursor, fetchSize);
    signal?.throwIfAborted();
    if (!rows.length) {
      break;
    }

    for (const row of rows) {
      const line = row[dataName];

      if ((line === null || line === undefined)) {
        continue;
      }

      const objLineRaw = typeof line === 'string' ? JSON.parse(line) : {};
      const objLine = banFormatter(objLineRaw);

      if (!objLine) {
        continue;
      }

      await writeChunk(output, `${JSON.stringify(objLine)}\n`, signal);

      stats.count += 1;

      if (typeof objLine === 'object') {
        const event = 'event' in objLine ? objLine.event : undefined;
        if (typeof event === 'string') {
          stats[event] = (stats[event] || 0) + 1;
        }
      }
    }
  }

  return stats;
}
