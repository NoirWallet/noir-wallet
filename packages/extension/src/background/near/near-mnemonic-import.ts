import { NEAR_NETWORKS } from '@/config/networks'
import { createNearAccessKeyStore, type NearAccessKeyStore } from '@/core/chains/near/access-keys'
import {
  applyNearMnemonicImportPlan,
  clearNearImportAccountPage,
  planNearMnemonicImport,
  stageNearImportAccountPage,
  type NearMnemonicImportChoice,
  type NearMnemonicImportEffect,
  type NearMnemonicImportSavedKey
} from '@/core/chains/near/mnemonic-import'
import {
  NEAR_SHORT_ACCOUNT_INDEX,
  nearMnemonicWordCount,
  readNearDerivedPublicAccount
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
  const plan = planNearMnemonicImport({
    source: account?.source ?? 'mnemonic',
    mode: 'import',
    network,
    nearSelected: input.nearSelected,
    wordCount: input.mnemonic.split(' ').length,
    duplicate: input.duplicate,
    accountIndex: account?.accountIndex ?? -1,
    choice: input.choice ?? { kind: 'skip' }
  })
  if ((plan.keys.length > 0 || plan.pin !== null || plan.startImplicit) && !account) {
    throw new Error('Wallet setup produced no account')
  }
  await clearNearImportAccountPage()
  if (!account || (plan.keys.length === 0 && plan.pin === null && !plan.startImplicit)) {
    return applyNearMnemonicImportPlan(plan, unusedEffect(), null)
  }
  const routeName = await withNearImportTools(input.walletId, account.accountId, tools =>
    applyNearMnemonicImportPlan(
      plan,
      tools.effect,
      input.choice?.kind === 'discovered' ? input.choice.accountId : null
    )
  )
  if (input.choice?.kind === 'pending' && routeName === 'named') {
    const count = nearMnemonicWordCount(input.mnemonic)
    if (count === 12 || count === 24) await stageNearImportAccountPage(count)
  }
  return routeName
}

export interface NearImportTools {
  readonly network: 'mainnet' | 'testnet'
  readonly chainId: 'near:mainnet' | 'near:testnet'
  readonly keys: NearAccessKeyStore
  readonly effect: NearMnemonicImportEffect
}

export async function withNearImportTools<T>(
  walletId: string,
  accountId: string,
  run: (tools: NearImportTools) => Promise<T>
): Promise<T> {
  const account = readWalletAccount(walletId)
  if (
    !account ||
    account.accountId !== accountId ||
    account.accountIndex !== NEAR_SHORT_ACCOUNT_INDEX
  ) {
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
                  accountIndex: NEAR_SHORT_ACCOUNT_INDEX
                }
              },
              value => {
                const derived = readNearDerivedPublicAccount(value, NEAR_SHORT_ACCOUNT_INDEX)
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
                  accountIndex: NEAR_SHORT_ACCOUNT_INDEX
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
    return await run({ network, chainId, keys, effect })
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
