/**
 * Screen decisions for the NEAR access-key pages.
 * Hardware and PEA views can still list actions. This module hides them.
 * The popup does not compare backup words. The background checks the answers.
 */
import { sameNearChainPublicKey } from '@/core/chains/near/access-keys'
import { orderNearAccessKeyPublicKeys } from '@/core/chains/near/access-keys/labels'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'
import { BUILD_DEFAULT_NETWORK } from '@/config/networks'
import type { MessageKey } from '@/i18n/translator'
import {
  SETTINGS_STORAGE_KEY,
  resolvePersistedNetworkMode
} from '@/infrastructure/persistence/wallet-settings-storage'
import type { KeySource, Network } from '@/types'
import type { NearKeySecurityState } from '@/popup/components/near/access-keys/types'
import type {
  NearAccessKeyCopyKey,
  NearAccessKeyScope,
  ParsedNearAccessKeyList,
  ParsedNearAccessKeyView
} from '@/services/chains/near/near-access-key-client'

export type { NearAccessKeyScope }

export const NEAR_ACCESS_KEY_SECRET_CLEAR_MS = 60_000

const ledgerErrors: readonly MessageKey[] = [
  'nearAccessKey.incorrectPassword',
  'nearAccessKey.keyNotForAccount',
  'nearAccessKey.keyAlreadyAdded',
  'nearAccessKey.invalidKeyFormat',
  'nearAccessKey.hardwareReadOnly',
  'nearAccessKey.peaReadOnly',
  'nearAccessKey.primaryUnavailable',
  'nearAccessKey.noFullAccessSigningKey',
  'nearAccessKey.insufficientNearAdd',
  'nearAccessKey.signingFailed',
  'nearAccessKey.rpcFailed',
  'hardware.nanoSUnsupported',
  'hardware.ledgerSameDeviceMissing',
  'hardware.ledgerAccountChanged',
  'hardware.ledgerBusy',
  'hardware.ledgerAppMissing',
  'hardware.ledgerAppMissingGeneric',
  'hardware.ledgerLostStatusApp',
  'hardware.ledgerLostStatus',
  'hardware.unlockLedgerRetry',
  'hardware.ledgerDisconnected',
  'hardware.ledgerNoResponse',
  'hardware.openLedgerAppRetry',
  'hardware.requestCancelled',
  'hardware.requestExpired',
  'ledgerApproval.signingCouldNotStart',
  'signing.ledgerConfirmationTimedOut',
  'signing.reviewExpired',
  'signing.rejected'
]

export function nearLedgerErrorKey(message: string): MessageKey {
  return ledgerErrors.find(key => key === message) ?? 'nearAccessKey.requestFailed'
}

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export interface NearAccessKeyActionModel {
  readonly id: 'set-primary' | 'export' | 'revoke'
  readonly disabled: boolean
}

export type NearAccessKeyRevokeAck =
  | 'revokeAckPhrase'
  | 'revokeAckPhraseSibling'
  | 'revokeAckPrivateKey'

export type NearAccessKeyRecovery =
  | { readonly pinned: true; readonly ack: NearAccessKeyRevokeAck }
  | {
      readonly pinned: false
      readonly ack: Exclude<NearAccessKeyRevokeAck, 'revokeAckPhraseSibling'>
    }

export interface NearAccessKeyCardModel {
  readonly publicKey: string
  readonly scheme: ParsedNearAccessKeyView['scheme']
  readonly badge: 'primary' | 'not-added' | 'not-on-device' | null
  readonly selectable: boolean
  readonly actions: readonly NearAccessKeyActionModel[]
  readonly presence: ParsedNearAccessKeyView['presence']
  readonly addedAt: number | null
  readonly revealPrivateKey: boolean
  readonly revealPhrase: boolean
  readonly hasRecoveryPhrase: boolean
  readonly recovery: NearAccessKeyRecovery | null
  readonly showRevoke: boolean
  readonly revokeDisabled: boolean
  readonly revokeHint: 'revokeImportedKey' | null
  readonly showSetPrimary: boolean
  readonly setPrimaryDisabled: boolean
  readonly recoveryKey: 'revokeRecoverPhrase' | 'revokeRecoverSavedWords'
  readonly otherWalletPrimary: boolean
}

export interface NearAccessKeysScreenModel {
  readonly heading: string
  readonly securityStatus: NearKeySecurityState
  readonly readOnly: boolean
  readonly readOnlyNotice: 'hardwareReadOnly' | 'peaReadOnly' | null
  readonly fullAccess: readonly NearAccessKeyCardModel[]
  readonly importVisible: boolean
  readonly footerVisible: boolean
  readonly addDisabled: boolean
  readonly footerReason: NearAccessKeyCopyKey | null
  readonly addOptions: ParsedNearAccessKeyList['addOptions']
}

export function readNearAccessKeyScope(
  walletId: string | null,
  accountId: string | null
): NearAccessKeyScope | null {
  if (!walletId || !accountId || walletId.length > 4_096 || accountId.length > 4_096) return null
  return { walletId, accountId }
}

