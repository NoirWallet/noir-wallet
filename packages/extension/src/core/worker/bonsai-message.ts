import { SIGNING_ACCOUNT_INDEX } from '../../config/wallet.ts'
import manifest from '../../lib/wasm-pkg/wasm-integrity.json' with { type: 'json' }
import {
  mnemonic_to_bonsai_address,
  sign_message_with_bonsai
} from '../../lib/wasm-pkg/zcash_wallet_wasm.js'
import { isZcashAccountIndex } from '../wallet/account-index.ts'
import type { RPCSchema } from './types'

type AddressRequest = RPCSchema['credential.getBonsaiSigningAddress']['request']
type SigningSession = Pick<AddressRequest, 'globalUnlockEpoch' | 'credentialGenerationId'>
type PublicSession = SigningSession & {
  network: AddressRequest['network']
  accounts: ReadonlyMap<number, { bonsai?: string }>
}
type SigningCredential = SigningSession & { keyDomainId: string; mnemonic: string }

export function getBonsaiSigningAddress(input: AddressRequest, session: PublicSession | undefined) {
  if (!manifest.capabilities.includes('zcash.message.bonsai.sign')) {
    throw new Error('Bonsai message signing is unavailable')
  }
  const { network, accountIndex, globalUnlockEpoch, credentialGenerationId } = input
  const address = session?.accounts.get(accountIndex)?.bonsai
  if (
    !session ||
    !address ||
    !isZcashAccountIndex(accountIndex) ||
    accountIndex === SIGNING_ACCOUNT_INDEX ||
    (network !== 'mainnet' && network !== 'testnet') ||
    session.network !== network ||
    session.globalUnlockEpoch !== globalUnlockEpoch ||
    session.credentialGenerationId !== credentialGenerationId
  ) {
    throw new Error('Bonsai signing address is unavailable for this account and session')
  }
  return address
}

export function signBonsaiMessage(
  input: RPCSchema['credential.signBonsaiMessage']['request'],
  session: PublicSession | undefined,
  credential: SigningCredential | undefined
): RPCSchema['credential.signBonsaiMessage']['response'] {
  const address = getBonsaiSigningAddress(input, session)
  if (
    !credential ||
    credential.keyDomainId !== input.walletId ||
    credential.globalUnlockEpoch !== input.globalUnlockEpoch ||
    credential.credentialGenerationId !== input.credentialGenerationId
  ) {
    throw new Error('Bonsai signing requires the active unlocked wallet credential')
  }
  const { accountIndex, expectedAddress, message } = input
  if (typeof message !== 'string' || /[\uD800-\uDFFF]/u.test(message)) {
    throw new Error('Invalid Bonsai message')
  }
  const net = input.network === 'mainnet' ? 'main' : 'test'
  if (
    address !== expectedAddress ||
    mnemonic_to_bonsai_address(net, credential.mnemonic, '', accountIndex) !== expectedAddress
  ) {
    throw new Error('Bonsai signing address does not match the approved address')
  }
  const signed = sign_message_with_bonsai(net, credential.mnemonic, '', accountIndex, message, 0)
  if (signed.address !== expectedAddress) throw new Error('Unexpected Bonsai signing address')
  return signed
}
