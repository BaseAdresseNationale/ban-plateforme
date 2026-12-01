import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import rascal, { type BrokerAsPromised } from 'rascal';
import express from 'express';
import multer from 'multer';

import { logger } from '@ban/tools';
import { ChangeReportRepository, pgPool } from '@ban/api';

import { parseBalForBan } from './parseBalForBan.js';
import { publications, rabbitmqConfig } from './rabbitmq.config.js';
import { setRabbitMqBroker } from './rabbitmq.broker.js';
import { createReportDemoRouter, demoPrefix } from './demo/router.js';

import dataRoutes from './routes/data/index.js';
import reportRoutes from './routes/reports/index.js';
import { createReportAuthenticator } from './routes/change-reports/auth.js';
import { createReportExportRouter } from './routes/change-reports/exports.js';
import { createChangeReportRouter } from './routes/change-reports/router.js';

const upload = multer({ dest: 'uploads/' });
const app = express();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

let broker: Awaited<ReturnType<typeof BrokerAsPromised.create>>;

const authenticateReports = createReportAuthenticator(pgPool);
app.use(demoPrefix, createReportDemoRouter({
  enabled: process.env.REPORT_DEMO_ENABLED === 'true',
  authenticate: authenticateReports,
  sql: pgPool,
  exportDirectory: process.env.EXPORT_OUTPUT_DIR,
}));
app.use('/api/change-reports', createChangeReportRouter({
  repository: new ChangeReportRepository(pgPool), authenticate: authenticateReports, sql: pgPool,
}));
app.use('/api/data/change-reports', createReportExportRouter({
  sql: pgPool, authenticate: authenticateReports,
}));

app.use(express.json({limit: '20mb'}))

const createBalId = () => `bal--${new Date().toISOString().replaceAll(':', '-')}--${randomUUID()}`;

const createParsedBalMessage = (rows: any[]) => ({
  id: createBalId(),
  rows,
});

app.get('/', (req, res) => {
  res.send('Welcome to the BAN Core API');
});

app.use('/api/data', dataRoutes);
app.use('/api/reports', reportRoutes);


// -------------------------
//-- TEST & INTERNAL ROUTES --
//-------------------------

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.post('/upload-bal', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).send('No file uploaded');

  try {
    const fileStream = fsSync.createReadStream(req.file.path, { encoding: 'utf8' });
    const rows = await parseBalForBan(fileStream);
    await broker.publish(publications.default, createParsedBalMessage(rows));

    logger.info('[ban-core-api] Fichier BAL envoyé vers RabbitMQ');
    res.status(200).json({ status: 'ok' });
  } catch (error) {
    logger.error('[ban-core-api] Erreur parsing ou publication:', error);
    res.status(500).json({ error: 'Erreur traitement BAL' });
  } finally {
    await fs.unlink(req.file.path);
  }
});

app.post('/send-bal', express.text(), async (req, res) => {
  // get the body from the request
  // Assuming the body is sent as JSON
  const body = req.body;

  try {
    const rows = await parseBalForBan(body);
    logger.info('JSON result', rows);

    await broker.publish(publications.default, createParsedBalMessage(rows));

    res.status(200).json({ status: 'ok' });
  } catch (error) {
    logger.error('[ban-core-api] Erreur parsing ou publication:', error);
    res.status(500).json({ error: 'Erreur traitement BAL en Body' });
  }
});

app.post('/bal/file', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).send('No file uploaded');

  try {
    const buffer = await fs.readFile(req.file.path, 'utf8');
    const message = {
      id: createBalId(),
      payload: buffer,
      filename: req.file.originalname,
    };
    await broker.publish(publications.legacyBalUploaded, message);
    logger.info('>>> bal.uploaded', message);
    logger.info('[ban-core-api] BAL fichier envoyée');
    res.status(202).json({ status: 'queued', source: 'file' });
  } catch (err) {
    logger.error('[ban-core-api] Erreur fichier :', err);
    res.status(500).send({ error: 'Erreur traitement BAL' });
  } finally {
    await fs.unlink(req.file.path);
  }
});

app.post('/bal/text', express.text(), async (req, res) => {
  const body = req.body;
  if (!body) return res.status(400).send('No BAL data provided');

  try {
    const message = {
      id: createBalId(),
      payload: body,
      filename: 'via-text-body.csv',
    };
    // TODO AFTER
    await broker.publish(publications.balUploaded, message);
    logger.info('[ban-core-api] BAL texte envoyée');
    res.status(202).json({ status: 'queued', source: 'text' });
  } catch (err) {
    logger.error('[ban-core-api] Erreur text :', err);
    res.status(500).json({ error: 'Erreur traitement BAL' });
  }
});

app.listen(port, host, async () => {
  try {
    broker = await rascal.BrokerAsPromised.create(rabbitmqConfig);
    setRabbitMqBroker(broker);
    logger.info(`[ban-core-api] API démarrée sur http://localhost:${port} et broker RabbitMQ connecté`);
  } catch (error) {
    logger.error('[ban-core-api] Erreur de connexion au broker RabbitMQ:', error);
  }
});
