import { parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { credentialSession } from '../../wallet/credential-session'
import type { FourMemeBscRpc } from '@/services/dapp/four-meme/bsc'
import { evmTransactionNetworkAdapter } from '@/infrastructure/chains/evm/evm-transaction-network-adapter'
import { readFourMemeNativeBalance } from '@/services/dapp/four-meme/bsc'
import { readFourMemeMcaFundingReceipt, writeFourMemeMcaFundingReceipt } from './store'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'
import type { Network } from '@/types'

const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
const BSC_CHAIN_ID = parseChainId('eip155:56').id

async function readTransactionDeposit(
  rpc: FourMemeBscRpc,
  hash: string
): Promise<string | undefined> {
  const transaction = await rpc.requestDAppRead('eth_getTransactionByHash', [hash])
  if (!transaction || typeof transaction !== 'object') return undefined
  const to = (transaction as { to?: unknown }).to
  return typeof to === 'string' && /^0x[0-9a-fA-F]{40}$/.test(to) ? to : undefined
}

async function waitForReceipt(
  rpc: FourMemeBscRpc,
  hash: string
): Promise<'success' | 'failed' | 'pending'> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const receipt = await rpc.requestDAppRead('eth_getTransactionReceipt', [hash])
    if (receipt && typeof receipt === 'object') {
      const status = (receipt as { status?: unknown }).status
      if (status === '0x1' || status === '1' || status === 1) return 'success'
      return 'failed'
    }
    await new Promise(resolve => setTimeout(resolve, 2_000))
  }
  return 'pending'
}

async function confirmReceipt(rpc: FourMemeBscRpc, hash: string): Promise<void> {
  const status = await waitForReceipt(rpc, hash)
  if (status === 'success') return
  if (status === 'failed') throw new Error('The BNB Chain transaction failed.')
  throw new Error('The BNB Chain transaction was not confirmed.')
}

async function signMainAccountTransfer(input: {
  rpc: FourMemeBscRpc
  keyDomainId: string
  addressIndex: number
  from: string
  to: string
  value: string
}): Promise<string> {
  const nonce = await input.rpc.getTransactionCount(input.from, 'pending')
  const gasPrice = await input.rpc.getGasPrice()
  const gas = await input.rpc.estimateGas({
    from: input.from,
    to: input.to,
    data: '0x',
    valueRaw: input.value
  })
  const keyDomainId = parseKeyDomainId(input.keyDomainId)
  const prepared = await evmSigner.prepare(keyDomainId, {
    kind: 'evm-transaction',
    chainId: BSC_CHAIN_ID,
    addressIndex: input.addressIndex,
    transaction: {
      type: 'legacy',
      chainId: '56',
      nonce: String(BigInt(nonce)),
      gasPrice: String(BigInt(gasPrice)),
      gasLimit: String(BigInt(gas)),
      to: input.to,
      value: input.value,
      input: '0x'
    }
  })
  let confirmAttempted = false
  try {
    const summary = prepared.summary
    if (
      summary.schema !== 'evm.transaction.v1' ||
      summary.chainId !== BSC_CHAIN_ID ||
      summary.fields.from.toLowerCase() !== input.from.toLowerCase() ||
      summary.fields.to === null ||
      summary.fields.to.toLowerCase() !== input.to.toLowerCase() ||
      summary.fields.valueWei !== input.value ||
      summary.review.level === 'blocked' ||
      prepared.expiresAt <= Date.now()
    ) {
      throw new Error('MCA setup signing is unavailable.')
    }
    confirmAttempted = true
    const signed = await evmSigner.confirm(keyDomainId, prepared.commandId)
    if (
      signed.kind !== 'signed-payload' ||
      signed.payload.encoding !== 'hex' ||
      typeof signed.payload.value !== 'string'
    ) {
      throw new Error('MCA setup signing failed')
    }
    return signed.payload.value.toLowerCase()
  } finally {
    if (!confirmAttempted) {
      await evmSigner.cancel(keyDomainId, prepared.commandId).catch(() => {})
    }
  }
}

/** Pay the MCA setup fee with native BNB from the connected main account. */
export async function executeFourMemeMcaFunding(input: {
  readonly rpc: FourMemeBscRpc
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly addressIndex: number
  readonly payerAddress: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly nativeTransfer: { readonly to: string; readonly value: string; readonly from: string }
}): Promise<{ transactionHash: string }> {
  if (input.nativeTransfer.from.toLowerCase() !== input.payerAddress.toLowerCase()) {
    throw new Error('MCA funding sender does not match the connected main account.')
  }
  const existing = await readFourMemeMcaFundingReceipt(
    input.network,
    input.keyDomainId,
    input.accountId,
    input.direction,
    input.referenceId
  )
  if (existing) {
    const existingDeposit =
      existing.depositAddress ?? (await readTransactionDeposit(input.rpc, existing.transactionHash))
    // Reuse a receipt only for the same 1Click deposit. A new deposit means the previous payment already finished without creating the MCA.
    if (
      existingDeposit &&
      existingDeposit.toLowerCase() === input.nativeTransfer.to.toLowerCase()
    ) {
      const receipt = await input.rpc.requestDAppRead('eth_getTransactionReceipt', [
        existing.transactionHash
      ])
      if (receipt && typeof receipt === 'object') {
        const status = (receipt as { status?: unknown }).status
        if (status === '0x1' || status === '1' || status === 1) {
          return { transactionHash: existing.transactionHash }
        }
        if (status === '0x0' || status === '0' || status === 0) {
          throw new Error('The BNB Chain transaction failed.')
        }
      }
      await confirmReceipt(input.rpc, existing.transactionHash)
      return { transactionHash: existing.transactionHash }
    }
  }

  const gasPrice = await input.rpc.getGasPrice()
  const gas = await input.rpc.estimateGas({
    from: input.payerAddress,
    to: input.nativeTransfer.to,
    data: '0x',
    valueRaw: input.nativeTransfer.value
  })
  const balance = await readFourMemeNativeBalance(input.rpc, input.payerAddress)
  const required = BigInt(input.nativeTransfer.value) + BigInt(gas) * BigInt(gasPrice)
  if (balance < required) {
    throw new Error('Main account BNB balance is too low for MCA setup.')
  }
  const signedTransaction = await signMainAccountTransfer({
    rpc: input.rpc,
    keyDomainId: input.keyDomainId,
    addressIndex: input.addressIndex,
    from: input.payerAddress,
    to: input.nativeTransfer.to,
    value: input.nativeTransfer.value
  })
  const transactionHash = await evmTransactionNetworkAdapter.submitSignedTransaction(
    input.rpc,
    signedTransaction
  )
  await writeFourMemeMcaFundingReceipt(
    input.network,
    input.keyDomainId,
    input.accountId,
    input.direction,
    input.referenceId,
    transactionHash,
    input.nativeTransfer.to
  )
  await confirmReceipt(input.rpc, transactionHash)
  return { transactionHash }
}
