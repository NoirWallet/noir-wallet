import { ZEC_DECIMALS } from '@/config/wallet'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import type { LedgerSigningPayload } from '@/core/worker/types'
import { getRetryableWalletRpcUserMessage } from '@/core/zcash/wallet-rpc-errors'
import { safeBig } from '@/lib/big'
import type { HardwareSignKind } from '@/lib/hardware-tab'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { WalletItem } from '@/types'
import type { readLedgerProvisioningCredential } from '../hardware/ledger-signing-bridge'
import type { withTxSyncPause } from '../wallet/sync-scheduler'
import type { ZcashTransactionAccountRuntime } from './zcash-transaction-execution'

/**
 * Build an unsigned PCZT for hardware signing in the background, using
 * the same sync-pause/account-restore coordination as software sends. The caller
 * persists the full PCZT in its trusted session binding and returns signer-only
 * data, so building during sync waits instead of failing with an uninitialized account.
 */
export async function handleHardwarePcztBuild(
  params: {
    walletId: string
    accountId: string
    kind: HardwareSignKind
    to?: string
    amount?: string
    maxTransfer?: boolean
    memo?: string
    fundingSource?: 'shielded' | 'transparent'
    marginalFeeZats?: number
    feeQuoteId?: string
  },
  runtime: ZcashTransactionAccountRuntime & {
    getWallet(walletId: string): Pick<WalletItem, 'keySource' | 'accounts'> | undefined
    withTxSyncPause: typeof withTxSyncPause
    readLedgerProvisioningCredential: typeof readLedgerProvisioningCredential
  },
  siteBound = false
): Promise<
  | {
      success: true
      full: string
      redacted: string
      feeZats: string
      amount?: string
      vendor: 'keystone' | 'ledger'
      ledgerPayload?: LedgerSigningPayload
      ledgerDisplayAddress?: string
      ledgerDeviceModel?: string
      ledgerSigningTransport?: 'usb' | 'bluetooth'
    }
  | { success: false; error: string }
> {
  const {
    walletId,
    accountId,
    kind,
    to,
    amount,
    maxTransfer,
    memo,
    fundingSource,
    marginalFeeZats,
    feeQuoteId
  } = params
  try {
    if (!siteBound) await runtime.assertActiveAccount(walletId, accountId)
    const wallet = runtime.getWallet(walletId)
    const account = wallet?.accounts.find(item => item.id === accountId)
    if (!wallet || !account || !isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error('Select an active hardware account')
    }
    const vendor = wallet.keySource
    const ledgerCredential =
      vendor === 'ledger' ? await runtime.readLedgerProvisioningCredential(walletId) : undefined
    if (vendor === 'keystone' && fundingSource === 'transparent') {
      throw new Error('Transparent funding is not supported by Keystone hardware wallets')
    }
    const built = await runtime.withTxSyncPause(walletId, async () => {
      const walletCore = await runtime.prepareAccount(walletId, accountId, siteBound)
      if (kind === 'shield' || fundingSource === 'transparent') {
        await prepareTransparentSpend(
          walletCore,
          kind === 'send' && !maxTransfer ? amount : undefined
        )
      }
      let effectiveAmount = amount
      if (maxTransfer) {
        if (kind !== 'send' || !to) throw new Error('Maximum transfer requires a recipient')
        const estimate = await walletCore.estimateMaxTransfer(
          to,
          memo,
          marginalFeeZats,
          fundingSource,
          undefined,
          feeQuoteId
        )
        effectiveAmount = formatBaseUnitDecimalAmount(estimate.maxAmountZats, ZEC_DECIMALS)
        if (!safeBig(effectiveAmount).gt(0)) {
          throw new Error('No spendable balance is available for this transaction')
        }
      }
      const pair =
        kind === 'shield'
          ? await walletCore.pcztShieldCreate(marginalFeeZats, feeQuoteId)
          : await walletCore.pcztCreate({
              to: to!,
              amount: effectiveAmount!,
              memo,
              fundingSource,
              marginalFeeZats,
              feeQuoteId,
              signer: vendor
            })
      const ledgerPayload =
        vendor === 'ledger'
          ? await walletCore.pcztLedgerPayload(pair.redacted, account.derivationIndex)
          : undefined
      // The signing review and transaction record require the quoted proposal fee.
      const feeEstimate = await (kind === 'shield'
        ? walletCore.estimateShieldFee(marginalFeeZats, feeQuoteId)
        : walletCore.estimateTransferFee(
            to!,
            effectiveAmount!,
            memo,
            marginalFeeZats,
            fundingSource,
            undefined,
            feeQuoteId
          ))
      if (!/^[1-9]\d*$/.test(feeEstimate.feeZats)) {
        throw new Error('Network fee estimate is unavailable. Review the transaction again.')
      }
      return { ...pair, feeZats: feeEstimate.feeZats, ledgerPayload, amount: effectiveAmount }
    })
    return {
      success: true,
      full: built.full,
      redacted: built.redacted,
      feeZats: built.feeZats,
      amount: built.amount,
      vendor,
      ...(ledgerCredential === undefined
        ? {}
        : {
            ledgerDeviceModel: ledgerCredential.deviceModel,
            ...(ledgerCredential.ledgerSigningTransport === undefined
              ? {}
              : { ledgerSigningTransport: ledgerCredential.ledgerSigningTransport })
          }),
      ...(built.ledgerDisplayAddress === undefined
        ? {}
        : { ledgerDisplayAddress: built.ledgerDisplayAddress }),
      ...(built.ledgerPayload === undefined ? {} : { ledgerPayload: built.ledgerPayload })
    }
  } catch (error: any) {
    const rawMessage = error?.message || 'Failed to build transaction'
    // Preserve SAPLING_UNSUPPORTED so the popup can show its dedicated guidance;
    // map other transient protocol errors to a friendly message.
    const userMessage = rawMessage.includes('SAPLING_UNSUPPORTED')
      ? rawMessage
      : getRetryableWalletRpcUserMessage(rawMessage)
    return { success: false, error: userMessage }
  }
}
