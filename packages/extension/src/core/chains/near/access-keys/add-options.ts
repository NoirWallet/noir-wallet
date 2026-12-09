export type NearAddKeyWalletKind = 'mnemonic-24' | 'mnemonic-12' | 'private-key' | 'ledger' | 'pea'

export type NearAddKeyBlockedReason =
  | 'ledger'
  | 'pea'
  | 'account-not-on-chain'
  | 'insufficient-balance'

export interface NearAddKeyOptionsInput {
  readonly walletKind: NearAddKeyWalletKind
  readonly accountIndex: number
  readonly accountOnChain: boolean
  readonly balanceSufficient: boolean
  readonly walletSeedOnChain: boolean
  readonly walletSeedUsedByOtherAccount: boolean
  readonly hasOnChainEd25519FullAccess: boolean
  readonly hasLocalNotAddedEd25519: boolean
}

export type NearAddKeyMlDsaOption =
  | {
      readonly scheme: 'ml-dsa-65'
      readonly source: 'wallet-seed'
      readonly accountIndex: number
    }
  | {
      readonly scheme: 'ml-dsa-65'
      readonly source: 'new-mnemonic'
      readonly reason?: 'wallet-seed-used-by-other-account'
    }

export interface NearAddKeyEd25519Option {
  readonly scheme: 'ed25519'
  readonly source: 'new-mnemonic'
}

export type NearAddKeyOption = NearAddKeyMlDsaOption | NearAddKeyEd25519Option

export type NearAddKeyAvailability =
  | {
      readonly available: false
      readonly reason: NearAddKeyBlockedReason
      readonly options: readonly []
    }
  | {
      readonly available: true
      readonly options: NearAddKeyReadyOptions
    }

type NearAddKeyReadyOptions =
  | readonly [NearAddKeyMlDsaOption]
  | readonly [NearAddKeyMlDsaOption, NearAddKeyEd25519Option]

interface AddKeyFlags {
  readonly accountOnChain: boolean
  readonly balanceSufficient: boolean
  readonly walletSeedOnChain: boolean
  readonly walletSeedUsedByOtherAccount: boolean
  readonly hasOnChainEd25519FullAccess: boolean
  readonly hasLocalNotAddedEd25519: boolean
}

export function nearAddKeyOptions(input: NearAddKeyOptionsInput): NearAddKeyAvailability {
  const walletKind = readWalletKind(input.walletKind)
  const accountIndex = readAccountIndex(input.accountIndex)
  const flags = readFlags(input)
  if (walletKind === 'ledger') return blocked('ledger')
  if (walletKind === 'pea') return blocked('pea')
  if (!flags.accountOnChain) return blocked('account-not-on-chain')
  if (!flags.balanceSufficient) return blocked('insufficient-balance')
  const mlDsa = mlDsaOption(walletKind, flags, accountIndex)
  const ed25519 = ed25519Option(flags)
  return ed25519 ? ready(mlDsa, ed25519) : ready(mlDsa)
}

function mlDsaOption(
  walletKind: NearAddKeyWalletKind,
  flags: AddKeyFlags,
  accountIndex: number
): NearAddKeyMlDsaOption {
  if (
    walletKind === 'mnemonic-24' &&
    !flags.walletSeedOnChain &&
    !flags.walletSeedUsedByOtherAccount
  ) {
    return Object.freeze({ scheme: 'ml-dsa-65', source: 'wallet-seed', accountIndex })
  }
  if (walletKind === 'mnemonic-24' && flags.walletSeedUsedByOtherAccount) {
    return Object.freeze({
      scheme: 'ml-dsa-65',
      source: 'new-mnemonic',
      reason: 'wallet-seed-used-by-other-account'
    })
  }
  return Object.freeze({ scheme: 'ml-dsa-65', source: 'new-mnemonic' })
}

function ed25519Option(flags: AddKeyFlags): NearAddKeyEd25519Option | undefined {
  if (flags.hasOnChainEd25519FullAccess || flags.hasLocalNotAddedEd25519) return undefined
  return Object.freeze({ scheme: 'ed25519', source: 'new-mnemonic' })
}

function ready(
  mlDsa: NearAddKeyMlDsaOption,
  ed25519?: NearAddKeyEd25519Option
): NearAddKeyAvailability {
  if (ed25519) {
    const options: readonly [NearAddKeyMlDsaOption, NearAddKeyEd25519Option] = Object.freeze([
      mlDsa,
      ed25519
    ])
    return Object.freeze({ available: true, options })
  }
  const options: readonly [NearAddKeyMlDsaOption] = Object.freeze([mlDsa])
  return Object.freeze({ available: true, options })
}

function blocked(reason: NearAddKeyBlockedReason): NearAddKeyAvailability {
  const options: readonly [] = Object.freeze([])
  return Object.freeze({ available: false, reason, options })
}

function readWalletKind(value: NearAddKeyWalletKind): NearAddKeyWalletKind {
  switch (value) {
    case 'mnemonic-24':
    case 'mnemonic-12':
    case 'private-key':
    case 'ledger':
    case 'pea':
      return value
    default: {
      const unexpected: never = value
      throw new Error(`NEAR add key wallet kind is invalid: ${String(unexpected)}`)
    }
  }
}

function readFlags(input: NearAddKeyOptionsInput): AddKeyFlags {
  return Object.freeze({
    accountOnChain: readFlag(input.accountOnChain, 'NEAR add key accountOnChain'),
    balanceSufficient: readFlag(input.balanceSufficient, 'NEAR add key balanceSufficient'),
    walletSeedOnChain: readFlag(input.walletSeedOnChain, 'NEAR add key walletSeedOnChain'),
    walletSeedUsedByOtherAccount: readFlag(
      input.walletSeedUsedByOtherAccount,
      'NEAR add key walletSeedUsedByOtherAccount'
    ),
    hasOnChainEd25519FullAccess: readFlag(
      input.hasOnChainEd25519FullAccess,
      'NEAR add key hasOnChainEd25519FullAccess'
    ),
    hasLocalNotAddedEd25519: readFlag(
      input.hasLocalNotAddedEd25519,
      'NEAR add key hasLocalNotAddedEd25519'
    )
  })
}

function readFlag(value: boolean, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`)
  return value
}

function readAccountIndex(value: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= 2 ** 31) {
    throw new Error('NEAR access key account index is invalid')
  }
  return value
}
