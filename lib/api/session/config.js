import ms from 'ms'

export const BAN_SESSION_HEADER = 'X-Ban-Session'

export const SESSION_ABSOLUTE_DURATION_MS = ms('12h')
export const SESSION_IDLE_DURATION_MS = ms('2h')
// The retention declared on adresse.data.gouv.fr/donnees-personnelles: one year after the last contact.
// Until the purge, ban.action keeps the agent behind each action through its session.
export const SESSION_RETENTION_DURATION_MS = ms('1y')

// Two-factor levels of the ProConnect doc; ProConnect Identité accounts go no higher than eidas1-mfa.
export const MFA_ACR_VALUES = ['eidas0-mfa', 'eidas1-mfa', 'eidas2', 'eidas3']

// Read at call time, not at module load, so tests can change them.
export const getProConnectProviderUrl = () => process.env.PROCONNECT_PROVIDER_URL

export const getProConnectClientId = () => process.env.PROCONNECT_CLIENT_ID

export const isMfaRequired = () => process.env.PROCONNECT_REQUIRE_MFA === 'true'
