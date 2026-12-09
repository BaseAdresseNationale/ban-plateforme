import 'dotenv/config.js' // eslint-disable-line import/no-unassigned-import
import express from 'express'
import auth from '../../middleware/auth.js'
import {handleAPIResponse} from '../helper.js'
import {createVerifiedSession, revokeSession} from './models.js'
import {BAN_SESSION_HEADER} from './config.js'
import {MfaRequiredError, ProConnectVerificationError, verifyProConnectTokens} from './proconnect.js'

const app = new express.Router()
app.use(express.json())

const isNonEmptyString = value => typeof value === 'string' && value.length > 0

// Error messages only: a Sequelize error carries the query and its parameters (hash, personal data).
const logInternalError = error => {
  console.error(`Session route error: ${error.message}`)
}

const createSessionFromTokens = async ({req, res}) => {
  const {idToken, userinfo} = req.body
  if (!isNonEmptyString(idToken) || !isNonEmptyString(userinfo)) {
    handleAPIResponse(res, 400, 'idToken et userinfo requis', {})
    return
  }

  let identity
  try {
    identity = await verifyProConnectTokens({idToken, userinfo})
  } catch (error) {
    if (error instanceof ProConnectVerificationError) {
      handleAPIResponse(res, 401, 'Jetons ProConnect invalides', {})
      return
    }

    // The site reads this code to send the agent to the page explaining how to set up two-factor authentication.
    if (error instanceof MfaRequiredError) {
      console.warn(`ProConnect login refused: ${error.message}`)
      handleAPIResponse(res, 403, 'Double authentification requise', {code: 'mfa_required'})
      return
    }

    throw error
  }

  const session = await createVerifiedSession({identity, idToken})
  if (!session) {
    handleAPIResponse(res, 401, 'Jetons ProConnect déjà utilisés', {})
    return
  }

  handleAPIResponse(res, 201, 'Session created', {sessionId: session.sessionId, expiresAt: session.expiresAt.toISOString()})
}

/**
 * @swagger
 * /api/session/:
 *   post:
 *     summary: Créer une session à partir des jetons ProConnect
 *     description: |
 *       Vérifie la signature, l'émetteur, l'audience et l'expiration du jeton d'identité (id_token) et de la
 *       réponse userinfo signée, avec les clés publiées par ProConnect, puis crée une session. Les niveaux
 *       d'authentification `acr` et `amr` du jeton d'identité sont gardés avec la session.
 *       L'identifiant de session renvoyé se passe ensuite dans l'en-tête `X-Ban-Session` des routes protégées.
 *       Chaque connexion crée une nouvelle session ; des jetons déjà échangés sont refusés. Cette action requiert le jeton de service.
 *     tags:
 *       - 📜 Sessions
 *     security:
 *       - bearerAuth: [] # Sécurisé avec un jeton Bearer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - idToken
 *               - userinfo
 *             properties:
 *               idToken:
 *                 type: string
 *                 description: id_token ProConnect brut (JWT signé).
 *               userinfo:
 *                 type: string
 *                 description: Réponse userinfo ProConnect brute, au format JWT signé.
 *     responses:
 *       201:
 *         description: Session créée.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 date:
 *                   type: string
 *                   format: date-time
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "Session created"
 *                 response:
 *                   type: object
 *                   properties:
 *                     sessionId:
 *                       type: string
 *                       description: Identifiant opaque de la session, à passer dans l'en-tête `X-Ban-Session`.
 *                     expiresAt:
 *                       type: string
 *                       format: date-time
 *                       description: Fin de validité absolue de la session.
 *       400:
 *         description: idToken ou userinfo manquant ou vide.
 *       401:
 *         description: Jeton de service invalide, ou jetons ProConnect refusés (signature, émetteur, audience, expiration, id_token sans nonce, identité incohérente, userinfo antérieur à l'id_token, jetons déjà échangés).
 *       403:
 *         description: Double authentification exigée (`PROCONNECT_REQUIRE_MFA=true`) et `acr` du jeton d'identité absent ou d'un niveau sans double authentification. Aucune session n'est créée.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 date:
 *                   type: string
 *                   format: date-time
 *                 status:
 *                   type: string
 *                   example: "error"
 *                 message:
 *                   type: string
 *                   example: "Double authentification requise"
 *                 response:
 *                   type: object
 *                   properties:
 *                     code:
 *                       type: string
 *                       example: "mfa_required"
 *       500:
 *         description: Erreur interne du serveur, ou fournisseur ProConnect injoignable.
 *   delete:
 *     summary: Révoquer une session
 *     description: |
 *       Met fin à la session passée dans l'en-tête `X-Ban-Session`. Répond 204 même si la session est déjà
 *       révoquée, expirée ou inconnue. Cette action requiert le jeton de service.
 *     tags:
 *       - 📜 Sessions
 *     security:
 *       - bearerAuth: [] # Sécurisé avec un jeton Bearer
 *     parameters:
 *       - $ref: '#/components/parameters/BanSessionHeader'
 *     responses:
 *       204:
 *         description: Session révoquée (ou déjà inactive).
 *       400:
 *         description: En-tête X-Ban-Session manquant.
 *       401:
 *         description: Non autorisé (jeton de service requis).
 *       500:
 *         description: Erreur interne du serveur.
 */

app.post('/', auth, async (req, res) => {
  try {
    await createSessionFromTokens({req, res})
  } catch (error) {
    logInternalError(error)
    handleAPIResponse(res, 500, 'Internal server error', {})
  }
})

app.delete('/', auth, async (req, res) => {
  try {
    const sessionId = req.get(BAN_SESSION_HEADER)
    if (!sessionId) {
      handleAPIResponse(res, 400, `En-tête ${BAN_SESSION_HEADER} requis`, {})
      return
    }

    await revokeSession(sessionId)
    res.status(204).end()
  } catch (error) {
    logInternalError(error)
    handleAPIResponse(res, 500, 'Internal server error', {})
  }
})

export default app
