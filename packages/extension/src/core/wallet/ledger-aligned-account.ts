import type {
  LedgerChainFamily,
  LedgerHardwareCredential,
  LedgerPublicAccount
} from './hardware-wallet-data'
import {
  isLedgerDerivationIndex,
  ledgerPageForIndex,
  type LedgerDerivationIndex,
  type LedgerPageNumber
} from './ledger-account-page'
import { evmFirstChainSharedIndex, evmPathFields } from './evm-ledger-selection'
import {
  ledgerSolanaDerivationPath,
  type LedgerDerivationMode,
  type LedgerEvmDerivationMode
} from './ledger-derivation-path'
import type { LedgerPathFixed } from './ledger-path-template'
import { getZcashAccountIndexFromPath, getZip32AccountPath } from '@/lib/zcash-derivation'
import type { Network } from '@/types'

type LedgerFollowerSource = {
  readonly sourceOrigin: 'picked' | 'existing'
  readonly sourceFamily: LedgerChainFamily
  readonly sourcePath: string
  readonly otherPaths: readonly LedgerSharedPath[]
}

export type LedgerPickerConstraint =
  | { readonly kind: 'free' }
  | {
      readonly kind: 'mode-locked'
      readonly mode: LedgerDerivationMode
      readonly fixed?: LedgerPathFixed
    }
  | (LedgerFollowerSource & {
      readonly kind: 'index-locked'
      readonly mode: LedgerDerivationMode
      readonly page: LedgerPageNumber
      readonly pagedIndex: LedgerDerivationIndex
      readonly fixed?: LedgerPathFixed
      readonly derivationPath: string
    })
  | (LedgerFollowerSource & {
      readonly kind: 'evm-field-locked'
      readonly sharedIndex: LedgerDerivationIndex
    })
  | (LedgerFollowerSource & {
      readonly kind: 'near-field-locked'
      readonly sharedIndex: LedgerDerivationIndex
    })

export type LedgerSharedPath = {
  readonly family: LedgerChainFamily
  readonly derivationPath: string
}

export type LedgerSharedIndexResult =
  | { readonly status: 'none' }
  | { readonly status: 'unreadable' }
  | {
      readonly status: 'aligned'
      readonly sharedIndex: LedgerDerivationIndex
      readonly sourceFamily: LedgerChainFamily
      readonly sourcePath: string
      readonly otherPaths: readonly LedgerSharedPath[]
    }

const CHAIN_NAME: Record<LedgerChainFamily, string> = {
  zcash: 'Zcash',
  bitcoin: 'Bitcoin',
  evm: 'EVM',
  solana: 'Solana',
  near: 'NEAR'
}

const SOLANA_ROOT = "m/44'/501'"
const EVM_LEDGER_LIVE = /^m\/44'\/60'\/(0|[1-9]\d*)'\/0\/0$/
const EVM_STANDARD = /^m\/44'\/60'\/(0|[1-9]\d*)'\/0\/(0|[1-9]\d*)$/
const EVM_LEGACY = /^m\/44'\/60'\/(0|[1-9]\d*)'\/(0|[1-9]\d*)$/
const BITCOIN_MAINNET = /^m\/84'\/0'\/(0|[1-9]\d*)'$/
const BITCOIN_TESTNET = /^m\/84'\/1'\/(0|[1-9]\d*)'$/
const SOLANA_STANDARD = /^m\/44'\/501'\/(0|[1-9]\d*)'\/0'$/
const SOLANA_LEGACY = /^m\/44'\/501'\/(0|[1-9]\d*)'$/
const NEAR_ACCOUNT_SLOT_ZERO = /^m\/44'\/397'\/0'\/0'\/(0|[1-9]\d*)'$/
const NEAR_NOIR = /^m\/44'\/397'\/(0|[1-9]\d*)'\/0'\/1'$/
const NEAR_STANDARD = /^m\/44'\/397'\/(0|[1-9]\d*)'\/0'\/(0|[1-9]\d*)'$/

function readableIndex(value: number | null): LedgerDerivationIndex | null {
  if (value === null || !isLedgerDerivationIndex(value)) return null
  return value
}

function matchedIndex(path: string, pattern: RegExp): number | null {
  const match = pattern.exec(path)
  return match ? Number(match[1]) : null
}

function sharedAccountOrIndex(account: number, index: number): number {
  return account === 0 ? index : account
}

function evmSharedIndex(path: string): number | null {
  const live = matchedIndex(path, EVM_LEDGER_LIVE)
  if (live !== null) return live
  const standard = EVM_STANDARD.exec(path)
  if (standard?.[1] !== undefined && standard[2] !== undefined) {
    return sharedAccountOrIndex(Number(standard[1]), Number(standard[2]))
  }
  const legacy = EVM_LEGACY.exec(path)
  if (legacy?.[1] === undefined || legacy[2] === undefined) return null
  return sharedAccountOrIndex(Number(legacy[1]), Number(legacy[2]))
}

