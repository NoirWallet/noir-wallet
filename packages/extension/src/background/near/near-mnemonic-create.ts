import { NEAR_NETWORKS } from '@/config/networks'
import { createNearAccessKeyStore } from '@/core/chains/near/access-keys'
import {
  applyNearAddedAccountPlan,
  applyNearMnemonicCreatePlan,
  createNearMnemonicCreateFinish,
  NEAR_SHORT_ACCOUNT_INDEX,
  planNearAddedAccount,
  planNearMnemonicCreate,
  readNearDerivedPublicAccount,
  type NearMnemonicAccountKind,
  type NearMnemonicCreateEffect,
  type NearMnemonicCreateRouteName,
  type NearMnemonicCreateSource,
  type NearMnemonicSavedKey
} from '@/core/chains/near/mnemonic-create'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { parseRawNearMlDsaAccessKey } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { KeySource } from '@/types/wallet'

import { credentialSession } from '../credential-session'
import { startImplicitNearAccountCreation } from './near-account-messages'
import { createExtensionNearIdentityPinStore, createNearIdentityPin } from './near-identity-pin'

const NEAR_MAINNET_CHAIN_ID = NEAR_NETWORKS.mainnet.chainId

export async function prepareMnemonicNearAccount(input: {
  readonly mode: 'create' | 'import'
  readonly mnemonic: string
  readonly selectedNetworkFamilies: readonly AccountNetworkFamily[] | undefined
  readonly duplicate: boolean
  readonly walletId: string
  readonly stagedKind: NearMnemonicAccountKind | null
}): Promise<{ readonly finish: () => NearMnemonicCreateRouteName }> {
  const account = readWalletAccount(input.walletId)
  const plan = planNearMnemonicCreate({
    source: account?.source ?? 'mnemonic',
    mode: input.mode,
    network: DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
    nearSelected: input.selectedNetworkFamilies?.includes('near') ?? false,
    kind: input.stagedKind ?? 'named',
    wordCount: input.mnemonic.split(' ').length,
    duplicate: input.duplicate,
    accountIndex: account?.accountIndex ?? -1
  })
  if ((plan.keys.length > 0 || plan.pinImplicit) && !account) {
    throw new Error('Wallet setup produced no account')
  }
  if (account && (plan.keys.length > 0 || plan.pinImplicit)) {
    await runNearMnemonicKeyEffect(
      input.walletId,
      account.accountId,
      NEAR_SHORT_ACCOUNT_INDEX,
      effect => applyNearMnemonicCreatePlan(plan, effect)
    )
  }
  return {
    finish: createNearMnemonicCreateFinish({
      plan,
      start: () =>
        startImplicitNearAccountCreation({
          walletId: input.walletId,
          accountId: account?.accountId ?? ''
        })
    })
  }
}

export async function prepareAddedNearAccount(input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearEnabled: boolean
  readonly wordCount: number
}): Promise<boolean> {
  const account = readWalletAccountById(input.walletId, input.accountId)
  if (!account) return false
  const plan = planNearAddedAccount({
    source: account.source,
    network: DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
    nearEnabled: input.nearEnabled,
    wordCount: input.wordCount,
    accountIndex: account.accountIndex
  })
  if (!plan.offerNamed) return false
  await runNearMnemonicKeyEffect(input.walletId, account.accountId, account.accountIndex, effect =>
    applyNearAddedAccountPlan(plan, account.accountIndex, effect)
  )
  return true
}

async function runNearMnemonicKeyEffect(
  walletId: string,
  accountId: string,
  accountIndex: number,
  apply: (effect: NearMnemonicCreateEffect) => Promise<void>
): Promise<void> {
  const client = new MultichainCommandClient(new BackgroundMultichainTransport())
  try {
    const binding = await credentialSession.getCredentialBinding(walletId)
    const keys = createNearAccessKeyStore({
      async get(storageKeys) {
        const stored = await chrome.storage.local.get([...storageKeys])
        const result: Record<string, unknown> = {}
        for (const key of storageKeys) {
          if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
        }
        return result
      },
      async set(values) {
        await chrome.storage.local.set({ ...values })
      }
    })
    const pins = createExtensionNearIdentityPinStore()
    await apply({
      derive(scheme) {
        return scheme === 'ed25519'
          ? client.execute(
              {
                operation: 'account.derive-public',
                binding,
                payload: {
                  family: 'near',
                  chainId: NEAR_MAINNET_CHAIN_ID,
                  accountIndex
                }
              },
              value => {
                const derived = readNearDerivedPublicAccount(value, accountIndex)
                return { publicKey: derived.publicKey, implicitAddress: derived.address }
              }
            )
          : client.execute(
              {
                operation: 'account.derive-public',
                binding,
                payload: {
                  family: 'near-ml-dsa-65',
                  chainId: NEAR_MAINNET_CHAIN_ID,
                  accountIndex
                }
              },
              value => {
                const derived = parseRawNearMlDsaAccessKey(value)
                if (derived.chainId !== NEAR_MAINNET_CHAIN_ID) {
                  throw new Error('NEAR ML-DSA chain is invalid')
                }
                return {
                  publicKey: derived.publicKey,
                  publicKeyHash: derived.publicKeyHash,
                  implicitAddress: ''
                }
              }
            )
      },
      save(record) {
        return keys.save(storedKey(walletId, accountId, record))
      },
      setPrimary(_scheme, publicKey) {
        return keys.setPrimary(walletId, accountId, NEAR_MAINNET_CHAIN_ID, publicKey)
      },
      pinImplicit(implicitAddress) {
        return pins.write(
          createNearIdentityPin({
            walletId,
            accountId,
            address: implicitAddress,
            implicitAddress
          })
        )
      }
    })
  } finally {
    await client.destroy()
  }
}

function storedKey(
  walletId: string,
  accountId: string,
  record: NearMnemonicSavedKey
): NearMnemonicSavedKey & {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: 'near:mainnet'
} {
  return {
    walletId,
    accountId,
    chainId: NEAR_MAINNET_CHAIN_ID,
    ...record
  }
}

function readWalletAccountById(
  walletId: string,
  accountId: string
): {
  readonly accountId: string
  readonly accountIndex: number
  readonly source: NearMnemonicCreateSource
} | null {
  const wallet = useWalletStore.getState().getWallet(walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  if (!wallet || !account || !Number.isSafeInteger(account.derivationIndex)) return null
  return {
    accountId: account.id,
    accountIndex: account.derivationIndex,
    source: sourceFromKey(wallet.keySource)
  }
}

function readWalletAccount(walletId: string): {
  readonly accountId: string
  readonly accountIndex: number
  readonly source: NearMnemonicCreateSource
} | null {
  const wallet = useWalletStore.getState().getWallet(walletId)
  const account =
    wallet?.accounts.find(item => item.derivationIndex === NEAR_SHORT_ACCOUNT_INDEX) ??
    wallet?.accounts[0]
  if (!wallet || !account || !Number.isSafeInteger(account.derivationIndex)) return null
  return {
    accountId: account.id,
    accountIndex: account.derivationIndex,
    source: sourceFromKey(wallet.keySource)
  }
}

function sourceFromKey(keySource: KeySource | undefined): NearMnemonicCreateSource {
  if (keySource === 'private-key') return 'private-key'
  if (keySource === 'ledger' || keySource === 'keystone') return 'ledger'
  return 'mnemonic'
}
