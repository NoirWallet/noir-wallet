import {
  LEDGER_CHAIN_FAMILIES,
  type LedgerChainFamily,
  type LedgerHardwareCredential,
  type LedgerPublicAccount
} from '@/core/wallet/hardware-wallet-data'
import {
  isLedgerDerivationIndex,
  parseLedgerDerivationIndex,
  type LedgerDerivationIndex
} from '@/core/wallet/ledger-account-page'
import {
  ledgerEvmDerivationPath,
  ledgerSolanaDerivationPath
} from '@/core/wallet/ledger-derivation-path'
import { ledgerTemplatePath } from '@/core/wallet/ledger-path-template'
import { getZcashAccountIndexFromPath, getZip32AccountPath } from '@/lib/zcash-derivation'
import type { Network } from '@/types'

export interface LedgerAlignedChain {
  readonly family: LedgerChainFamily
  readonly derivationPath: string
  readonly sharedAccountIndex: LedgerDerivationIndex | null
}

export type LedgerAlignedExtension =
  | { readonly status: 'picker' }
  | {
      readonly status: 'aligned'
      readonly sharedAccountIndex: LedgerDerivationIndex
      readonly source: LedgerAlignedChain
      readonly additions: readonly LedgerAlignedChain[]
      readonly divergent: readonly LedgerAlignedChain[]
      readonly unindexed: readonly LedgerAlignedChain[]
    }
  | { readonly status: 'unreadable' }

export type LedgerCreateAlignment =
  | { readonly status: 'single' }
  | {
      readonly status: 'aligned'
      readonly sharedAccountIndex: LedgerDerivationIndex
      readonly additions: readonly LedgerAlignedChain[]
    }
  | { readonly status: 'unreadable' }

type IndexedPath =
  | { readonly kind: 'index'; readonly index: LedgerDerivationIndex }
  | { readonly kind: 'root' }
  | { readonly kind: 'skip' }

function derivationIndex(value: number): LedgerDerivationIndex {
  if (!isLedgerDerivationIndex(value)) throw new Error('Invalid Ledger derivation index')
  return value
}

const ZERO_INDEX = derivationIndex(0)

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

function pathParts(path: string): readonly string[] | null {
  if (!path.startsWith('m/') || path.length > 128) return null
  const parts = path.slice(2).split('/')
  if (parts.length === 0 || parts.some(part => part.length === 0)) return null
  return parts
}

function hardenedIndex(part: string): LedgerDerivationIndex | null {
  if (!part.endsWith("'")) return null
  const parsed = parseLedgerDerivationIndex(part.slice(0, -1))
  return parsed.ok ? parsed.index : null
}

function plainIndex(part: string): LedgerDerivationIndex | null {
  if (part.endsWith("'")) return null
  const parsed = parseLedgerDerivationIndex(part)
  return parsed.ok ? parsed.index : null
}

// A zero account slot stores N in the address slot. Any other account slot is N,
// including NEAR Noir where the last component stays 1'.
function accountIndexFromSlots(
  account: LedgerDerivationIndex,
  address: LedgerDerivationIndex
): LedgerDerivationIndex {
  return account === 0 ? address : account
}

function readZcash(path: string, network: Network): LedgerDerivationIndex | null {
  const index = getZcashAccountIndexFromPath(network, path)
  return isLedgerDerivationIndex(index) ? index : null
}

function readBitcoin(path: string, network: Network): LedgerDerivationIndex | null {
  const parts = pathParts(path)
  if (parts === null || parts.length !== 3) return null
  const coin = network === 'mainnet' ? "0'" : "1'"
  if (parts[0] !== "84'" || parts[1] !== coin) return null
  return hardenedIndex(parts[2])
}

