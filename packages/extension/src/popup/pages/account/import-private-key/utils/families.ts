import type { PrivateKeyImportChainFamily } from '@/core/keyring/application/private-key-import-detection'
import { privateKeyImportFamilyOptions } from '@/services/wallet/private-key-import-options'

export const FAMILY_PRESENTATION = Object.freeze({
  eip155: {
    label: 'EVM',
    description: 'account.evmDescription',
    icon: 'token-branded:ethereum',
    defaultName: 'Imported EVM Wallet'
  },
  bip122: {
    label: 'Bitcoin',
    description: 'account.bitcoinDescription',
    icon: 'token-branded:bitcoin',
    defaultName: 'Imported Bitcoin Wallet'
  },
  solana: {
    label: 'Solana',
    description: 'account.solanaDescription',
    icon: 'token-branded:solana',
    defaultName: 'Imported Solana Wallet'
  },
  near: {
    label: 'NEAR',
    description: 'account.nearDescription',
    icon: 'token-branded:near',
    defaultName: 'Imported NEAR Wallet'
  }
} as const satisfies Record<PrivateKeyImportChainFamily, Record<string, string>>)

export const FAMILY_OPTIONS = privateKeyImportFamilyOptions(__ENABLED_CHAIN_FEATURE_FLAGS__)
export const AVAILABLE_FAMILIES = FAMILY_OPTIONS.filter(option => option.enabled).map(
  option => option.family
)
export const AVAILABLE_FAMILY_SET = new Set<PrivateKeyImportChainFamily>(AVAILABLE_FAMILIES)

export function familyPresentation(chainFamily: PrivateKeyImportChainFamily | null) {
  return chainFamily ? FAMILY_PRESENTATION[chainFamily] : null
}