function bitcoinSharedIndex(path: string, network: Network): number | null {
  return matchedIndex(path, network === 'mainnet' ? BITCOIN_MAINNET : BITCOIN_TESTNET)
}

function solanaSharedIndex(path: string): number | null {
  if (path === SOLANA_ROOT) return 0
  const standard = matchedIndex(path, SOLANA_STANDARD)
  if (standard !== null) return standard
  return matchedIndex(path, SOLANA_LEGACY)
}

function nearSharedIndex(path: string): number | null {
  const slot = matchedIndex(path, NEAR_ACCOUNT_SLOT_ZERO)
  if (slot !== null) return slot
  return matchedIndex(path, NEAR_NOIR)
}

/** Address index of a new NEAR import. A changed account segment does not replace it. */
export function nearFirstChainSharedIndex(path: string): LedgerDerivationIndex | null {
  const match = NEAR_STANDARD.exec(path)
  const indexText = match?.[2]
  if (indexText === undefined) return null
  const index = Number(indexText)
  return isLedgerDerivationIndex(index) ? index : null
}

/** Shared index written on a new import. EVM and NEAR use the field a later chain locks. */
export function ledgerNewImportAlignedIndex(input: {
  readonly family: LedgerChainFamily
  readonly derivationPath: string
  readonly network: Network
  readonly evmMode?: LedgerEvmDerivationMode
}): LedgerDerivationIndex | null {
  switch (input.family) {
    case 'evm': {
      if (input.evmMode === undefined) return null
      const fields = evmPathFields(input.derivationPath)
      if (!fields || fields.legacy !== (input.evmMode === 'legacy')) return null
      return evmFirstChainSharedIndex({
        mode: input.evmMode,
        account: fields.account,
        addressIndex: fields.addressIndex
      })
    }
    case 'near':
      return nearFirstChainSharedIndex(input.derivationPath)
    case 'zcash':
      return readableIndex(getZcashAccountIndexFromPath(input.network, input.derivationPath))
    case 'bitcoin':
      return readableIndex(bitcoinSharedIndex(input.derivationPath, input.network))
    case 'solana':
      return readableIndex(solanaSharedIndex(input.derivationPath))
  }
}

function sharedIndexOf(
  account: LedgerPublicAccount,
  network: Network
): LedgerDerivationIndex | null {
  switch (account.family) {
    case 'zcash':
      return readableIndex(getZcashAccountIndexFromPath(network, account.derivationPath))
    case 'bitcoin':
      return readableIndex(bitcoinSharedIndex(account.derivationPath, network))
    case 'evm':
      return readableIndex(evmSharedIndex(account.derivationPath))
    case 'solana':
      return readableIndex(solanaSharedIndex(account.derivationPath))
    case 'near':
      return readableIndex(nearSharedIndex(account.derivationPath))
  }
}

