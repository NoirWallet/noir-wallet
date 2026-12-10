import type { HardwareCredentialSessionProvider } from '@/infrastructure/keyring/bitcoin-address-derivation-router'
import type { BitcoinSigningCredentialBindingProvider } from '@/infrastructure/keyring/multichain/bitcoin-signing-client'
import type { EvmSigningCredentialBindingProvider } from '@/infrastructure/keyring/multichain/evm-signing-client'
import type { NearSigningCredentialBindingProvider } from '@/infrastructure/keyring/multichain/near-signing-client'
import type { SolanaSigningCredentialBindingProvider } from '@/infrastructure/keyring/multichain/solana-signing-client'

export interface WalletCredentialSession
  extends
    EvmSigningCredentialBindingProvider,
    NearSigningCredentialBindingProvider,
    SolanaSigningCredentialBindingProvider,
    BitcoinSigningCredentialBindingProvider,
    HardwareCredentialSessionProvider {
  getUnlockEpoch(): Promise<string | null>
}
