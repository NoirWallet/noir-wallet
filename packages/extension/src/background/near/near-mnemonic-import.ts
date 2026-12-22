import { NEAR_NETWORKS } from '@/config/networks'
import { createNearAccessKeyStore, type NearAccessKeyStore } from '@/core/chains/near/access-keys'
import {
  applyNearMnemonicImportPlan,
  clearNearImportAccountPage,
  planNearMnemonicImport,
  planNearMnemonicImportAfterChainOpen,
  stageNearImportAccountPage,
  type NearMnemonicImportChoice,
  type NearMnemonicImportEffect,
  type NearMnemonicImportSavedKey
} from '@/core/chains/near/mnemonic-import'
import {
  NEAR_SHORT_ACCOUNT_INDEX,
  nearCreateDuplicateForOpenedChain,
  nearMnemonicWordCount,
  readNearDerivedPublicAccount,
  takeNearChainOpened
} from '@/core/chains/near/mnemonic-create'
import type {
  NearMnemonicCreateRouteName,
  NearMnemonicCreateSource
} from '@/core/chains/near/mnemonic-create'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { parseRawNearMlDsaAccessKey } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { KeySource } from '@/types/wallet'

import {
  orderNearAccessKeyPublicKeys,
  rememberNearAccessKeyOrdinals
} from '@/core/chains/near/access-keys/labels'
import { credentialSession } from '../credential-session'
import { startImplicitNearAccountCreation } from './near-account-messages'
import { createExtensionNearIdentityPinStore, createNearIdentityPin } from './near-identity-pin'

export async function prepareImportedMnemonicNearAccount(input: {
  readonly mnemonic: string
  readonly nearSelected: boolean
  readonly duplicate: boolean
  readonly walletId: string
  readonly choice: NearMnemonicImportChoice | null
}): Promise<NearMnemonicCreateRouteName> {
  const account = readWalletAccount(input.walletId)
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const opened = await takeNearChainOpened()
  const plan = planNearMnemonicImportAfterChainOpen(
    planNearMnemonicImport({
      source: account?.source ?? 'mnemonic',
      mode: 'import',
      network,
      nearSelected: input.nearSelected,
      wordCount: input.mnemonic.split(' ').length,
      duplicate: nearCreateDuplicateForOpenedChain(input.duplicate, opened),
      accountIndex: account?.accountIndex ?? -1,
      choice: input.choice ?? { kind: 'skip' }
    })
  )
  if ((plan.keys.length > 0 || plan.pin !== null || plan.startImplicit) && !account) {
    throw new Error('Wallet setup produced no account')
  }
  const wordCount = nearMnemonicWordCount(input.mnemonic)
  const needsNearSetup = Boolean(
    account && (plan.keys.length > 0 || plan.pin !== null || plan.startImplicit)
  )
  if (needsNearSetup && (wordCount === 12 || wordCount === 24)) {
    await stageNearImportAccountPage(wordCount)
  } else {
    await clearNearImportAccountPage()
  }
  if (!account || (plan.keys.length === 0 && plan.pin === null && !plan.startImplicit)) {
    return applyNearMnemonicImportPlan(plan, unusedEffect(), null, account?.accountIndex ?? 0)
  }
  const routeName = await withNearImportTools(input.walletId, account.accountId, tools =>
    applyNearMnemonicImportPlan(
      plan,
      tools.effect,
      input.choice?.kind === 'discovered' ? input.choice.accountId : null,
      tools.accountIndex
    )
  )
  if (!(input.choice?.kind === 'pending' && routeName === 'named')) {
    await clearNearImportAccountPage()
  }
  return routeName
}

export interface NearImportTools {
  readonly network: 'mainnet' | 'testnet'
  readonly chainId: 'near:mainnet' | 'near:testnet'
  readonly accountIndex: number
  readonly keys: NearAccessKeyStore
  readonly effect: NearMnemonicImportEffect
}

