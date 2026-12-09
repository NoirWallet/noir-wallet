/**
 * Screen decisions for the NEAR access-key pages.
 * Ledger and PEA views can still list actions. This module hides them.
 * The popup does not compare backup words. The background checks the answers.
 */
import { readNearChainPublicKey } from '@/core/chains/near/access-keys'
import { detectPrivateKeyImport } from '@/core/keyring/application/private-key-import-detection'
import {
  isAccountChainEnabled,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'
import { BUILD_DEFAULT_NETWORK, getNearNetworkConfig } from '@/config/networks'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { SETTINGS_STORAGE_KEY, resolvePersistedNetworkMode } from '@/lib/wallet-settings-storage'
import type { AccountData, KeySource, Network } from '@/types'
import type { NearKeySecurityState } from '@/popup/components/near/access-keys/types'
import type {
  NearAccessKeyCopyKey,
  NearAccessKeyScope,
  ParsedNearAccessKeyList,
  ParsedNearAccessKeyView
} from './access-key-client'

export type { NearAccessKeyScope }

export const NEAR_ACCESS_KEY_SECRET_CLEAR_MS = 60_000

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export interface NearAccessKeyActionModel {
  readonly id: 'set-primary' | 'export' | 'revoke'
  readonly disabled: boolean
}

export interface NearAccessKeyCardModel {
  readonly publicKey: string
  readonly scheme: ParsedNearAccessKeyView['scheme']
  readonly badge: 'primary' | 'not-added' | 'not-on-device' | null
  readonly selectable: boolean
  readonly actions: readonly NearAccessKeyActionModel[]
  readonly reasonKey: NearAccessKeyCopyKey | null
  readonly presence: ParsedNearAccessKeyView['presence']
  readonly recoveryKey: 'revokeRecoverPhrase' | 'revokeRecoverSavedWords'
  readonly otherWalletPrimary: boolean
}

export interface NearAccessKeysScreenModel {
  readonly heading: string
  readonly securityStatus: NearKeySecurityState
  readonly readOnly: boolean
  readonly readOnlyNotice: 'ledgerReadOnly' | 'peaReadOnly' | null
  readonly fullAccess: readonly NearAccessKeyCardModel[]
  readonly appKeys: readonly NearAccessKeyCardModel[]
  readonly importVisible: boolean
  readonly footerVisible: boolean
  readonly addDisabled: boolean
  readonly footerReason: NearAccessKeyCopyKey | null
  readonly addOptions: ParsedNearAccessKeyList['addOptions']
}

export interface NearAccessKeySnapshot {
  readonly publicKey: string
  readonly presence: ParsedNearAccessKeyView['presence']
}

export function nearFeatureEnabled(): boolean {
  return readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
}

export function nearAccessKeysEntryVisible(input: {
  readonly nearFeatureEnabled: boolean
  readonly account: AccountData
  readonly network: Network
}): boolean {
  if (!input.nearFeatureEnabled) return false
  const chainId = getNearNetworkConfig(input.network).chainId
  return isAccountChainEnabled(
    input.account,
    input.network,
    'near' satisfies AccountNetworkFamily,
    chainId
  )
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

export function nearAccessKeyExportPath(scope: NearAccessKeyScope, publicKey: string): string {
  const params = new URLSearchParams({
    walletId: scope.walletId,
    accountId: scope.accountId,
    publicKey
  })
  return `/near-access-keys/export?${params.toString()}`
}

export function nearAccessKeysScreen(input: {
  readonly list: ParsedNearAccessKeyList
  readonly displayName: string
  readonly keySource: KeySource | undefined
}): NearAccessKeysScreenModel {
  const blocked = input.list.addOptions.available ? null : input.list.addOptions.reason
  const ledger = input.keySource === 'ledger' || blocked === 'ledger'
  const pea = blocked === 'pea'
  const readOnly = ledger || pea
  const readOnlyNotice = ledger ? 'ledgerReadOnly' : pea ? 'peaReadOnly' : null
  const fullAccess = input.list.views
    .filter(view => view.permission === 'full-access')
    .map(view => cardModel(view, input.list, readOnly))
  const appKeys = input.list.views
    .filter(view => view.permission === 'function-call')
    .map(view => cardModel(view, input.list, true))
  return {
    heading: accountHeading(input.list.views, input.displayName),
    securityStatus: input.list.securityStatus,
    readOnly,
    readOnlyNotice,
    fullAccess,
    appKeys,
    importVisible: !readOnly,
    footerVisible: !readOnly,
    addDisabled: blocked !== null,
    footerReason: !readOnly && blocked ? blockReasonKey(blocked) : null,
    addOptions: input.list.addOptions
  }
}

export function nearAccessKeySnapshots(
  views: readonly ParsedNearAccessKeyView[]
): readonly NearAccessKeySnapshot[] {
  return views
    .filter(view => view.permission === 'full-access')
    .map(view => ({ publicKey: view.publicKey, presence: view.presence }))
}

export function addedNearAccessKey(
  before: readonly NearAccessKeySnapshot[] | null,
  after: readonly NearAccessKeySnapshot[]
): string | null {
  if (!before) return null
  const previous = new Map(before.map(item => [item.publicKey, item.presence]))
  const changed = after.filter(
    item => item.presence === 'on-chain' && previous.get(item.publicKey) !== 'on-chain'
  )
  return changed.length === 1 ? (changed[0]?.publicKey ?? null) : null
}

export function setPrimaryNoticeKeys(
  card: NearAccessKeyCardModel
): readonly NearAccessKeyCopyKey[] {
  const notices: NearAccessKeyCopyKey[] = []
  if (card.scheme === 'ml-dsa-65') notices.push('shieldIntentsUnavailable')
  if (card.presence === 'not-added') notices.push('notAddedFee', 'quantumReadyChange')
  return notices
}

export function revokeNoticeKeys(card: NearAccessKeyCardModel): readonly NearAccessKeyCopyKey[] {
  const notices: NearAccessKeyCopyKey[] = []
  if (card.otherWalletPrimary) notices.push('otherWalletPrimaryWarning')
  notices.push(card.recoveryKey)
  return notices
}

export function blockReasonKey(
  reason: 'ledger' | 'pea' | 'account-not-on-chain' | 'insufficient-balance'
): NearAccessKeyCopyKey {
  if (reason === 'ledger') return 'ledgerReadOnly'
  if (reason === 'pea') return 'peaReadOnly'
  return 'addNearToAddKey'
}

export function detectedNearPrivateKeyFormat(
  value: string
): 'formatNearEd25519' | 'formatNearMlDsa65' | null {
  const detected = detectPrivateKeyImport(value)
  if (detected?.format === 'near-ed25519') return 'formatNearEd25519'
  if (detected?.format === 'near-ml-dsa-65') return 'formatNearMlDsa65'
  return null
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
  readOnly: boolean
): NearAccessKeyCardModel {
  const balanceBlocksPrimary = view.presence === 'not-added' && !list.balanceCoversAdd
  const actions = readOnly
    ? []
    : view.actions.map(id => ({
        id,
        disabled: id === 'set-primary' && balanceBlocksPrimary
      }))
  return {
    publicKey: view.publicKey,
    scheme: view.scheme,
    badge: badgeFor(view),
    selectable: !readOnly && view.permission === 'full-access',
    actions,
    reasonKey: readOnly ? null : reasonFor(view, balanceBlocksPrimary),
    presence: view.presence,
    recoveryKey:
      view.signer?.kind === 'attached' && view.signer.origin === 'generated'
        ? 'revokeRecoverSavedWords'
        : 'revokeRecoverPhrase',
    otherWalletPrimary: list.otherWalletPrimaryPublicKeys.some(key =>
      sameNearAccessKey(key, view.publicKey)
    )
  }
}

function reasonFor(
  view: ParsedNearAccessKeyView,
  balanceBlocksPrimary: boolean
): NearAccessKeyCopyKey | null {
  if (view.presence === 'not-added') {
    return view.actions.includes('set-primary') && balanceBlocksPrimary ? 'addNearToAddKey' : null
  }
  if (view.revoke.allowed || view.actions.includes('revoke')) return null
  switch (view.revoke.reason) {
    case 'primary':
      return 'revokeReasonPrimary'
    case 'no-remaining-signable-key':
      return 'revokeReasonLastKey'
    case 'hash-only':
      return 'revokeReasonHashOnly'
    case 'unsupported-key':
      return 'revokeReasonUnsupported'
    case 'not-on-chain':
    case 'function-call':
    case 'ledger':
    case 'pea':
      return null
    default: {
      const unexpected: never = view.revoke.reason
      throw new Error(`Unexpected NEAR revoke reason: ${String(unexpected)}`)
    }
  }
}

function badgeFor(view: ParsedNearAccessKeyView): NearAccessKeyCardModel['badge'] {
  if (view.primary) return 'primary'
  if (view.presence === 'not-added') return 'not-added'
  if (view.presence === 'not-on-device') return 'not-on-device'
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
  try {
    const listed = readNearChainPublicKey(left)
    const target = readNearChainPublicKey(right)
    if (target.form === 'ed25519' || target.form === 'secp256k1') {
      return listed.form === target.form && listed.publicKey === target.publicKey
    }
    if (target.form === 'ml-dsa-65') {
      const listedHash =
        listed.form === 'ml-dsa-65'
          ? listed.publicKeyHash
          : listed.form === 'ml-dsa-65-hash'
            ? listed.publicKey
            : null
      return listedHash === target.publicKeyHash
    }
    return listed.form === 'ml-dsa-65-hash' && listed.publicKey === target.publicKey
  } catch {
    return left === right
  }
}
