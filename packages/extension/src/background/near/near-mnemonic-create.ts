import { NEAR_NETWORKS } from '@/config/networks'
import { createNearAccessKeyStore } from '@/core/chains/near/access-keys'
import {
  applyNearMnemonicCreatePlan,
  createNearMnemonicCreateFinish,
  NEAR_SHORT_ACCOUNT_INDEX,
  nearCreateDuplicateForOpenedChain,
  planNearMnemonicCreate,
  planNearMnemonicCreateAfterChainOpen,
  readNearDerivedPublicAccount,
  takeNearChainOpened,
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

import {
  orderNearAccessKeyPublicKeys,
  rememberNearAccessKeyOrdinals
} from '@/core/chains/near/access-keys/labels'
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
  const opened = await takeNearChainOpened()
  const plan = planNearMnemonicCreateAfterChainOpen(
    planNearMnemonicCreate({
      source: account?.source ?? 'mnemonic',
      mode: input.mode,
      network: DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
      nearSelected: input.selectedNetworkFamilies?.includes('near') ?? false,
      kind: input.stagedKind ?? 'named',
      wordCount: input.mnemonic.split(' ').length,
      duplicate: nearCreateDuplicateForOpenedChain(input.duplicate, opened),
      accountIndex: account?.accountIndex ?? -1
    })
  )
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

async function runNearMnemonicKeyEffect<T>(
  walletId: string,
  accountId: string,
  accountIndex: number,
  apply: (effect: NearMnemonicCreateEffect) => Promise<T>
): Promise<T> {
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
    const result = await apply({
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
      },
      pinAccount(address, implicitAddress) {
        return pins.write(
          createNearIdentityPin({
            walletId,
            accountId,
            address,
            implicitAddress
          })
        )
      }
    })
    try {
      const stored = await keys.readScope({
        walletId,
        accountId,
        chainId: NEAR_MAINNET_CHAIN_ID
      })
      await rememberNearAccessKeyOrdinals(
        { network: 'mainnet', walletId, accountId },
        orderNearAccessKeyPublicKeys(
          stored.records.map(record => ({
            publicKey: record.publicKey,
            primary: stored.primaryPublicKey === record.publicKey,
            addedAt: record.addedAt ?? null,
            onDevice: true,
            createdBlock: null,
            ordinal: null
          }))
        )
      )
    } catch {
      // The keys are already saved. The next access-key list assigns any missing ordinal.
    }
    return result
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
