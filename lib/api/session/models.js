import {createHash, randomBytes} from 'node:crypto'
import {Op, UniqueConstraintError} from 'sequelize'
import {v4 as uuidv4} from 'uuid'
import {Session} from '../../util/sequelize.js'
import {SESSION_ABSOLUTE_DURATION_MS, SESSION_IDLE_DURATION_MS, SESSION_RETENTION_DURATION_MS} from './config.js'

// 32 random bytes in base64url, without padding.
const SESSION_ID_PATTERN = /^[\w-]{43}$/

const sha256Hex = value => createHash('sha256').update(value).digest('hex')

export const hashSessionId = sessionId => sha256Hex(sessionId)

const isWellFormedSessionId = sessionId => typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId)

// Header and payload are signed as written; the signature has several accepted writings (padding, unused bits, ECDSA s or n - s).
const signedPartOf = jwt => jwt.slice(0, jwt.lastIndexOf('.'))

// Only the hash of the session id is stored: a database leak does not hand out usable sessions.
// An id_token stays valid an hour: its unique hash lets it open one session only, so a logout leaves no sibling.
export const createVerifiedSession = async ({identity, idToken}) => {
  const sessionId = randomBytes(32).toString('base64url')
  const now = new Date()
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_DURATION_MS)

  try {
    await Session.create({
      id: uuidv4(),
      ...identity,
      tokenHash: hashSessionId(sessionId),
      idTokenHash: sha256Hex(signedPartOf(idToken)),
      expiresAt,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    })
  } catch (error) {
    if (error instanceof UniqueConstraintError && error.fields?.idTokenHash) {
      return null
    }

    throw error
  }

  return {sessionId, expiresAt}
}

// Lookup, expiry check, idle check and touch in one statement, so two concurrent requests cannot revive an idle session.
export const findActiveSession = async sessionId => {
  if (!isWellFormedSessionId(sessionId)) {
    return null
  }

  const now = new Date()
  const [, rows] = await Session.update({lastSeenAt: now}, {
    where: {
      tokenHash: hashSessionId(sessionId),
      expiresAt: {[Op.gt]: now},
      lastSeenAt: {[Op.gt]: new Date(now.getTime() - SESSION_IDLE_DURATION_MS)},
    },
    returning: true,
  })

  return rows[0] ?? null
}

// The row is kept until the purge so that ban.action keeps its link for the retention period.
export const revokeSession = async sessionId => {
  if (!isWellFormedSessionId(sessionId)) {
    return
  }

  const now = new Date()
  await Session.update({expiresAt: now}, {
    where: {tokenHash: hashSessionId(sessionId), expiresAt: {[Op.gt]: now}},
  })
}

export const purgeExpiredSessions = now => Session.destroy({
  where: {expiresAt: {[Op.lt]: new Date(now.getTime() - SESSION_RETENTION_DURATION_MS)}},
})
