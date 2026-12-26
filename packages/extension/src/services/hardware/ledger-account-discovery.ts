import {
  createLedgerMultichainHardwareCredential,
  type LedgerHardwareCredential,
  type LedgerPublicAccount
} from '@/core/wallet/hardware-wallet-data'
import type { LedgerDerivationMode } from '@/core/wallet/ledger-derivation-path'
import type { LedgerPathFixed } from '@/core/wallet/ledger-path-template'
import { exportLedgerEvmAccounts } from '@/lib/ledger/evm'
import { exportLedgerBitcoinAccounts } from '@/lib/ledger/bitcoin'
import { exportLedgerSolanaAccounts } from '@/lib/ledger/solana'
import { exportLedgerNearAccounts } from '@/lib/ledger/near'
import { exportLedgerZcashShieldedAddresses, type LedgerSessionOptions } from '@/lib/ledger/device'
import { getZcashAccountIndexFromPath } from '@/lib/zcash-derivation'
import type { Network } from '@/types'
import {
  ledgerCandidatePaths,
  ledgerPickerRowRegistered,
  type LedgerAccountCandidate,
  type LedgerEvmCandidatePage,
  type LedgerNearCandidatePage,
  type LedgerSelectableFamily
} from './ledger-account-discovery-model'
export { LEDGER_PATH_MODES } from './ledger-account-discovery-model'
export type {
  LedgerAccountCandidate,
  LedgerEvmCandidatePage,
  LedgerNearCandidatePage,
  LedgerSelectableFamily
} from './ledger-account-discovery-model'

export async function loadLedgerAccountCandidates(
  input: LedgerSessionOptions & {
    readonly family: LedgerSelectableFamily
    readonly mode: LedgerDerivationMode
    readonly start: number
    readonly network: Network
    readonly logicalAccountIndex: number
    readonly existing?: LedgerHardwareCredential
    readonly fixed?: LedgerPathFixed
    readonly evmPage?: LedgerEvmCandidatePage
    readonly nearPage?: LedgerNearCandidatePage
  }
): Promise<readonly LedgerAccountCandidate[]> {
  const paths = ledgerCandidatePaths(
    input.family,
    input.mode,
    input.start,
    input.network,
    input.fixed,
    input.evmPage,
    input.nearPage
  )
  if (input.family === 'zcash') {
    const accountIndexes = paths.map(path => {
      const accountIndex = getZcashAccountIndexFromPath(input.network, path)
      if (accountIndex === null) throw new Error('Invalid Ledger account index')
      return accountIndex
    })
    const shielded = await exportLedgerZcashShieldedAddresses({
      transport: input.transport,
      device: input.device,
      signal: input.signal,
      onInteraction: input.onInteraction,
      network: input.network,
      accountIndexes
    })
    input.signal?.throwIfAborted()
    if (shielded.length !== paths.length) throw new Error('Ledger account export is incomplete')
    return shielded.map(
      (preview, offset): LedgerAccountCandidate => ({
        kind: 'zcash',
        preview: {
          family: 'zcash',
          derivationPath: preview.derivationPath,
          displayAddress: preview.displayAddress,
          accountHdIndex: preview.accountHdIndex,
          network: preview.network
        },
        deviceIndex: input.start + offset,
        registered: false
      })
    )
  }
  const results =
    input.family === 'evm'
      ? await exportLedgerEvmAccounts(paths, input)
      : input.family === 'bitcoin'
        ? await exportLedgerBitcoinAccounts(paths, input)
        : input.family === 'solana'
          ? await exportLedgerSolanaAccounts(paths, input)
          : await exportLedgerNearAccounts(paths, input)
  input.signal?.throwIfAborted()
  if (results.length !== paths.length) throw new Error('Ledger account export is incomplete')
  return results.map((result, offset) => {
    let publicAccount: LedgerPublicAccount
    if (input.family === 'bitcoin') {
      if (!('xpub' in result)) throw new Error('Invalid Ledger Bitcoin account export')
      publicAccount = {
        family: 'bitcoin' as const,
        accountIndex: input.logicalAccountIndex,
        derivationPath: paths[offset],
        network: input.network,
        xpub: result.xpub,
        masterFingerprintHex: result.masterFingerprintHex,
        publicKey: result.publicKey,
        address: result.address
      }
    } else if (input.family === 'evm' || input.family === 'solana' || input.family === 'near') {
      publicAccount = {
        family: input.family,
        accountIndex: input.logicalAccountIndex,
        derivationPath: paths[offset],
        publicKey: result.publicKey,
        address: result.address
      }
    } else {
      throw new Error('Invalid Ledger account export')
    }
    const account = createLedgerMultichainHardwareCredential({
      deviceModel: result.deviceModel,
      deviceName: result.deviceName,
      accounts: [publicAccount]
    }).accountExport.accounts[0]
    return {
      kind: 'public',
      account,
      deviceIndex: input.start + offset,
      registered: ledgerPickerRowRegistered(account, input.existing)
    }
  })
}
