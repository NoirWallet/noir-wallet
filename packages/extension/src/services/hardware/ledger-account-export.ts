import {
  createLedgerMultichainHardwareCredential,
  ledgerAccountIdentity,
  type LedgerHardwareCredential,
  type LedgerPublicAccount,
  type LedgerChainFamily
} from '@/core/wallet/hardware-wallet-data'
import {
  discoverLedger,
  exportLedgerAccount,
  exportLedgerZcashShieldedAddresses,
  type LedgerSessionOptions,
  type LedgerTransport
} from '@/lib/ledger/device'
import { ledgerZcashPreviewMatches, type LedgerZcashPreviewIdentity } from './ledger-connect-model'
import { exportLedgerEvmAccount } from '@/lib/ledger/evm'
import { exportLedgerBitcoinAccount } from '@/lib/ledger/bitcoin'
import { exportLedgerSolanaAccount } from '@/lib/ledger/solana'
import { exportLedgerNearAccount } from '@/lib/ledger/near'
import {
  ledgerNearAccountFanOut,
  ledgerNearFanOutSelection
} from '@/core/wallet/ledger-near-account-fanout'
import { assertLedgerNearDelegatedFullAccess } from './ledger-near-bound-accounts'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import type { Network } from '@/types'
import { getZcashAccountIndexFromPath, getZip32AccountPath } from '@/lib/zcash-derivation'
import {
  isLedgerDerivationIndex,
  type LedgerDerivationIndex
} from '@/core/wallet/ledger-account-page'
import { ledgerAppName } from './ledger-device-status'

export function ledgerCredentialAccounts(
  credential: LedgerHardwareCredential
): readonly LedgerPublicAccount[] {
  if (credential.schemaVersion === 3) return credential.accountExport.accounts
  const network = credential.accountExport.ufvk.startsWith('uviewtest1') ? 'testnet' : 'mainnet'
  return [
    {
      family: 'zcash',
      accountIndex: 0,
      derivationPath: `m/32'/${network === 'mainnet' ? 133 : 1}'/${credential.accountExport.accountHdIndex}'`,
      network,
      ufvk: credential.accountExport.ufvk,
      accountHdIndex: credential.accountExport.accountHdIndex
    }
  ]
}

export type LedgerConfirmInteraction = 'verify-address' | 'register-wallet'

export type LedgerConfirmStep = {
  readonly family: LedgerChainFamily
  readonly app: string
  readonly interaction: LedgerConfirmInteraction
}

function ledgerFamilyImported(
  accounts: readonly LedgerPublicAccount[],
  family: LedgerChainFamily,
  accountIndex: number,
  network: Network
): boolean {
  return accounts.some(
    account =>
      account.family === family &&
      account.accountIndex === accountIndex &&
      (!('network' in account) || account.network === network)
  )
}

function ledgerConfirmStep(family: LedgerChainFamily, network: Network): LedgerConfirmStep {
  return {
    family,
    app: ledgerAppName(family, network),
    interaction: ledgerConfirmInteraction(family)
  }
}

export function ledgerConfirmInteraction(family: LedgerChainFamily): LedgerConfirmInteraction {
  switch (family) {
    case 'zcash':
      return 'register-wallet'
    case 'evm':
    case 'bitcoin':
    case 'solana':
    case 'near':
      return 'verify-address'
  }
}

export function ledgerImportConfirmFamily(input: {
  readonly families: readonly LedgerChainFamily[]
  readonly existing?: LedgerHardwareCredential
  readonly accountIndex: number
  readonly network: Network
}): LedgerChainFamily {
  const existing = input.existing ? ledgerCredentialAccounts(input.existing) : []
  const anchor = existing[0]
  if (anchor) return anchor.family
  for (const family of input.families) {
    if (!ledgerFamilyImported(existing, family, input.accountIndex, input.network)) return family
  }
  const first = input.families[0]
  if (!first) throw new Error('Select at least one Ledger chain account')
  return first
}

export function ledgerImportConfirmSteps(input: {
  readonly families: readonly LedgerChainFamily[]
  readonly existing?: LedgerHardwareCredential
  readonly accountIndex: number
  readonly network: Network
}): readonly LedgerConfirmStep[] {
  const existing = input.existing ? ledgerCredentialAccounts(input.existing) : []
  const steps: LedgerConfirmStep[] = []
  const anchor = existing[0]
  if (anchor) {
    steps.push(
      ledgerConfirmStep(anchor.family, 'network' in anchor ? anchor.network : input.network)
    )
  }
  for (const family of input.families) {
    if (ledgerFamilyImported(existing, family, input.accountIndex, input.network)) continue
    steps.push(ledgerConfirmStep(family, input.network))
  }
  return steps
}

