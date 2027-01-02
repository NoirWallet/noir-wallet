import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { NEAR_NETWORKS } from '@/config/networks'
import {
  parseCredentialGenerationId,
  parseGlobalUnlockEpoch,
  parseSessionKeyDomainId,
  type KeyringCommandBinding
} from '@/core/keyring/ports'
import {
  NEAR_SHORT_ACCOUNT_INDEX,
  readNearDerivedPublicAccount
} from '@/core/chains/near/mnemonic-create'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import {
  parseRawEncryptedVault,
  parseRawNearMlDsaAccessKey,
  parseRawNearPeaAccount
} from '@/core/keyring/protocol/raw-wallet-engine'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'

import type { NearChainOpenKeys } from './near-chain-open'

const CHAIN_ID = NEAR_NETWORKS.mainnet.chainId

export async function deriveNearChainOpenKeys(input: {
  readonly mnemonic: string
  readonly kind: NearChainOpenKeys['kind']
  readonly accountId: string
}): Promise<NearChainOpenKeys> {
  if (DEFAULT_NETWORK !== 'mainnet') throw new Error('NEAR chain open is unavailable')
  const mnemonic = normalizeMnemonic(input.mnemonic)
  const wordCount = mnemonic.split(' ').length
  const nonce = crypto.randomUUID()
  const password = crypto.randomUUID()
  const binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }> = {
    kind: 'credential',
    keyDomainId: parseSessionKeyDomainId(`wallet:mnemonic-preview:${nonce}`),
    credentialGenerationId: parseCredentialGenerationId(
      `credential-generation:mnemonic-preview:${nonce}`
    ),
    globalUnlockEpoch: parseGlobalUnlockEpoch(`global-unlock:${nonce}`)
  }
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  let operationError: unknown
  try {
    const vault = await client.execute(
      { operation: 'credential.import', binding, payload: { mnemonic, password } },
      parseRawEncryptedVault
    )
    await client.execute(
      { operation: 'credential.unlock', binding, payload: { vault, password } },
      value => value
    )
    const ed25519 = await client.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family: 'near', chainId: CHAIN_ID, accountIndex: NEAR_SHORT_ACCOUNT_INDEX }
      },
      value => readNearDerivedPublicAccount(value, NEAR_SHORT_ACCOUNT_INDEX)
    )
    const includeMlDsa = input.kind === 'named' && wordCount === 24
    let mlDsaPublicKey: string | null = null
    if (includeMlDsa) {
      const mlDsa = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: {
            family: 'near-ml-dsa-65',
            chainId: CHAIN_ID,
            accountIndex: NEAR_SHORT_ACCOUNT_INDEX
          }
        },
        parseRawNearMlDsaAccessKey
      )
      if (mlDsa.chainId !== CHAIN_ID) throw new Error('NEAR ML-DSA chain is invalid')
      mlDsaPublicKey = mlDsa.publicKey
    }
    const pea = await client.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family: 'near-pea', accountIndex: NEAR_SHORT_ACCOUNT_INDEX }
      },
      value => parseRawNearPeaAccount(value, NEAR_SHORT_ACCOUNT_INDEX)
    )
    const publicKeys =
      mlDsaPublicKey === null ? [ed25519.publicKey] : [ed25519.publicKey, mlDsaPublicKey]
    return {
      kind: input.kind,
      accountId: input.kind === 'implicit' ? ed25519.address : input.accountId,
      publicKeys,
      implicitAddress: ed25519.address,
      privateExecutionAddress: pea.address
    }
  } catch (error) {
    operationError = error
    throw error
  } finally {
    let cleanupError: unknown
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await client.execute({ operation: 'credential.lock', binding, payload: {} }, value => value)
        cleanupError = undefined
        break
      } catch (error) {
        cleanupError = error
      }
    }
    await client.destroy()
    if (cleanupError !== undefined && operationError === undefined) throw cleanupError
  }
}

function normalizeMnemonic(value: string): string {
  const mnemonic = value.trim().split(/\s+/).join(' ')
  const wordCount = mnemonic.split(' ').length
  if ((wordCount !== 12 && wordCount !== 24) || !validateMnemonic(mnemonic, wordlist)) {
    throw new Error('Invalid seed phrase')
  }
  return mnemonic
}