export function nearAccessKeysPath(
  scope: NearAccessKeyScope,
  leaf: '' | 'add' | 'import' = ''
): string {
  const params = new URLSearchParams({ walletId: scope.walletId, accountId: scope.accountId })
  const suffix = leaf.length > 0 ? `/${leaf}` : ''
  return `/near-access-keys${suffix}?${params.toString()}`
}

export function nearAccessKeysScreen(input: {
  readonly list: ParsedNearAccessKeyList
  readonly displayName: string
  readonly keySource: KeySource | 'hardware' | undefined
  readonly ordinals?: Readonly<Record<string, number | null | undefined>>
}): NearAccessKeysScreenModel {
  const blocked = input.list.addOptions.available ? null : input.list.addOptions.reason
  const pea = blocked === 'pea'
  const readOnly = pea
  const readOnlyNotice = pea ? 'peaReadOnly' : null
  const fullAccess = sortFullAccessKeys(
    input.list.views
      .filter(view => view.permission === 'full-access')
      .map(view => cardModel(view, input.list, readOnly, input.keySource)),
    input.ordinals
  )
  return {
    heading: accountHeading(input.list.views, input.displayName),
    securityStatus: input.list.securityStatus,
    readOnly,
    readOnlyNotice,
    fullAccess,
    importVisible:
      !readOnly &&
      input.list.views.some(
        view => view.permission === 'full-access' && view.presence === 'not-on-device'
      ),
    footerVisible: !readOnly,
    addDisabled: false,
    footerReason: null,
    addOptions: input.list.addOptions
  }
}

export function setPrimaryNoticeKeys(
  card: NearAccessKeyCardModel
): readonly NearAccessKeyCopyKey[] {
  const notices: NearAccessKeyCopyKey[] = []
  if (card.scheme === 'ml-dsa-65') notices.push('shieldIntentsUnavailable')
  if (card.presence === 'not-added') notices.push('quantumReadyChange')
  return notices
}

export function revokeNoticeKeys(card: NearAccessKeyCardModel): readonly NearAccessKeyCopyKey[] {
  const notices: NearAccessKeyCopyKey[] = []
  if (card.otherWalletPrimary) notices.push('otherWalletPrimaryWarning')
  notices.push(card.recoveryKey)
  return notices
}

export function exportFormatKey(
  publicKey: string
): 'formatNearEd25519' | 'formatNearMlDsa65' | null {
  if (publicKey.startsWith('ed25519:')) return 'formatNearEd25519'
  if (publicKey.startsWith('ml-dsa-65:') && !publicKey.startsWith('ml-dsa-65-hash:')) {
    return 'formatNearMlDsa65'
  }
  return null
}

export interface SecretClearTarget {
  addEventListener(type: 'pagehide', listener: () => void): void
  removeEventListener(type: 'pagehide', listener: () => void): void
}

export interface SecretClearStorage {
  addListener(listener: SecretClearListener): void
  removeListener(listener: SecretClearListener): void
}

type SecretClearListener = (
  changes: Readonly<Record<string, { readonly oldValue?: unknown; readonly newValue?: unknown }>>,
  areaName: string
) => void

export function watchNearAccessKeySecrets(input: {
  readonly network: Network
  readonly onClear: () => void
  readonly pageTarget?: SecretClearTarget
  readonly storage?: SecretClearStorage
}): () => void {
  const pageTarget = input.pageTarget ?? window
  const storage = input.storage ?? chrome.storage.onChanged
  const onStorageChange: SecretClearListener = (changes, areaName) => {
    if (didCredentialSessionEnd(changes, areaName)) {
      input.onClear()
      return
    }
    const settings = areaName === 'local' ? changes[SETTINGS_STORAGE_KEY] : undefined
    if (!settings) return
    try {
      if (resolvePersistedNetworkMode(settings.newValue, BUILD_DEFAULT_NETWORK) !== input.network) {
        input.onClear()
      }
    } catch {
      input.onClear()
    }
  }
  storage.addListener(onStorageChange)
  pageTarget.addEventListener('pagehide', input.onClear)
  return () => {
    storage.removeListener(onStorageChange)
    pageTarget.removeEventListener('pagehide', input.onClear)
  }
}

