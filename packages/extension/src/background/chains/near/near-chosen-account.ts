import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { credentialSession } from '../../wallet/credential-session'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { parseChainId, getBitcoinChainId, getZcashChainId } from '@/core/chains/registry'
import { networkSwitchBitcoinDerivation } from '../../bootstrap/context'
import { deriveSoftwareEd25519NetworkMetadata } from '../../wallet/software-ed25519-metadata'
import { backgroundZcashWalletRuntime } from '../zcash/zcash-wallet-runtime'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { nearMnemonicWordCount } from '@/core/chains/near/mnemonic-create'
import {
  handleNearNamedAccountMessage,
  startImplicitNearAccountCreation
} from './near-account-messages'

export async function readUnlockedMnemonicWordCount(walletId: string): Promise<12 | 24 | null> {
  const password = backgroundZcashWalletRuntime.getSessionPassword()
  if (!password) return null
  try {
    const phrase = await credentialLifecycle.loadWalletSeedPhrase(walletId, password)
    const count = nearMnemonicWordCount(phrase)
    return count === 12 || count === 24 ? count : null
  } catch {
    return null
  }
}

export async function startChosenNearAccount(input: {
  readonly walletId: string
  readonly accountId: string
  readonly kind: 'implicit' | 'named'
  readonly nearAccountId: string
}): Promise<boolean> {
  const result =
    input.kind === 'implicit'
      ? await startImplicitNearAccountCreation({
          walletId: input.walletId,
          accountId: input.accountId
        })
      : await handleNearNamedAccountMessage({
          type: 'NEAR_NAMED_ACCOUNT_CREATE',
          walletId: input.walletId,
          accountId: input.accountId,
          nearAccountId: input.nearAccountId
        })
  return result.status === 'created'
}

export async function writeChosenNearChainAccount(input: {
  readonly walletId: string
  readonly accountId: string
  readonly identity: string
  readonly implicitAddress: string
}): Promise<void> {
  await rehydrateWalletStore()
  const wallet = useWalletStore.getState().getWallet(input.walletId)
  const account = wallet?.accounts.find(item => item.id === input.accountId)
  if (!wallet || !account || isZcashHardwareKeySource(wallet.keySource)) {
    throw new Error('Software wallet account is unavailable')
  }
  if (!(await credentialSession.bindZcashCredential(input.walletId))) {
    throw new Error('The Wallet credential session expired. Unlock and try again.')
  }
  const target = DEFAULT_NETWORK
  const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
    input.walletId,
    target
  )
  const zcash = zcashAddresses[input.accountId]
  if (!zcash) throw new Error('Unable to derive the target Zcash Account')
  const bitcoin = await networkSwitchBitcoinDerivation.deriveAddress(
    parseKeyDomainId(input.walletId),
    {
      chainId: parseChainId(getBitcoinChainId(target)).id,
      addressType: 'p2wpkh',
      accountIndex: account.derivationIndex,
      change: false,
      addressIndex: 0
    }
  )
  const ed25519 = await deriveSoftwareEd25519NetworkMetadata({
    keyDomainId: input.walletId,
    accountIndex: account.derivationIndex,
    network: target,
    solanaEnabled: false,
    nearEnabled: true,
    nearIdentity: { address: input.identity, implicitAddress: input.implicitAddress }
  })
  if (!ed25519.near) throw new Error('NEAR account is unavailable')
  await credentialLifecycle.synchronizeNetworkAccountMetadata([
    {
      keyDomainId: parseKeyDomainId(input.walletId),
      accountId: parseAccountId(input.accountId),
      accountIndex: account.derivationIndex,
      zcashNetwork: target,
      zcashChainId: getZcashChainId(target),
      zcashAddresses: zcash,
      bitcoin,
      near: ed25519.near
    }
  ])
}
