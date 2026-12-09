import rascal from 'rascal'
import { MongoClient } from 'mongodb'

import { env } from '@ban/config'
import { getPrismaClient, writeInMongoDb, writeInPgDb, type MongoCollections } from '@ban/api'
import type { BalMessage } from '@ban/rabbitmq'
import { logger } from '@ban/tools'

import { EMPTY_TOPONYM_BAL_IDENTIFIER, getBanObjectsFromBalRows } from './helper.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const prismaPg = getPrismaClient()

const DEFAULT_ISO_CODE = 'fra' // Default ISO code for labels

const mongoUrl =
  env.MONGO.username && env.MONGO.password
    ? `mongodb+srv://${env.MONGO.username}:${env.MONGO.password}@${env.MONGO.host}?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
    : `mongodb://${env.MONGO.host}:${env.MONGO.port}`
logger.info(`[writer] Mongo URL: ${mongoUrl}`)
const mongoDbName = env.MONGO.db

async function main() {
  const mongoClient = new MongoClient(mongoUrl)
  await mongoClient.connect()
  const mongoDb = mongoClient.db(mongoDbName)

  const mongoCollections = {
    districts: mongoDb.collection('districts'),
    commonToponyms: mongoDb.collection('commonToponyms'),
    addresses: mongoDb.collection('addresses'),
  } as unknown as MongoCollections

  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
  const subscription = await broker.subscribe(subscriptions.balReady)

  subscription.on(
    'message',
    async (_message, content: BalMessage | string, ackOrNack: (error?: Error) => void) => {
      try {
        const parsed: BalMessage = typeof content === 'string' ? JSON.parse(content) : content

        // Contrôle la présence d'ID sur l'ensemble de la donnée // TODO: améliorer cette logique et la passer dans ID-Fix/Ban-Parser ?
        const isWithIds = parsed.rows.every(
          (row) =>
            row.id_ban_commune &&
            row.id_ban_toponyme &&
            // Détecter le préfixe conserve le comportement historique de parseInt sans base.
            // Si numero, autre que EMPTY_TOPONYM_BAL_IDENTIFIER, id_ban_adresse doit être présent aussi :
            (!row.numero ||
              (parseInt(row.numero, /^\s*[+-]?0x/i.test(row.numero) ? 16 : 10) !==
                EMPTY_TOPONYM_BAL_IDENTIFIER &&
                row.id_ban_adresse)),
        )

        // TODO : Identifier les events de la publication via une route `delta-report`

        // Extraction des objets BAN depuis les lignes BAL
        const banObjects = getBanObjectsFromBalRows(parsed.rows, DEFAULT_ISO_CODE, isWithIds)

        // TODO : extraction des ID des districts/communes impactées par la publication de la BAL

        // Ecriture PostgreSQL si les objets ont tous les IDs requis
        if (isWithIds) {
          // PostgreSQL
          logger.info(
            `[writer] Enregistrement PostgreSQL de BAL ${parsed.id} avec ${parsed.rows.length} lignes`,
          )
          await writeInPgDb(prismaPg, banObjects)
        } else {
          logger.info(`[writer] Données incomplètes pour PostgreSQL, passage direct à MongoDB`)
        }

        logger.info(`[writer] Enregistrement MongoDB de BAL ${parsed.id}`)
        await writeInMongoDb(mongoCollections, banObjects, parsed.id)

        ackOrNack()
      } catch (err) {
        logger.error('[writer] erreur de traitement message :', err)
        ackOrNack(err instanceof Error ? err : new Error('Writer processing failed'))
      }
    },
  )

  logger.log('[writer] En écoute sur bal.ready...')
}

await main()
