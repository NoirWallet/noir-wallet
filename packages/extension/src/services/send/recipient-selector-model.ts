import type { AddressBookContact } from '@/core/address-book/address-book'
import {
  normalizeAddressBookAddress,
  selectAddressBookContactsForChain
} from '@/core/address-book/address-book'
import type { Network, WalletItem } from '@/types'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getBonsaiReceiveAddress } from '@/core/zcash/account-addresses'
import { getAccountAddress } from '@/core/chains/registry/addresses'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import type { ChainFamily } from '@/core/chains/registry'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { resolveNearDirectoryAddressRole } from '@/core/accounts/near-address-role'
import { receivingAddresses } from '@/services/account/account-network-presentation'
import type { SwitcherGroup } from '@/services/account/account-list-model'
import type {
  AccountNetworkAddressView,
  AccountNetworksCatalogView
} from '@/services/account/account-networks-client'

export interface MyAccountRecipientAddress extends AccountNetworkAddressView {
  readonly executionMode?: 'main' | 'private'
}

export interface MyAccountRecipientGroup {
  readonly key: string
  readonly walletId: string
  readonly accountId: string
  readonly active: boolean
  readonly addresses: readonly MyAccountRecipientAddress[]
}

export interface MyWalletRecipientGroup {
  readonly id: string
  readonly name: string
  readonly accounts: readonly (MyAccountRecipientGroup & { readonly name: string })[]
}

export interface MyAccountRecipientGroupOptions {
  readonly wallets?: readonly WalletItem[]
  readonly includeUnavailableAccounts?: boolean
  readonly includeCurrentAccount?: boolean
  /** `${walletId}:${accountId}` accounts whose Incognito setup is complete. */
  readonly incognitoReadyAccountKeys?: ReadonlySet<string>
}

const executionAddressRoles = {
  evm: resolveEvmAddressRole,
  near: resolveNearDirectoryAddressRole
} satisfies Partial<
  Record<ChainFamily, typeof resolveEvmAddressRole | typeof resolveNearDirectoryAddressRole>
>

function hasExecutionAddressRoles(
  family: ChainFamily | undefined
): family is keyof typeof executionAddressRoles {
  return family !== undefined && Object.prototype.hasOwnProperty.call(executionAddressRoles, family)
}

export function resolveSavedRecipientExecutionMode(
  address: string,
  chainId: string,
  accounts: AccountNetworksCatalogView['accounts'] | undefined
): MyAccountRecipientAddress['executionMode'] {
  const family = chainFamilyForId(chainId)
  if (!hasExecutionAddressRoles(family)) return undefined
  const role = executionAddressRoles[family](address, chainId, accounts)
  if (role === 'public') return 'main'
  if (role === 'confidential' || role === 'incognito') return 'private'
  return undefined
}

export function getMyAccountRecipientUnavailableReason(
  address: Pick<MyAccountRecipientAddress, 'value' | 'executionMode'>,
  sendingAddress: string | undefined,
  disablePrivateExecutionAddresses = false,
  recipientExecutionMode?: 'main' | 'private'
): string | null {
  if (disablePrivateExecutionAddresses && address.executionMode === 'private') {
    return 'Incognito addresses cannot be selected for Send.'
  }
  if (
    recipientExecutionMode &&
    address.executionMode &&
    address.executionMode !== recipientExecutionMode
  ) {
    return `Only ${recipientExecutionMode === 'main' ? 'Public' : 'Incognito'} accounts can be selected for this Send.`
  }
  if (sendingAddress && address.value.toLowerCase() === sendingAddress.toLowerCase()) {
    return 'This is the sending address.'
  }
  return null
}

function recipientAccountKey(walletId: string, accountId: string): string {
  return `${walletId}:${accountId}`
}

