import {
  normalizeBanAddress,
  normalizeBanCommonToponym,
  normalizeBanDistrict,
} from '../../prisma/extensions/normalizeBan.js'
import type { WithValidity } from '../../prisma/extensions/rangeValidity.js'

// Domain interfaces should not need an index signature to retain their type.
interface Entity {
  id: string
  labels: { isoCode: string; value: string }[]
}
declare const entity: Entity
export const address: Entity = normalizeBanAddress(entity)
export const toponym: Entity = normalizeBanCommonToponym(entity)
export const district: Entity = normalizeBanDistrict(entity)
export const history: WithValidity<Entity> = {
  ...entity,
  validity: { validFrom: new Date(0), validTo: null },
  updatedAtPrecise: new Date(0),
}
