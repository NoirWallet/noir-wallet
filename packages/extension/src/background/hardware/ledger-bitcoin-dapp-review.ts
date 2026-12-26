import { address, networks, Psbt, Transaction } from 'bitcoinjs-lib'
import { Buffer } from 'buffer'
import type { ChainId } from '@/core/chains/domain'
import { parseSigningSummary, type SigningSummary } from '@/core/keyring/domain'
import { BitcoinProviderError } from '@/core/dapp/bitcoin-provider'
import type {
  LedgerBitcoinSigningRequest,
  LedgerBitcoinSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import { readBitcoinDeviceIdentity } from '@/infrastructure/keyring/multichain/bitcoin-signing-client'
import {
  sha256,
  type DeviceSigningBinding
} from '@/infrastructure/keyring/multichain/signing-adapter-common'
import {
  verifyLedgerBitcoinBip322Signature,
  verifyLedgerBitcoinPsbtResponse
} from '@/lib/ledger/bitcoin-model'
import type {
  BitcoinAccountSigner,
  BitcoinSigningAccount,
  BitcoinSigningOptions
} from '../chains/bitcoin/bitcoin-signing'
import { requestLedgerSignature } from './ledger-signing-coordinator'

export async function ledgerBitcoinMessageSummary(
  chainId: ChainId,
  signer: string,
  message: string
): Promise<SigningSummary> {
  const bytes = new TextEncoder().encode(message)
  return parseSigningSummary(
    {
      schema: 'bitcoin.bip322-message.v1',
      chainId,
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: {
        address: signer,
        message: {
          encoding: 'utf8',
          value: message,
          byteLength: bytes.length,
          sha256: await sha256(bytes)
        }
      }
    },
    { family: 'bitcoin', chainId, operation: 'message' }
  )
}

export async function ledgerBitcoinPsbtSummary(input: {
  readonly chainId: ChainId
  readonly network: 'mainnet' | 'testnet'
  readonly signer: string
  readonly psbt: Psbt
  readonly ownsInput: (index: number, script: Buffer) => Promise<boolean>
}): Promise<SigningSummary> {
  const network = input.network === 'mainnet' ? networks.bitcoin : networks.testnet
  const inputs = await Promise.all(
    input.psbt.txInputs.map(async (txInput, index) => {
      const psbtInput = input.psbt.data.inputs[index]
      let utxo = psbtInput.witnessUtxo
      if (psbtInput.nonWitnessUtxo) {
        const previous = Transaction.fromBuffer(psbtInput.nonWitnessUtxo)
        if (previous.getId() !== Buffer.from(txInput.hash).reverse().toString('hex'))
          throw new Error('Bitcoin PSBT previous transaction mismatch')
        const output = previous.outs[txInput.index]
        if (!output) throw new Error('Bitcoin PSBT previous output is missing')
        if (utxo && (utxo.value !== output.value || !utxo.script.equals(output.script)))
          throw new Error('Bitcoin PSBT UTXO mismatch')
        utxo = output
      }
      if (!utxo || utxo.script.length !== 22 || utxo.script[0] !== 0 || utxo.script[1] !== 20) {
        throw new Error('Ledger dApp PSBT requires Native SegWit inputs')
      }
      if (psbtInput.sighashType !== undefined && psbtInput.sighashType !== 1) {
        throw new Error('Ledger dApp PSBT requires SIGHASH_ALL')
      }
      return Object.freeze({
        index,
        transactionId: Buffer.from(txInput.hash).reverse().toString('hex'),
        outputIndex: txInput.index,
        amountSats: utxo.value.toString(),
        sequence: txInput.sequence,
        scriptType: 'p2wpkh' as const,
        sighashType: 'SIGHASH_ALL',
        ownership: (await input.ownsInput(index, utxo.script))
          ? ('signing-account' as const)
          : ('external' as const)
      })
    })
  )
  const signingInputIndexes = inputs
    .filter(item => item.ownership === 'signing-account')
    .map(item => item.index)
  if (signingInputIndexes.length === 0)
    throw new Error('Bitcoin PSBT has no input owned by the Ledger account')
  const outputs = input.psbt.txOutputs.map((output, index) => {
    let destination: string
    try {
      destination = address.fromOutputScript(output.script, network)
    } catch {
      throw new Error('Ledger dApp PSBT has an unsupported output script')
    }
    return Object.freeze({
      index,
      address: destination,
      scriptPubKeyHex: `0x${output.script.toString('hex')}`,
      amountSats: output.value.toString(),
      classification: 'recipient' as const
    })
  })
  const totalInput = inputs.reduce((sum, item) => sum + BigInt(item.amountSats), 0n)
  const totalOutput = outputs.reduce((sum, item) => sum + BigInt(item.amountSats), 0n)
  if (totalOutput > totalInput) throw new Error('Bitcoin PSBT outputs exceed inputs')
  const external = inputs.some(item => item.ownership === 'external')
  return parseSigningSummary(
    {
      schema: 'bitcoin.psbt.v1',
      chainId: input.chainId,
      operation: 'transaction',
      review: external
        ? { level: 'caution', issues: [{ code: 'external-input' }] }
        : { level: 'standard', issues: [] },
      fields: {
        psbtVersion: 0,
        signer: input.signer,
        inputs,
        outputs,
        signingInputIndexes,
        totalInputSats: totalInput.toString(),
        totalOutputSats: totalOutput.toString(),
        feeSats: (totalInput - totalOutput).toString()
      }
    },
    { family: 'bitcoin', chainId: input.chainId, operation: 'transaction' }
  )
}

export function ledgerBitcoinSigner(
  active: BitcoinSigningAccount,
  { derivation, network }: Pick<BitcoinSigningOptions, 'derivation' | 'network'>,
  requestSignature: (
    request: LedgerBitcoinSigningRequest,
    approval: DeviceSigningBinding
  ) => Promise<LedgerBitcoinSigningResponse> = requestLedgerSignature
): BitcoinAccountSigner {
  if (active.addressType !== 'p2wpkh')
    throw new BitcoinProviderError(
      4200,
      'Ledger Bitcoin signing requires the Native SegWit account.'
    )
  const { context, address: signer, publicKey } = active
  const { scope } = context.chainAccount
  const { chainId, keyDomainId } = scope
  const identity = () => readBitcoinDeviceIdentity(context, derivation, network.networkMode, active)
  let started = false
  return {
    async prepare(request) {
      const binding = await identity()
      const { masterFingerprintHex, accountPath } = binding
      const bitcoinNetwork = binding.network === 'mainnet' ? networks.bitcoin : networks.testnet
      let original: Psbt | undefined
      let summary: SigningSummary
      let payload: LedgerBitcoinSigningRequest
      let digestHex: string
      if ('message' in request) {
        summary = await ledgerBitcoinMessageSummary(chainId, signer, request.displayMessage)
        payload = { kind: 'bip322-simple', message: request.displayMessage, ...binding }
        digestHex = await sha256(request.message)
      } else {
        const psbt = Psbt.fromHex(request.psbtHex, { network: bitcoinNetwork })
        original = psbt
        payload = { kind: 'psbt', psbtBase64: psbt.toBase64(), ...binding }
        digestHex = await sha256(psbt.toBuffer())
        summary = await ledgerBitcoinPsbtSummary({
          chainId,
          network: binding.network,
          signer,
          psbt,
          async ownsInput(index, script) {
            const entries = psbt.data.inputs[index].bip32Derivation ?? []
            const matched = entries.filter(
              entry =>
                entry.masterFingerprint.toString('hex') === masterFingerprintHex &&
                entry.path.startsWith(`${accountPath}/`)
            )
            if (!matched.length) return false
            if (matched.length !== 1) throw new Error('Ambiguous Ledger Bitcoin PSBT derivation')
            const match = /^\/([01])\/(0|[1-9][0-9]*)$/.exec(
              matched[0].path.slice(accountPath.length)
            )
            if (!match || Number(match[2]) > 0x7fffffff)
              throw new Error('Unsupported Ledger Bitcoin PSBT child path')
            const derived = await derivation.deriveAddress(keyDomainId, {
              chainId,
              addressType: 'p2wpkh',
              accountIndex: context.accountIndex,
              change: match[1] === '1',
              addressIndex: Number(match[2])
            })
            if (
              derived.derivationPath !== matched[0].path ||
              !matched[0].pubkey.equals(Buffer.from(derived.publicKey.slice(2), 'hex')) ||
              !script.equals(Buffer.from(derived.scriptPubKey?.slice(2) ?? '', 'hex'))
            )
              throw new Error('Ledger Bitcoin PSBT input does not match its derivation')
            return true
          }
        })
      }
      const review = {
        summary,
        payloadFingerprint: { algorithm: 'sha256' as const, digestHex },
        expiresAt: Date.now() + 10 * 60_000
      }
      return {
        review,
        async confirm({ origin, decision, validate }) {
          const check = async () => {
            await validate()
            if (JSON.stringify(await identity()) !== JSON.stringify(binding))
              throw new BitcoinProviderError(
                4100,
                'The authorized Bitcoin account changed before signing.'
              )
          }
          const response = await requestSignature(payload, {
            ...review,
            scope,
            origin,
            ...decision.signingHost,
            validate: check
          })
          await check()
          if (response.kind === 'bip322-simple' && payload.kind === 'bip322-simple') {
            const { signature } = response
            if (
              !verifyLedgerBitcoinBip322Signature({
                message: payload.message,
                signature,
                address: signer,
                publicKey,
                masterFingerprintHex,
                accountPath,
                network: binding.network
              })
            )
              throw new Error('Ledger BIP322 signature does not match the approved message')
            return {
              kind: 'signature',
              signature: { encoding: 'utf8', value: signature },
              publicKey,
              address: signer
            }
          }
          if (response.kind !== 'psbt' || !original || summary.schema !== 'bitcoin.psbt.v1')
            throw new Error('Ledger Bitcoin signer returned the wrong response')
          const verified = verifyLedgerBitcoinPsbtResponse({
            original,
            signed: Psbt.fromBase64(response.signedPsbtBase64, { network: bitcoinNetwork }),
            ownedIndexes: summary.fields.signingInputIndexes,
            masterFingerprintHex,
            accountPath
          })
          return {
            kind: 'signed-payload',
            payload: { encoding: 'base64', value: verified.toBase64() }
          }
        }
      }
    },
    async signTransfer(pending, review, { origin, decision, validate }) {
      const payload = pending.ledgerRequest
      if (
        pending.vendor !== 'ledger' ||
        payload?.kind !== 'psbt' ||
        payload.expectedAddress !== signer ||
        pending.scope.keyDomainId !== keyDomainId ||
        pending.scope.accountId !== scope.accountId ||
        pending.chainId !== chainId
      )
        throw new Error('Ledger Bitcoin signing request is unavailable')
      started = true
      const response = await requestSignature(payload, {
        ...review,
        scope,
        origin,
        ...decision.signingHost,
        validate
      })
      if (response.kind !== 'psbt')
        throw new Error('Ledger Bitcoin signer returned the wrong response')
      return response.signedPsbtBase64
    },
    async reportFailure(decision, error) {
      if (!started) await decision.reportSigningFailure?.(error)
    }
  }
}
