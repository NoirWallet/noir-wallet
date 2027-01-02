import { parseHardwareCredentialMetadata } from '../../../src/core/keyring/domain/hardware-credential.ts'
import { registerHardwareProfile } from '../../../src/core/keyring/domain/hardware-capabilities.ts'
import { registerEvmTransactionCodec } from '../../../src/infrastructure/keyring/evm-device-adapter.ts'
import { parseHardwareIncognitoBindings } from '../../../src/core/wallet/hardware-incognito-binding.ts'
import { SecureStorage } from '../../../src/infrastructure/keyring/secure-storage.ts'
import { authenticateHardwareCredentialEnvelope } from '../../../src/infrastructure/keyring/credential-envelope-authentication.ts'
import { encodeV1EncryptedCredentialEnvelope } from '../../../src/infrastructure/keyring/migration/v1-credential-envelope.ts'
import { HardwareEvmSigningContextResolver } from '../../../src/infrastructure/keyring/hardware-evm-signing-context.ts'
import { CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION } from '../../../src/core/keyring/domain/index.ts'
import { HDKey } from '@scure/bip32'
import { payments } from 'bitcoinjs-lib'

export const testDevice = parseHardwareCredentialMetadata({
  vendor: 'TestDevice',
  firmwareProfile: 'offline',
  capabilities: ['zcash', 'bitcoin', 'evm', 'solana', 'near']
})

export const transferDevice = parseHardwareCredentialMetadata({
  vendor: 'TransferDevice',
  firmwareProfile: 'offline',
  capabilities: ['evm']
})

for (const device of [testDevice, transferDevice])
  registerHardwareProfile(
    device.vendor,
    device === transferDevice
      ? { evm: { transaction: true } }
      : {
          evm: {
            transaction: true,
            typedData: 'released',
            contract: 'released',
            message: true,
            privateAccount: true,
            transfer: 'qr'
          },
          near: { transaction: true, message: true, accessKey: true, privateAccount: true },
          solana: { transaction: true },
          bitcoin: { transaction: true, transfer: 'qr' },
          zcash: {
            transaction: true,
            transparent: false,
            legacyProfile: 'offline',
            pcztFormat: 'keystone'
          }
        },
    {
      preservesPrincipal: device === testDevice,
      parse(record) {
        const { schemaVersion, accountExport, incognitoBindings, ...metadata } = record
        if (
          schemaVersion !== 2 ||
          accountExport?.protocol !== 'test-v1' ||
          JSON.stringify(parseHardwareCredentialMetadata(metadata)) !== JSON.stringify(device) ||
          typeof accountExport.publicKey !== 'string' ||
          !accountExport.publicKey ||
          typeof accountExport.path !== 'string' ||
          !accountExport.path ||
          typeof accountExport.accountId !== 'string' ||
          !accountExport.accountId ||
          typeof accountExport.address !== 'string' ||
          !accountExport.address ||
          Object.keys(accountExport).length !== 5
        )
          throw new Error('Invalid test credential')
        return Object.freeze({
          ...device,
          schemaVersion,
          accountExport: Object.freeze(accountExport),
          ...(incognitoBindings !== undefined && {
            incognitoBindings: parseHardwareIncognitoBindings(incognitoBindings, [
              { derivationPath: accountExport.path, address: accountExport.address }
            ])
          })
        })
      },
      evmPublicKey({ accountExport }, path, address) {
        if (accountExport.path !== path || accountExport.address !== address)
          throw new Error('Test device account mismatch')
        return accountExport.publicKey
      },
      deriveBitcoinAddress({ accountExport }, account, input, network) {
        if (
          account.scope.accountId !== accountExport.accountId ||
          account.identity.value !== accountExport.address ||
          network !== 'mainnet' ||
          input.addressType !== 'p2wpkh' ||
          input.accountIndex !== 0
        )
          throw new Error('Test device account mismatch')
        const path = `${Number(input.change)}/${input.addressIndex}`
        const root = HDKey.fromExtendedKey(accountExport.publicKey)
        const key = root.derive(`m/${path}`)
        const result = payments.p2wpkh({ pubkey: Buffer.from(key.publicKey) })
        return {
          ...input,
          address: result.address,
          addressScheme: 'bitcoin-p2wpkh',
          derivationScheme: 'bip84',
          derivationPath: `${accountExport.path}/${path}`,
          publicKey: `0x${Buffer.from(key.publicKey).toString('hex')}`,
          masterFingerprint: '0x12345678',
          scriptPubKey: `0x${Buffer.from(result.output).toString('hex')}`
        }
      }
    }
  )

export async function testEvmCredential(context, main, incognito) {
  return new HardwareEvmSigningContextResolver(
    await testCredentialRepositories(context, main, incognito)
  )
}

export async function testCredentialRepositories(context, main, incognito) {
  const { chainAccount, generationId, keyDomainSource } = context
  const { keyDomainId, accountId } = chainAccount.scope
  const path = chainAccount.derivation.path
  const address = main.address.toLowerCase()
  const device = keyDomainSource.vendor === transferDevice.vendor ? transferDevice : testDevice
  const credential = {
    ...device,
    schemaVersion: 2,
    accountExport: { protocol: 'test-v1', accountId, path, address, publicKey: main.publicKey },
    incognitoBindings:
      !incognito || device === transferDevice
        ? undefined
        : [
            {
              scheme: 'hardware-incognito-v2',
              publicPath: path,
              publicAddress: address,
              derivationPath: "m/44'/60'/1000000'/0/0",
              address: incognito.address.toLowerCase(),
              publicKey: incognito.publicKey
            }
          ]
  }
  const password = 'offline-device-test'
  const transactionId = 'credential:device:test'
  const credentialRef = 'credential:multichain:test'
  const credentialGenerationId = 'generation:device:test'
  const encrypted = await SecureStorage.encrypt(JSON.stringify(credential), password)
  const envelope = await authenticateHardwareCredentialEnvelope(
    {
      schemaVersion: 1,
      transactionId,
      createdAt: chainAccount.createdAt,
      aad: {
        schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
        engine: 'multichain',
        keyDomainId,
        credentialGenerationId,
        credentialRef,
        formatVersion: 1
      },
      encryptedPayload: encodeV1EncryptedCredentialEnvelope(encrypted)
    },
    password
  )
  const pointer = { generationId, sourceFingerprint: 'test-device-snapshot' }
  const snapshot = {
    manifest: { ...pointer, status: 'verified', activeAccount: { keyDomainId, accountId } },
    chainAccounts: [chainAccount],
    keyDomains: [
      { id: keyDomainId, source: keyDomainSource, credentialRef: 'credential-set:device:test' }
    ]
  }
  return {
    network: 'mainnet',
    credentials: {
      hasUnlockSession: async () => true,
      getUnlockEpoch: async () => 'session',
      getProvisioningPassword: async () => password
    },
    storageRepository: { getActivePointer: async () => pointer, getSnapshot: async () => snapshot },
    credentialRepository: {
      validateForActivation: async () => ({
        status: 'active',
        record: {
          transactionId,
          manifest: {
            credentialGenerationId,
            source: 'hardware',
            hardware: device,
            engines: { multichain: { credentialRef } }
          }
        }
      }),
      getEnvelope: async () => envelope
    }
  }
}

registerEvmTransactionCodec(testDevice.vendor, signer => ({
  encodeTransaction: unsigned => Buffer.from(unsigned.slice(2), 'hex').toString('base64'),
  transactionView: () => ({ vendor: signer.vendor }),
  decodeTransaction: response => response
}))