export async function withNearImportTools<T>(
  walletId: string,
  accountId: string,
  run: (tools: NearImportTools) => Promise<T>
): Promise<T> {
  const account = readWalletAccountById(walletId, accountId)
  if (!account || (account.source === 'private-key' && account.accountIndex !== 0)) {
    throw new Error('NEAR import account is missing')
  }
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const chainId = NEAR_NETWORKS[network].chainId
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
    const effect: NearMnemonicImportEffect = {
      derive(scheme) {
        return scheme === 'ed25519'
          ? client.execute(
              {
                operation: 'account.derive-public',
                binding,
                payload: {
                  family: 'near',
                  chainId,
                  accountIndex: account.accountIndex
                }
              },
              value => {
                const derived = readNearDerivedPublicAccount(value, account.accountIndex)
                return { publicKey: derived.publicKey, implicitAddress: derived.address }
              }
            )
          : client.execute(
              {
                operation: 'account.derive-public',
                binding,
                payload: {
                  family: 'near-ml-dsa-65',
                  chainId,
                  accountIndex: account.accountIndex
                }
              },
              value => {
                const derived = parseRawNearMlDsaAccessKey(value)
                if (derived.chainId !== chainId) throw new Error('NEAR ML-DSA chain is invalid')
                return {
                  publicKey: derived.publicKey,
                  publicKeyHash: derived.publicKeyHash,
                  implicitAddress: ''
                }
              }
            )
      },
      save(record) {
        return keys.save(storedKey(walletId, account.accountId, chainId, record))
      },
      setPrimary(_scheme, publicKey) {
        return keys.setPrimary(walletId, account.accountId, chainId, publicKey)
      },
      pin(address, implicitAddress) {
        return pins.write(
          createNearIdentityPin({
            walletId,
            accountId: account.accountId,
            address,
            implicitAddress
          })
        )
      },
      startImplicit: () =>
        startImplicitNearAccountCreation({
          walletId,
          accountId: account.accountId
        }),
      now: () => Date.now()
    }
    const result = await run({ network, chainId, accountIndex: account.accountIndex, keys, effect })
    try {
      const stored = await keys.readScope({ walletId, accountId, chainId })
      await rememberNearAccessKeyOrdinals(
        { network, walletId, accountId },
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
  chainId: 'near:mainnet' | 'near:testnet',
  record: NearMnemonicImportSavedKey
): NearMnemonicImportSavedKey & {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: 'near:mainnet' | 'near:testnet'
} {
  return { walletId, accountId, chainId, ...record }
}

function unusedEffect(): NearMnemonicImportEffectStub {
  return {
    derive: () => Promise.reject(new Error('NEAR import does not derive keys')),
    save: () => Promise.reject(new Error('NEAR import does not save keys')),
    setPrimary: () => Promise.reject(new Error('NEAR import does not save keys')),
    pin: () => Promise.reject(new Error('NEAR import does not pin')),
    startImplicit: () => Promise.reject(new Error('NEAR import does not start implicit creation')),
    now: () => 0
  }
}

type NearMnemonicImportEffectStub = Parameters<typeof applyNearMnemonicImportPlan>[1]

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
  if (account.derivationIndex < 0 || account.derivationIndex >= 2 ** 31) return null
  return {
    accountId: account.id,
    accountIndex: account.derivationIndex,
    source: sourceFromKey(wallet.keySource)
  }
}

export async function deriveNearChoiceKeys(input: {
  readonly walletId: string
  readonly accountIndex: number
  readonly wordCount: 12 | 24
}): Promise<{
  readonly publicKey: string
  readonly implicitAddress: string
  readonly mlDsaPublicKey: string | null
}> {
  const wallet = useWalletStore.getState().getWallet(input.walletId)
  const source = sourceFromKey(wallet?.keySource)
  if (
    !wallet ||
    source !== 'mnemonic' ||
    !Number.isSafeInteger(input.accountIndex) ||
    input.accountIndex < 0 ||
    input.accountIndex >= 2 ** 31
  ) {
    throw new Error('NEAR import account is missing')
  }
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const chainId = NEAR_NETWORKS[network].chainId
  const client = new MultichainCommandClient(new BackgroundMultichainTransport())
  try {
    const binding = await credentialSession.getCredentialBinding(input.walletId)
    const ed25519 = await client.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family: 'near', chainId, accountIndex: input.accountIndex }
      },
      value => readNearDerivedPublicAccount(value, input.accountIndex)
    )
    let mlDsaPublicKey: string | null = null
    if (input.wordCount === 24) {
      const mlDsa = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: { family: 'near-ml-dsa-65', chainId, accountIndex: input.accountIndex }
        },
        value => {
          const derived = parseRawNearMlDsaAccessKey(value)
          if (derived.chainId !== chainId) throw new Error('NEAR ML-DSA chain is invalid')
          return derived
        }
      )
      mlDsaPublicKey = mlDsa.publicKey
    }
    return { publicKey: ed25519.publicKey, implicitAddress: ed25519.address, mlDsaPublicKey }
  } finally {
    await client.destroy()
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