function cardModel(
  view: ParsedNearAccessKeyView,
  list: ParsedNearAccessKeyList,
  readOnly: boolean,
  keySource: KeySource | 'hardware' | undefined
): NearAccessKeyCardModel {
  const hideSecrets =
    keySource !== undefined && keySource !== 'software' && keySource !== 'private-key'
  const actions = readOnly ? [] : view.actions.map(id => ({ id, disabled: false }))
  const setPrimary = actions.find(action => action.id === 'set-primary')
  const revealPrivateKey = !readOnly && !hideSecrets && view.actions.includes('export')
  return {
    publicKey: view.publicKey,
    scheme: view.scheme,
    badge: badgeFor(view),
    selectable: false,
    actions,
    hasRecoveryPhrase: view.hasRecoveryPhrase === true,
    presence: view.presence,
    addedAt: view.addedAt ?? null,
    revealPrivateKey,
    revealPhrase:
      revealPrivateKey && phraseAvailable(view, keySource, view.hasRecoveryPhrase === true),
    recovery: recoveryFor(view, list.views, keySource),
    showRevoke:
      !readOnly &&
      view.permission === 'full-access' &&
      (view.revoke.allowed || importedKeyRevokeVisible(view)),
    revokeDisabled: importedKeyRevokeVisible(view),
    revokeHint: importedKeyRevokeVisible(view) ? 'revokeImportedKey' : null,
    showSetPrimary: !view.primary && setPrimary !== undefined,
    setPrimaryDisabled: false,
    recoveryKey:
      view.signer?.kind === 'attached' && view.signer.origin === 'generated'
        ? 'revokeRecoverSavedWords'
        : 'revokeRecoverPhrase',
    otherWalletPrimary: list.otherWalletPrimaryPublicKeys.some(key =>
      sameNearAccessKey(key, view.publicKey)
    )
  }
}

function importedKeyRevokeVisible(view: ParsedNearAccessKeyView): boolean {
  return !view.primary && !view.revoke.allowed && view.revoke.reason === 'imported-key'
}

function recoveryFor(
  view: ParsedNearAccessKeyView,
  views: readonly ParsedNearAccessKeyView[],
  keySource: KeySource | 'hardware' | undefined
): NearAccessKeyRecovery | null {
  if (isWalletPhraseKey(view, keySource)) {
    const siblingOnChain = views.some(
      other =>
        other.publicKey !== view.publicKey &&
        other.permission === 'full-access' &&
        other.presence === 'on-chain' &&
        isWalletPhraseKey(other, keySource)
    )
    return {
      pinned: true,
      ack: siblingOnChain ? 'revokeAckPhraseSibling' : 'revokeAckPhrase'
    }
  }
  if (keySource === 'private-key' && view.signer?.kind === 'derived') {
    return { pinned: true, ack: 'revokeAckPrivateKey' }
  }
  if (view.signer?.kind === 'attached' && view.hasRecoveryPhrase === true) {
    return { pinned: false, ack: 'revokeAckPhrase' }
  }
  if (
    view.signer?.kind === 'attached' &&
    view.signer.origin === 'imported' &&
    view.hasRecoveryPhrase !== true
  ) {
    return { pinned: false, ack: 'revokeAckPrivateKey' }
  }
  return null
}

function isWalletPhraseKey(
  view: ParsedNearAccessKeyView,
  keySource: KeySource | 'hardware' | undefined
): boolean {
  return (
    keySource === 'software' && view.signer?.kind === 'derived' && view.hasRecoveryPhrase === true
  )
}

function sortFullAccessKeys(
  cards: readonly NearAccessKeyCardModel[],
  ordinals?: Readonly<Record<string, number | null | undefined>>
): readonly NearAccessKeyCardModel[] {
  const byKey = new Map(cards.map(card => [card.publicKey, card]))
  return orderNearAccessKeyPublicKeys(
    cards.map(card => ({
      publicKey: card.publicKey,
      primary: card.badge === 'primary',
      addedAt: card.addedAt,
      onDevice: card.presence !== 'not-on-device',
      createdBlock: null,
      ordinal: ordinals?.[card.publicKey] ?? null
    }))
  ).flatMap(publicKey => {
    const card = byKey.get(publicKey)
    return card ? [card] : []
  })
}

function phraseAvailable(
  view: ParsedNearAccessKeyView,
  keySource: KeySource | 'hardware' | undefined,
  hasRecoveryPhrase: boolean
): boolean {
  if (hasRecoveryPhrase) return true
  if (view.signer?.kind === 'attached') return view.signer.origin === 'generated'
  return view.signer?.kind === 'derived' && keySource === 'software'
}

// `export` is the can-sign signal. Hardware and mnemonic-vault signers both arrive as derived.
export function nearAccessKeyAddAllowed(
  views: readonly Pick<ParsedNearAccessKeyView, 'permission' | 'presence' | 'actions'>[]
): boolean {
  return views.some(
    view =>
      view.permission === 'full-access' &&
      view.presence === 'on-chain' &&
      view.actions.includes('export')
  )
}

export function nearAccessKeyNeedsFunding(input: {
  readonly accountOnChain: boolean
  readonly balanceCoversAdd: boolean
}): boolean {
  return !input.accountOnChain || !input.balanceCoversAdd
}

function badgeFor(view: ParsedNearAccessKeyView): NearAccessKeyCardModel['badge'] {
  if (view.primary) return 'primary'
  if (view.presence === 'not-on-device') return 'not-on-device'
  if (view.presence === 'not-added') return 'not-added'
  return null
}

function accountHeading(views: readonly ParsedNearAccessKeyView[], displayName: string): string {
  for (const view of views) {
    const accountId = view.nearAccountId
    if (accountId && !IMPLICIT_NEAR_ACCOUNT_ID.test(accountId)) return accountId
  }
  return displayName
}

function sameNearAccessKey(left: string, right: string): boolean {
  return sameNearChainPublicKey(left, right)
}