function accountsOf(credential: LedgerHardwareCredential): readonly LedgerPublicAccount[] {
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

function onNetwork(
  account: LedgerPublicAccount,
  logicalAccountIndex: number,
  network: Network
): boolean {
  if (account.accountIndex !== logicalAccountIndex) return false
  return !('network' in account) || account.network === network
}

function storedAlignedIndex(
  accounts: readonly LedgerPublicAccount[]
): LedgerDerivationIndex | 'absent' | 'unreadable' {
  let stored: LedgerDerivationIndex | undefined
  for (const account of accounts) {
    if (account.alignedIndex === undefined) continue
    if (!isLedgerDerivationIndex(account.alignedIndex)) return 'unreadable'
    if (stored === undefined) {
      stored = account.alignedIndex
      continue
    }
    if (account.alignedIndex !== stored) return 'unreadable'
  }
  return stored === undefined ? 'absent' : stored
}

export function ledgerChooserConstraint(input: {
  readonly family: LedgerChainFamily
  readonly multiChain: boolean
}): Exclude<LedgerPickerConstraint, { readonly kind: 'index-locked' }> {
  if (input.multiChain && input.family === 'solana') {
    return { kind: 'mode-locked', mode: 'standard' }
  }
  return { kind: 'free' }
}

export function readSharedLedgerIndex(input: {
  readonly credential: LedgerHardwareCredential
  readonly logicalAccountIndex: number
  readonly network: Network
}): LedgerSharedIndexResult {
  const accounts = accountsOf(input.credential).filter(account =>
    onNetwork(account, input.logicalAccountIndex, input.network)
  )
  if (accounts.length === 0) return { status: 'none' }
  const stored = storedAlignedIndex(accounts)
  if (stored === 'unreadable') return { status: 'unreadable' }
  if (stored !== 'absent') {
    const source = accounts.find(account => account.alignedIndex === stored)
    if (!source) return { status: 'unreadable' }
    const otherPaths: LedgerSharedPath[] = []
    for (const account of accounts) {
      if (account.alignedIndex === stored) continue
      const inferred = sharedIndexOf(account, input.network)
      if (inferred === null || inferred === stored) continue
      otherPaths.push({ family: account.family, derivationPath: account.derivationPath })
    }
    return {
      status: 'aligned',
      sharedIndex: stored,
      sourceFamily: source.family,
      sourcePath: source.derivationPath,
      otherPaths
    }
  }
  let source: {
    readonly sharedIndex: LedgerDerivationIndex
    readonly sourceFamily: LedgerChainFamily
    readonly sourcePath: string
  } | null = null
  const otherPaths: LedgerSharedPath[] = []
  for (const account of accounts) {
    const sharedIndex = sharedIndexOf(account, input.network)
    if (sharedIndex === null) continue
    if (!source) {
      source = {
        sharedIndex,
        sourceFamily: account.family,
        sourcePath: account.derivationPath
      }
      continue
    }
    if (sharedIndex !== source.sharedIndex) {
      otherPaths.push({ family: account.family, derivationPath: account.derivationPath })
    }
  }
  if (!source) return { status: 'unreadable' }
  return { status: 'aligned', ...source, otherPaths }
}

function followerPath(
  family: Exclude<LedgerChainFamily, 'evm' | 'near'>,
  network: Network,
  sharedIndex: LedgerDerivationIndex
): {
  readonly mode: LedgerDerivationMode
  readonly path: string
} {
  switch (family) {
    case 'zcash':
      return { mode: 'standard', path: getZip32AccountPath(network, sharedIndex) }
    case 'bitcoin':
      return {
        mode: 'standard',
        path: `m/84'/${network === 'mainnet' ? 0 : 1}'/${sharedIndex}'`
      }
    case 'solana':
      return { mode: 'standard', path: ledgerSolanaDerivationPath('standard', sharedIndex) }
  }
}

export function ledgerFollowerNotice(input: {
  readonly sourceOrigin: 'picked' | 'existing'
  readonly sourceFamily: LedgerChainFamily
  readonly sourcePath: string
  readonly followerFamily: LedgerChainFamily
  readonly derivationPath: string
  readonly otherPaths: readonly LedgerSharedPath[]
}): string {
  const lead =
    input.sourcePath === SOLANA_ROOT
      ? 'This Solana account has no account index. New networks use account 0.'
      : `Use the same Ledger and the same account path as ${
          input.sourceOrigin === 'existing' ? 'the current' : 'the'
        } ${CHAIN_NAME[input.sourceFamily]} address ${input.sourcePath}.`
  const notice = `${lead} Path: ${input.derivationPath}. To import a different path, import a single-chain ${CHAIN_NAME[input.followerFamily]} wallet.`
  if (input.otherPaths.length === 0) return notice
  const listed = input.otherPaths
    .map(path => `${CHAIN_NAME[path.family]} ${path.derivationPath}`)
    .join(', ')
  return `${notice} Other chains on this account use a different index: ${listed}. New networks follow ${input.sourcePath}.`
}

export function ledgerFollowerConstraint(input: {
  readonly family: LedgerChainFamily
  readonly network: Network
  readonly sharedIndex: LedgerDerivationIndex
  readonly sourceFamily: LedgerChainFamily
  readonly sourcePath: string
  readonly sourceOrigin: 'picked' | 'existing'
  readonly otherPaths: readonly LedgerSharedPath[]
}): Exclude<LedgerPickerConstraint, { readonly kind: 'free' } | { readonly kind: 'mode-locked' }> {
  const source = {
    sourceOrigin: input.sourceOrigin,
    sourceFamily: input.sourceFamily,
    sourcePath: input.sourcePath,
    otherPaths: input.otherPaths
  }
  if (input.family === 'evm') {
    return {
      kind: 'evm-field-locked',
      sharedIndex: input.sharedIndex,
      ...source
    }
  }
  if (input.family === 'near') {
    return {
      kind: 'near-field-locked',
      sharedIndex: input.sharedIndex,
      ...source
    }
  }
  const follower = followerPath(input.family, input.network, input.sharedIndex)
  return {
    kind: 'index-locked',
    mode: follower.mode,
    page: ledgerPageForIndex(input.sharedIndex),
    pagedIndex: input.sharedIndex,
    derivationPath: follower.path,
    ...source
  }
}