function readSolana(path: string): IndexedPath {
  const parts = pathParts(path)
  if (parts === null || parts[0] !== "44'" || parts[1] !== "501'") return { kind: 'skip' }
  if (parts.some(part => hardenedIndex(part) === null)) return { kind: 'skip' }
  if (parts.length === 2) return { kind: 'root' }
  const account = hardenedIndex(parts[2])
  if (account === null) return { kind: 'skip' }
  if (parts.length === 3) return { kind: 'index', index: account }
  if (parts.length === 4 && parts[3] === "0'") return { kind: 'index', index: account }
  return { kind: 'skip' }
}

function readEvm(path: string): LedgerDerivationIndex | null {
  const parts = pathParts(path)
  if (parts === null || parts[0] !== "44'" || parts[1] !== "60'") return null
  if (parts.length === 5 && parts[3] === '0') {
    const account = hardenedIndex(parts[2])
    const address = plainIndex(parts[4])
    if (account === null || address === null) return null
    return accountIndexFromSlots(account, address)
  }
  if (parts.length === 4 && parts[2] === "0'") return plainIndex(parts[3])
  return null
}

function readNear(path: string): LedgerDerivationIndex | null {
  const parts = pathParts(path)
  if (parts === null || parts.length !== 5) return null
  if (parts[0] !== "44'" || parts[1] !== "397'" || parts[3] !== "0'") return null
  const account = hardenedIndex(parts[2])
  const address = hardenedIndex(parts[4])
  if (account === null || address === null) return null
  return accountIndexFromSlots(account, address)
}

function readPath(account: LedgerPublicAccount, network: Network): IndexedPath {
  switch (account.family) {
    case 'zcash': {
      const index = readZcash(account.derivationPath, network)
      return index === null ? { kind: 'skip' } : { kind: 'index', index }
    }
    case 'bitcoin': {
      const index = readBitcoin(account.derivationPath, network)
      return index === null ? { kind: 'skip' } : { kind: 'index', index }
    }
    case 'solana':
      return readSolana(account.derivationPath)
    case 'evm': {
      const index = readEvm(account.derivationPath)
      return index === null ? { kind: 'skip' } : { kind: 'index', index }
    }
    case 'near': {
      const index = readNear(account.derivationPath)
      return index === null ? { kind: 'skip' } : { kind: 'index', index }
    }
  }
}

function additionPath(
  family: LedgerChainFamily,
  network: Network,
  account: LedgerDerivationIndex
): string {
  switch (family) {
    case 'zcash':
      return getZip32AccountPath(network, account)
    case 'evm':
      return ledgerEvmDerivationPath('ledger-live', account)
    case 'near':
      return ledgerTemplatePath({ templateId: 'near', account }, ZERO_INDEX)
    case 'bitcoin':
      return `m/84'/${network === 'mainnet' ? 0 : 1}'/${account}'`
    case 'solana':
      return ledgerSolanaDerivationPath('standard', account)
  }
}

function selectedFamilies(families: readonly LedgerChainFamily[]): readonly LedgerChainFamily[] {
  return LEDGER_CHAIN_FAMILIES.filter(family => families.includes(family))
}

// readPath only switches on family and the path. The remaining fields exist so the
// value is a LedgerPublicAccount. Zcash carries the network with that path.
function accountForRead(
  family: LedgerChainFamily,
  derivationPath: string,
  network: Network
): LedgerPublicAccount {
  const accountIndex = 0
  switch (family) {
    case 'zcash':
      return { family, accountIndex, derivationPath, network, ufvk: '', accountHdIndex: 0 }
    case 'bitcoin':
      return {
        family,
        accountIndex,
        derivationPath,
        network,
        xpub: '',
        masterFingerprintHex: '',
        publicKey: '',
        address: ''
      }
    case 'evm':
      return { family, accountIndex, derivationPath, publicKey: '', address: '' }
    case 'solana':
      return { family, accountIndex, derivationPath, publicKey: '', address: '' }
    case 'near':
      return { family, accountIndex, derivationPath, publicKey: '', address: '' }
  }
}

