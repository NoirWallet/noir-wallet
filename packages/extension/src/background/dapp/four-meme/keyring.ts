import { parseKeyDomainId } from '@/core/keyring/domain'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import type { RawEncryptedVault } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { credentialSession } from '../../wallet/credential-session'

async function readVault(keyDomainId: string): Promise<{
  vault: RawEncryptedVault
  password: string
}> {
  const password = await credentialSession.getProvisioningPassword()
  const inventory = await credentialLifecycle.getActiveSoftwareCredentialInventory(password)
  const credential = inventory.find(item => item.keyDomainId === keyDomainId)
  if (!credential) throw new Error('Shield requires an unlocked software EVM account.')
  return { vault: credential.multichainVault, password }
}

async function executeFourMemeCommand<T>(
  keyDomainId: string,
  operation: 'account.derive-four-meme' | 'signing.sign-four-meme',
  payload: Record<string, unknown>,
  parse: (value: unknown) => T
): Promise<T> {
  const binding = await credentialSession.getCredentialBinding(keyDomainId)
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  try {
    return await client.execute(
      {
        operation,
        binding,
        payload
      },
      parse
    )
  } finally {
    await client.destroy()
  }
}

export async function deriveFourMemeReceivingAddress(input: {
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
}): Promise<string> {
  parseKeyDomainId(input.keyDomainId)
  const credential = await readVault(input.keyDomainId)
  return executeFourMemeCommand(
    input.keyDomainId,
    'account.derive-four-meme',
    {
      vault: credential.vault,
      password: credential.password,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex
    },
    value => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Four.meme address derivation failed')
      }
      const address = (value as { address?: unknown }).address
      if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
        throw new Error('Four.meme address derivation failed')
      }
      return address
    }
  )
}

export async function signFourMemeReceivingPayload(input: {
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly kind: 'transaction' | 'message' | 'typed-data'
  readonly transaction?: Record<string, unknown>
  readonly message?: string
  readonly typedDataJson?: string
}): Promise<{ address: string; signature?: string; signedTransaction?: string }> {
  const credential = await readVault(input.keyDomainId)
  const payload: Record<string, unknown> = {
    vault: credential.vault,
    password: credential.password,
    accountIndex: input.accountIndex,
    addressIndex: input.addressIndex,
    kind: input.kind
  }
  if (input.kind === 'transaction') payload.transaction = input.transaction
  if (input.kind === 'message') payload.message = input.message
  if (input.kind === 'typed-data') payload.typedDataJson = input.typedDataJson
  return executeFourMemeCommand(input.keyDomainId, 'signing.sign-four-meme', payload, value => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('Four.meme signing failed')
    }
    const record = value as {
      address?: unknown
      signature?: unknown
      signedTransaction?: unknown
    }
    if (typeof record.address !== 'string') throw new Error('Four.meme signing failed')
    return {
      address: record.address,
      ...(typeof record.signature === 'string' ? { signature: record.signature } : {}),
      ...(typeof record.signedTransaction === 'string'
        ? { signedTransaction: record.signedTransaction }
        : {})
    }
  })
}
