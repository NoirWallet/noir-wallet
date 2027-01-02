import type { ChainDefinition } from '@/core/chains/registry'
import { CHAIN_FAMILIES, CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import type { AccountData, Network, WalletItem } from '@/types'
import { isZcashHardwareKeySource } from './hardware-wallet-data'
import { hasSoftwareNetworkAccountPolicy } from './software-network-accounts'

export function isAccountProjected(wallet: WalletItem, account: AccountData): boolean {
  return (
    !isZcashHardwareKeySource(wallet.keySource) ||
    Boolean(account.addresses.transparent && account.addresses.shielded)
  )
}

export function firstProjectedAccount(wallets: readonly WalletItem[], visibleOnly = false) {
  for (const wallet of wallets) {
    const account = wallet.accounts.find(
      item => (!visibleOnly || !item.isHidden) && isAccountProjected(wallet, item)
    )
    if (account) return { walletId: wallet.id, accountId: account.id }
  }
  return null
}

export type AccountNetworkFamily = ChainDefinition['family']

const FAMILIES = new Set(CHAIN_FAMILIES)
const DEFAULT_FAMILIES = Object.freeze(
  CHAIN_FAMILIES.filter(family => CHAIN_FAMILY_POLICY[family].legacy)
)

export function parseSelectedNetworkFamilies(value: unknown): readonly AccountNetworkFamily[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some(family => !FAMILIES.has(family)) ||
    new Set(value).size !== value.length
  ) {
    throw new Error('Select at least one supported network')
  }
  return Object.freeze([...value] as AccountNetworkFamily[])
}

export function getDefaultImportNetworkFamilies(
  wordCount: 12 | 24,
  availableFamilies: readonly AccountNetworkFamily[]
): readonly AccountNetworkFamily[] {
  if (wordCount !== 12 && wordCount !== 24) throw new Error('Invalid recovery phrase length')
  const available = parseSelectedNetworkFamilies(availableFamilies)
  return Object.freeze(
    wordCount === 12 ? available.filter(family => family !== 'zcash') : [...available]
  )
}

function accountNetworkFamilies(
  account: Pick<AccountData, 'networkSelections'>,
  network: Network
): readonly AccountNetworkFamily[] {
  const selections = account.networkSelections
  if (
    selections !== undefined &&
    (typeof selections !== 'object' ||
      selections === null ||
      Array.isArray(selections) ||
      Object.keys(selections).some(key => key !== 'mainnet' && key !== 'testnet'))
  ) {
    throw new Error('Invalid account network selection')
  }
  if (selections === undefined || !Object.prototype.hasOwnProperty.call(selections, network)) {
    return DEFAULT_FAMILIES
  }
  return parseSelectedNetworkFamilies(selections[network])
}

export function isAccountNetworkEnabled(
  account: Pick<AccountData, 'networkSelections'>,
  network: Network,
  family: AccountNetworkFamily
): boolean {
  if (!FAMILIES.has(family)) throw new Error('Unsupported network family')
  return accountNetworkFamilies(account, network).includes(family)
}

export function resolveNetworkChanges(
  account: Pick<AccountData, 'networkSelections'>,
  network: Network,
  selected: readonly AccountNetworkFamily[]
) {
  const current = accountNetworkFamilies(account, network)
  const added = new Set(selected.filter(family => !current.includes(family)))
  const removed = new Set(current.filter(family => !selected.includes(family)))
  return {
    added,
    removed,
    needsSoftwareMetadataSync: [...added].some(
      family => family === 'near' || hasSoftwareNetworkAccountPolicy(family)
    )
  }
}

/** Families that stay on when an account has no stored selection. NEAR is off until chosen. */
export function accountNetworkFamiliesWithoutSelection(): readonly AccountNetworkFamily[] {
  return DEFAULT_FAMILIES
}

export function defaultAddAccountNetworkFamilies(input: {
  readonly accounts: readonly Pick<AccountData, 'derivationIndex' | 'networkSelections'>[]
  readonly network: Network
  readonly availableFamilies: readonly AccountNetworkFamily[]
}): readonly AccountNetworkFamily[] {
  const account =
    input.accounts.find(item => item.derivationIndex === 0) ??
    input.accounts.reduce<(typeof input.accounts)[number] | undefined>(
      (smallest, item) =>
        smallest === undefined || item.derivationIndex < smallest.derivationIndex ? item : smallest,
      undefined
    )
  if (account === undefined) {
    const defaults = new Set(accountNetworkFamiliesWithoutSelection())
    return Object.freeze(input.availableFamilies.filter(family => defaults.has(family)))
  }
  return Object.freeze(
    input.availableFamilies.filter(family =>
      isAccountNetworkEnabled(account, input.network, family)
    )
  )
}

export function accountNetworkFamiliesIncludingNear(
  current: readonly AccountNetworkFamily[] | undefined
): readonly AccountNetworkFamily[] {
  const base = current ?? accountNetworkFamiliesWithoutSelection()
  if (base.includes('near')) return Object.freeze([...base])
  return Object.freeze([...base, 'near'])
}

interface BirthdayAccountView {
  readonly walletSource: { readonly kind: string }
  readonly networks: readonly {
    readonly chain: { readonly family: AccountNetworkFamily }
    readonly addresses: readonly { readonly scheme: string }[]
  }[]
}

export function supportsZcashBirthdayBackup(account: BirthdayAccountView | null | undefined) {
  return (
    account?.walletSource.kind === 'software' &&
    account.networks.some(
      network =>
        network.chain.family === 'zcash' &&
        network.addresses.some(address => address.scheme === 'zcash-shielded-unified')
    )
  )
}

export function birthdayBackupAccounts(
  wallet: WalletItem | undefined,
  network: Network
): AccountData[] {
  if (!wallet || (wallet.keySource ?? 'software') !== 'software' || wallet.privateKeyScope)
    return []
  return wallet.accounts.filter(
    account => account.addresses.shielded && isAccountNetworkEnabled(account, network, 'zcash')
  )
}

export function supportsZcashViewingKeyExport(
  wallet: WalletItem,
  account: AccountData,
  network: Network
): boolean {
  return wallet.keySource !== 'private-key' && isAccountNetworkEnabled(account, network, 'zcash')
}

export function parseSelectedChainIds(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some(
      chainId => typeof chainId !== 'string' || chainId.length === 0 || chainId.length > 128
    ) ||
    new Set(value).size !== value.length
  ) {
    throw new Error('Select at least one supported chain')
  }
  return Object.freeze([...value] as string[])
}

export function isAccountChainEnabled(
  account: AccountData,
  network: Network,
  family: AccountNetworkFamily,
  chainId: string
): boolean {
  if (!isAccountNetworkEnabled(account, network, family)) return false
  if (family === 'evm') return true
  const selected = account.networkChainSelections?.[network]
  return selected === undefined || parseSelectedChainIds(selected).includes(chainId)
}

export function isRetainedV1UpgradeAccount(
  wallet: WalletItem | null | undefined,
  account: AccountData | null | undefined,
  network: Network
): boolean {
  return Boolean(
    wallet &&
    account &&
    wallet.secretPhraseOrigin === undefined &&
    (wallet.keySource === undefined || wallet.keySource === 'software') &&
    account.networkSelections?.[network]
  )
}

export function isRetainedV1ZcashOnlyAccount(
  wallet: WalletItem | null | undefined,
  account: AccountData | null | undefined,
  network: Network
): boolean {
  const families = account?.networkSelections?.[network]
  return (
    isRetainedV1UpgradeAccount(wallet, account, network) &&
    families?.length === 1 &&
    families[0] === 'zcash'
  )
}