export function ledgerChooserFamily(
  families: readonly LedgerChainFamily[]
): LedgerChainFamily | null {
  const selected = selectedFamilies(families)
  return selected.length < 2 ? null : (selected[0] ?? null)
}

export function ledgerCreateAlignment(input: {
  readonly sourceFamily: LedgerChainFamily
  readonly sourcePath: string
  readonly network: Network
  readonly families: readonly LedgerChainFamily[]
}): LedgerCreateAlignment {
  const selected = selectedFamilies(input.families)
  if (selected.length < 2 || !selected.includes(input.sourceFamily)) return { status: 'single' }
  const read = readPath(
    accountForRead(input.sourceFamily, input.sourcePath, input.network),
    input.network
  )
  if (read.kind !== 'index') return { status: 'unreadable' }
  const additions: LedgerAlignedChain[] = []
  for (const family of selected) {
    if (family === input.sourceFamily) continue
    additions.push({
      family,
      derivationPath: additionPath(family, input.network, read.index),
      sharedAccountIndex: read.index
    })
  }
  return { status: 'aligned', sharedAccountIndex: read.index, additions }
}

function additionChains(
  families: readonly LedgerChainFamily[],
  accounts: readonly LedgerPublicAccount[],
  network: Network,
  sharedAccountIndex: LedgerDerivationIndex
): readonly LedgerAlignedChain[] {
  const registered = new Set(accounts.map(account => account.family))
  const additions: LedgerAlignedChain[] = []
  for (const family of families) {
    if (registered.has(family) || additions.some(item => item.family === family)) continue
    additions.push({
      family,
      derivationPath: additionPath(family, network, sharedAccountIndex),
      sharedAccountIndex
    })
  }
  return additions
}

function sameLogicalAccount(
  account: LedgerPublicAccount,
  logicalAccountIndex: number,
  network: Network
): boolean {
  return (
    account.accountIndex === logicalAccountIndex &&
    (!('network' in account) || account.network === network)
  )
}

export function ledgerAlignedExtension(input: {
  readonly credential: LedgerHardwareCredential | undefined
  readonly logicalAccountIndex: number
  readonly network: Network
  readonly families: readonly LedgerChainFamily[]
}): LedgerAlignedExtension {
  const accounts = (
    input.credential === undefined ? [] : ledgerCredentialAccounts(input.credential)
  ).filter(account => sameLogicalAccount(account, input.logicalAccountIndex, input.network))
  if (accounts.length === 0) return { status: 'picker' }

  let source: LedgerAlignedChain | undefined
  let sharedAccountIndex: LedgerDerivationIndex | undefined
  const divergent: LedgerAlignedChain[] = []
  const unindexed: LedgerAlignedChain[] = []
  for (const account of accounts) {
    const read = readPath(account, input.network)
    if (read.kind === 'skip') continue
    if (read.kind === 'root') {
      unindexed.push({
        family: account.family,
        derivationPath: account.derivationPath,
        sharedAccountIndex: null
      })
      continue
    }
    if (source === undefined || sharedAccountIndex === undefined) {
      source = {
        family: account.family,
        derivationPath: account.derivationPath,
        sharedAccountIndex: read.index
      }
      sharedAccountIndex = read.index
      continue
    }
    if (read.index !== sharedAccountIndex) {
      divergent.push({
        family: account.family,
        derivationPath: account.derivationPath,
        sharedAccountIndex: read.index
      })
    }
  }

  if (source === undefined || sharedAccountIndex === undefined) {
    const root = unindexed[0]
    if (root === undefined) return { status: 'unreadable' }
    return {
      status: 'aligned',
      sharedAccountIndex: ZERO_INDEX,
      source: root,
      additions: additionChains(input.families, accounts, input.network, ZERO_INDEX),
      divergent,
      unindexed: unindexed.slice(1)
    }
  }

  return {
    status: 'aligned',
    sharedAccountIndex,
    source,
    additions: additionChains(input.families, accounts, input.network, sharedAccountIndex),
    divergent,
    unindexed
  }
}
