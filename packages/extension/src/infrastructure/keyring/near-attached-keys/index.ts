export { createNearAttachedKeyMaterial, type NearAttachedKeyMaterial } from './material'
export {
  indexedDbNearAttachedKeySlotStore,
  IndexedDbNearAttachedKeySlotStore
} from './indexed-db-slot-store'
export {
  deleteNearAttachedKeySlots,
  MemoryNearAttachedKeySlotStore,
  NEAR_ATTACHED_KEY_SLOT_VERSION,
  NearAttachedKeySlotError,
  openNearAttachedKeySlot,
  openNearAttachedKeyVault,
  openNearAttachedRecoveryPhrase,
  parseNearAttachedKeySlotRecord,
  readNearAttachedKeyPublicIndex,
  rewrapNearAttachedKeySlots,
  saveNearAttachedKeySlot,
  nearAttachedCredentialRef,
  nearAttachedKeySlotId,
  type NearAttachedKeyOrigin,
  type NearAttachedKeyPasswordChange,
  type NearAttachedKeyPublicIndex,
  type NearAttachedKeyScheme,
  type NearAttachedKeySlotRecord,
  type NearAttachedKeySlotStore
} from './slot'