export async function exportLedgerWalletAccounts(input: {
  readonly transport: LedgerTransport
  readonly network: Network
  readonly families: readonly LedgerChainFamily[]
  readonly deviceAccountIndex: number
  readonly accountIndex: number
  readonly device?: LedgerSessionOptions['device']
  readonly derivationPaths?: Partial<Record<LedgerChainFamily, string>>
  readonly expectedAccounts?: readonly LedgerPublicAccount[]
  readonly zcashPreview?: LedgerZcashPreviewIdentity
  readonly nearAccountIds?: readonly string[]
  readonly nearRpc?: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly alignedIndex?: LedgerDerivationIndex
  readonly existing?: LedgerHardwareCredential
  readonly signal: AbortSignal
  readonly onStep: (app: string, interaction?: string, confirmIndex?: number) => void
}) {
  input.signal.throwIfAborted()
  const device = input.device ?? (await discoverLedger(input.transport, input.signal))
  let metadata: { deviceModel: string; deviceName: string } | undefined
  let confirmIndex = 0
  const exportAccount = async (
    family: LedgerChainFamily,
    path?: string,
    network = input.network
  ): Promise<LedgerPublicAccount> => {
    const app = ledgerAppName(family, network)
    confirmIndex += 1
    const stepIndex = confirmIndex
    input.onStep(app, ledgerConfirmInteraction(family), stepIndex)
    input.signal.throwIfAborted()
    const options = {
      transport: input.transport,
      device,
      signal: input.signal,
      onInteraction: (interaction: string) => input.onStep(app, interaction, stepIndex)
    }
    if (!path) {
      throw new Error(
        family === 'zcash'
          ? 'Select a Zcash account'
          : family === 'near'
            ? 'Select a NEAR account'
            : 'Select a Ledger account'
      )
    }
    if (family === 'evm') {
      const result = await exportLedgerEvmAccount({
        ...options,
        accountIndex: input.deviceAccountIndex,
        derivationPath: path
      })
      metadata = result
      return {
        family,
        accountIndex: input.accountIndex,
        derivationPath: result.derivationPath,
        publicKey: result.publicKey,
        address: result.address
      }
    }
    if (family === 'bitcoin') {
      const result = await exportLedgerBitcoinAccount({
        ...options,
        network,
        accountIndex: input.deviceAccountIndex,
        derivationPath: path
      })
      metadata = result
      return {
        family,
        accountIndex: input.accountIndex,
        derivationPath: result.accountPath,
        network,
        xpub: result.xpub,
        masterFingerprintHex: result.masterFingerprintHex,
        publicKey: result.publicKey,
        address: result.address
      }
    }
    if (family === 'solana') {
      const result = await exportLedgerSolanaAccount(path, options)
      metadata = result
      return {
        family,
        accountIndex: input.accountIndex,
        derivationPath: result.path,
        publicKey: result.publicKey,
        address: result.address
      }
    }
    if (family === 'near') {
      const result = await exportLedgerNearAccount(path, options)
      metadata = result
      return {
        family,
        accountIndex: input.accountIndex,
        derivationPath: result.path,
        publicKey: result.publicKey,
        address: result.address
      }
    }
    // New exports pass derivationPaths.zcash as `path`. An existing wallet re-reads its Zcash anchor through the same argument.
    const hdIndex = getZcashAccountIndexFromPath(network, path)
    if (hdIndex === null) throw new Error('Select a Zcash account')
    const result = await exportLedgerAccount({ ...options, network, accountIndex: hdIndex })
    metadata = result
    return {
      family,
      accountIndex: input.accountIndex,
      derivationPath: getZip32AccountPath(network, hdIndex),
      network,
      ufvk: result.ufvk,
      accountHdIndex: hdIndex
    }
  }
  const existing = input.existing ? ledgerCredentialAccounts(input.existing) : []
  if (
    input.families.includes('zcash') &&
    !ledgerFamilyImported(existing, 'zcash', input.accountIndex, input.network)
  ) {
    const preview = input.zcashPreview
    if (!preview) throw new Error('Select a Zcash account')
    const hdIndex = getZcashAccountIndexFromPath(input.network, preview.derivationPath)
    if (hdIndex === null) throw new Error('Select a Zcash account')
    const [live] = await exportLedgerZcashShieldedAddresses({
      transport: input.transport,
      device,
      signal: input.signal,
      network: input.network,
      accountIndexes: [hdIndex]
    })
    if (!live || !ledgerZcashPreviewMatches(preview, live)) {
      throw new Error('Ledger account changed. Select the account again.')
    }
  }
  let anchorProof: LedgerPublicAccount | undefined
  if (existing.length) {
    const anchor = existing[0]
    const fresh = await exportAccount(
      anchor.family,
      anchor.derivationPath,
      'network' in anchor ? anchor.network : input.network
    )
    const normalized = createLedgerMultichainHardwareCredential({
      deviceModel: input.existing?.deviceModel ?? 'Ledger',
      deviceName: input.existing?.deviceName ?? 'Ledger',
      accounts: [{ ...fresh, accountIndex: anchor.accountIndex }]
    }).accountExport.accounts[0]
    if (ledgerAccountIdentity(normalized) !== ledgerAccountIdentity(anchor))
      throw new Error('Connected Ledger does not match this Wallet')
    anchorProof = anchor
  }
  const additions: LedgerPublicAccount[] = []
  for (const family of input.families) {
    input.signal.throwIfAborted()
    if (ledgerFamilyImported(existing, family, input.accountIndex, input.network)) continue
    const path = input.derivationPaths?.[family]
    if (!path) {
      throw new Error(
        family === 'zcash'
          ? 'Select a Zcash account'
          : family === 'near'
            ? 'Select a NEAR account'
            : 'Select a Ledger account'
      )
    }
    if (
      family === 'near' &&
      (input.nearAccountIds === undefined || input.nearAccountIds.length === 0)
    ) {
      throw new Error('Select a NEAR account')
    }
    const fresh = await exportAccount(family, path)
    if (!metadata) throw new Error('Ledger device metadata is unavailable')
    const normalized = createLedgerMultichainHardwareCredential({
      ...metadata,
      accounts: [fresh]
    }).accountExport.accounts[0]
    const expected = input.expectedAccounts?.find(account => account.family === family)
    if (expected && ledgerAccountIdentity(normalized) !== ledgerAccountIdentity(expected)) {
      throw new Error('Ledger account changed. Select the account again.')
    }
    const recorded = withAlignedIndex(normalized, input.alignedIndex)
    if (recorded.family === 'near') {
      const selected = ledgerNearFanOutSelection(input.nearAccountIds ?? [])
      if (!selected) throw new Error('Select a NEAR account')
      const rpc = input.nearRpc ?? (await openLedgerNearExportRpc(input.network, input.signal))
      await assertLedgerNearDelegatedFullAccess({
        publicKey: recorded.publicKey,
        implicitAccountId: recorded.address,
        accountIds: selected,
        rpc,
        signal: input.signal
      })
      additions.push(
        ...ledgerNearAccountFanOut({
          confirmed: recorded,
          logicalAccountIndex: input.accountIndex,
          occupiedIndexes: existing.map(account => account.accountIndex),
          selectedAccountIds: selected
        })
      )
    } else {
      additions.push(recorded)
    }
  }
  if (!metadata || (!additions.length && !existing.length))
    throw new Error('Select at least one Ledger chain account')
  const credential = createLedgerMultichainHardwareCredential({
    ...metadata,
    ...(input.existing?.ledgerSigningTransport === undefined
      ? {}
      : { ledgerSigningTransport: input.existing.ledgerSigningTransport }),
    accounts: [...existing, ...additions]
  })
  return { credential, anchorProof }
}

async function openLedgerNearExportRpc(
  network: Network,
  signal: AbortSignal
): Promise<Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>> {
  const settings = setActiveChainEndpointSettings(await chainEndpointSettingsClient.read())
  signal.throwIfAborted()
  const rpc = createConfiguredNearRpcClient(resolveNearRuntimeNetworkConfig(network, settings))
  await rpc.assertExpectedChain(signal)
  return rpc
}

function withAlignedIndex<Account extends LedgerPublicAccount>(
  account: Account,
  alignedIndex: LedgerDerivationIndex | undefined
): Account {
  if (!isLedgerDerivationIndex(alignedIndex)) return account
  return { ...account, alignedIndex }
}
