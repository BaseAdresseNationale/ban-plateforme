import type { BrokerAsPromised } from 'rascal';

import { publishConfirmed } from '@ban/rabbitmq';

import { createReportExportConsumer } from './consumer.js';
import { executeReportExport } from './execute.js';
import { reportSubscriptions } from './rabbitmq.config.js';
import type { ReportExportPool } from './types.js';

type Broker = Awaited<ReturnType<typeof BrokerAsPromised.create>>;

export const attachReportExportConsumer = async (broker: Broker, pool: ReportExportPool) => {
  const consume = createReportExportConsumer({
    execute: command => executeReportExport(pool, command),
    publish: (name, value, headers) => publishConfirmed(broker, name, value, headers),
  });
  const subscription = await broker.subscribe(reportSubscriptions.requested);
  subscription.on('message', async (message, content, ack) => {
    await consume(content, message.properties.headers?.['report-export-attempts'], ack);
  });
};