export function buildMyAccountRecipientGroups(
  catalog: AccountNetworksCatalogView | null,
  chainId: string,
  excludeAddresses: readonly string[] = [],
  options: MyAccountRecipientGroupOptions = {}
): readonly MyAccountRecipientGroup[] {
  if (!catalog) return Object.freeze([])

  const excluded = new Set(
    excludeAddresses.map(address => normalizeAddressBookAddress(chainId, address))
  )
  const seen = new Set<string>()
  const groups: MyAccountRecipientGroup[] = []

  for (const account of catalog.accounts) {
    const accountKey = recipientAccountKey(account.walletId, account.accountId)
    const network = account.networks.find(candidate => candidate.chain.id === chainId)
    if (!network && !options.includeUnavailableAccounts) continue

    const isZcash = network?.chain.family === 'zcash'
    const showsExecutionAccounts = hasExecutionAddressRoles(network?.chain.family)
    if (
      account.active &&
      network &&
      !isZcash &&
      !showsExecutionAccounts &&
      !options.includeCurrentAccount
    ) {
      continue
    }

    let receiveAddresses: readonly AccountNetworkAddressView[] = []
    if (isZcash) {
      const retained = options.wallets?.find(wallet => wallet.id === account.walletId)
      receiveAddresses = receivingAddresses(
        network,
        getBonsaiReceiveAddress(retained, account.accountId, DEFAULT_NETWORK)
      ).addresses
    } else if (network) {
      const preferred = getAccountAddress(network)
      if (preferred) receiveAddresses = [preferred]
    }
    const privateAddress = options.incognitoReadyAccountKeys?.has(accountKey)
      ? getAccountAddress(network, 'private')
      : undefined
    const candidates: readonly MyAccountRecipientAddress[] =
      showsExecutionAccounts && network
        ? [
            ...receiveAddresses.map(address => ({ ...address, executionMode: 'main' as const })),
            ...(privateAddress ? [{ ...privateAddress, executionMode: 'private' as const }] : [])
          ]
        : receiveAddresses
    const addresses = candidates.filter(address => {
      const normalized = normalizeAddressBookAddress(chainId, address.value)
      if (excluded.has(normalized) || seen.has(normalized)) return false
      seen.add(normalized)
      return true
    })
    if (addresses.length === 0 && network) continue

    groups.push(
      Object.freeze({
        key: accountKey,
        walletId: account.walletId,
        accountId: account.accountId,
        active: account.active,
        addresses: Object.freeze(addresses)
      })
    )
  }

  const activeWalletId = groups.find(group => group.active)?.walletId
  const walletOrder = new Map<string, number>()
  groups.forEach((group, index) => {
    if (!walletOrder.has(group.walletId)) walletOrder.set(group.walletId, index)
  })
  return Object.freeze(
    groups
      .map((group, index) => ({ group, index }))
      .sort((left, right) => {
        const activeOrder =
          Number(right.group.walletId === activeWalletId) -
          Number(left.group.walletId === activeWalletId)
        if (activeOrder !== 0) return activeOrder
        if (left.group.walletId === right.group.walletId) {
          return Number(right.group.active) - Number(left.group.active) || left.index - right.index
        }
        return walletOrder.get(left.group.walletId)! - walletOrder.get(right.group.walletId)!
      })
      .map(entry => entry.group)
  )
}

export function buildMyWalletRecipientGroups(
  accounts: readonly MyAccountRecipientGroup[],
  displayGroups: readonly SwitcherGroup[]
): readonly MyWalletRecipientGroup[] {
  const byKey = new Map(accounts.map(account => [account.key, account]))
  return displayGroups.flatMap(group => {
    const groupAccounts = group.accounts.flatMap(account => {
      const recipient = byKey.get(recipientAccountKey(account.walletId, account.accountId))
      return recipient ? [{ ...recipient, name: account.name }] : []
    })
    return groupAccounts.length ? [{ id: group.id, name: group.name, accounts: groupAccounts }] : []
  })
}

export function buildSavedRecipientList(
  contacts: readonly AddressBookContact[],
  chainId: string,
  network: Network,
  excludeAddresses: readonly string[] = []
): readonly AddressBookContact[] {
  const excluded = new Set(
    excludeAddresses.map(address => normalizeAddressBookAddress(chainId, address))
  )
  return Object.freeze(
    selectAddressBookContactsForChain(contacts, chainId, network)
      .filter(contact => !excluded.has(normalizeAddressBookAddress(chainId, contact.address)))
      .sort((left, right) => left.name.localeCompare(right.name))
  )
}
