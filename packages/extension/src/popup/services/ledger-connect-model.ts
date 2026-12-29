import type {
  LedgerHardwareCredential,
  LedgerPublicAccount
} from '@/core/wallet/hardware-wallet-data'
import { createLedgerMultichainHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import type { LedgerChainFamily } from '@/core/wallet/hardware-wallet-data'
import { parseLedgerDerivationIndex } from '@/core/wallet/ledger-account-page'
import { isNewPasswordValid } from '@/core/wallet/password-policy'
import type { Network } from '@/types'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import type { LedgerSelectableFamily } from '@/popup/services/ledger-account-discovery-model'

export type LedgerConfirmSelectionSnapshot = {
  readonly family: LedgerSelectableFamily
  readonly path: string
  readonly nearAccountIds: readonly string[]
}

export type LedgerZcashPreviewIdentity = {
  readonly derivationPath: string
  readonly displayAddress: string
}

const LEDGER_WALLET_NAME_MAX_LENGTH = 128

export function canCreateLedgerWallet(input: {
  readonly creating: boolean
  readonly walletName: string
  readonly firstWallet: boolean
  readonly password: string
  readonly confirmPassword: string
}): boolean {
  if (input.creating) return false
  if (!input.walletName.trim()) return false
  if (input.walletName.length > LEDGER_WALLET_NAME_MAX_LENGTH) return false
  if (input.walletName.trim() !== input.walletName) return false
  if (!input.firstWallet) return true
  return isNewPasswordValid(input.password) && input.password === input.confirmPassword
}

export function ledgerConfirmSelectionMatches(
  snapshot: LedgerConfirmSelectionSnapshot,
  current: LedgerConfirmSelectionSnapshot
): boolean {
  if (snapshot.family !== current.family || snapshot.path !== current.path) return false
  if (snapshot.nearAccountIds.length !== current.nearAccountIds.length) return false
  const currentIds = new Set(current.nearAccountIds)
  return snapshot.nearAccountIds.every(accountId => currentIds.has(accountId))
}

export function ledgerZcashPreviewMatches(
  preview: LedgerZcashPreviewIdentity,
  live: LedgerZcashPreviewIdentity
): boolean {
  return (
    preview.derivationPath === live.derivationPath && preview.displayAddress === live.displayAddress
  )
}

export function ledgerImportSelectionsComplete(input: {
  readonly families: readonly LedgerChainFamily[]
  readonly selectedAccounts: readonly LedgerPublicAccount[]
  readonly zcashPath: string | undefined
  readonly zcashPreview: LedgerZcashPreviewIdentity | undefined
  readonly nearAccountIds: readonly string[] | undefined
}): boolean {
  for (const family of input.families) {
    if (family === 'zcash') {
      if (!input.zcashPath || !input.zcashPreview) return false
      continue
    }
    if (!input.selectedAccounts.some(account => account.family === family)) return false
    if (family === 'near' && (!input.nearAccountIds || input.nearAccountIds.length === 0)) {
      return false
    }
  }
  return true
}

export function ledgerAvailableFamilies(network: Network): readonly LedgerChainFamily[] {
  const families = new Set(
    createBuildAddressGatedChainRegistry(createInitialProductChainRegistry(network))
      .list()
      .map(chain => chain.family)
  )
  return (['zcash', 'bitcoin', 'evm', 'solana', 'near'] as const).filter(family =>
    families.has(family)
  )
}

export function ledgerFamilyChoices(availableFamilies: readonly LedgerChainFamily[]) {
  const available = new Set(availableFamilies)
  const choices = (['zcash', 'bitcoin', 'evm', 'solana', 'near'] as const).map(family => ({
    family,
    enabled: available.has(family)
  }))
  return [...choices.filter(choice => choice.enabled), ...choices.filter(choice => !choice.enabled)]
}

export function ledgerSelectedPaths(accounts: readonly LedgerPublicAccount[]) {
  const paths: Partial<Record<LedgerChainFamily, string>> = {}
  for (const account of accounts) paths[account.family] = account.derivationPath
  return paths
}

export function ledgerPickerFamilies(
  selected: readonly LedgerChainFamily[],
  registered: readonly LedgerChainFamily[]
): readonly LedgerChainFamily[] {
  return selected.filter(family => !registered.includes(family))
}

export function parseLedgerAccountIndex(value: string): number | null {
  const parsed = parseLedgerDerivationIndex(value)
  return parsed.ok ? parsed.index : null
}

export function ledgerRegisteredFamilies(
  credential: LedgerHardwareCredential | undefined,
  accountIndex: number | null,
  network: Network
): readonly LedgerChainFamily[] {
  if (!credential || accountIndex === null) return []
  if (credential.schemaVersion === 2)
    return accountIndex === 0 &&
      credential.accountExport.ufvk.startsWith(network === 'mainnet' ? 'uview1' : 'uviewtest1')
      ? ['zcash']
      : []
  return credential.accountExport.accounts
    .filter(
      account =>
        account.accountIndex === accountIndex &&
        (!('network' in account) || account.network === network)
    )
    .map(account => account.family)
}
export function ledgerCanAddZcashAccount(
  credential: LedgerHardwareCredential | undefined,
  accountIndex: number | null,
  network: Network
): boolean {
  if (!credential || accountIndex === null) return accountIndex !== null
  if (credential.schemaVersion === 2) return accountIndex === 0
  return !credential.accountExport.accounts.some(
    account =>
      account.family === 'zcash' &&
      account.network === network &&
      account.accountIndex !== accountIndex
  )
}
export function ledgerProvisioningCredential(
  credential: LedgerHardwareCredential,
  birthdayHeight: number | undefined,
  accountIndex: number,
  network?: Network
) {
  if (credential.schemaVersion !== 3 || birthdayHeight === undefined) return credential
  return createLedgerMultichainHardwareCredential({
    ...credential,
    accounts: credential.accountExport.accounts.map(
      (account): LedgerPublicAccount =>
        account.family === 'zcash' &&
        account.accountIndex === accountIndex &&
        (!network || account.network === network)
          ? { ...account, birthdayHeight }
          : account
    )
  })
}
