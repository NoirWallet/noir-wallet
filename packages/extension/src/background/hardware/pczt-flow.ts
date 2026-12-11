import { buildAccountKey } from '@/core/wallet/account-scope'
import { isTransactionSubmissionUnknown } from '@/core/zcash/transfer-result'
import { TimeoutError } from '@/lib/async-utils'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import {
  clearHardwareSignRequest,
  clearPreparedHardwareSignRequest,
  consumePreparedHardwareSignRequest,
  hardwareSignRequestDeadline,
  readHardwareSignRequest,
  writePreparedHardwareSignRequest,
  type HardwareSignRequest
} from '@/lib/hardware-tab'
import { parseLedgerPcztSignatures } from '@/lib/ledger/signature'
import { logger } from '@/lib/logger'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { useWalletStore } from '@/store/wallet-store'
import type { Transaction } from '@/types'
import type { ConfidentialFundingCoordinator } from '@/services/shield/dispatch'
import { readRheaZcashTransferDeadline } from '@/services/swap/dispatch'
import { transactionRecorder } from '@/background/activity/transaction-recorder'
import { handleHardwarePcztBuild } from '@/background/network/zcash/zcash-pczt-build'
import type { ZcashTransactionAccountRuntime } from '@/background/network/zcash/zcash-transaction-execution'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { credentialSession } from '@/background/wallet/session/credential-session'
import type { WalletSessionLifecycle } from '@/background/wallet/session/session-lifecycle'
import { withTxSyncPause } from '@/background/network/zcash/sync-scheduler'
import { readLedgerProvisioningCredential } from '@/background/hardware/ledger-signing-bridge'

export interface HardwarePcztPendingReview {
  readonly network: Transaction['network']
  readonly kind: HardwareSignRequest['kind']
  readonly to: string | undefined
  readonly amount: string
  readonly feeZats: string
  readonly fundingSource: Transaction['fromType']
  readonly memo: string
  readonly quoteBinding: HardwareSignRequest['quoteBinding']
  readonly reviewedAt: number
}

export interface HardwarePcztDependencies {
  assertHardwareDAppBinding(request: HardwareSignRequest): Promise<void>
  ensurePendingHardwareTransactionRecord(
    accountKey: string,
    transactionId: string,
    review: HardwarePcztPendingReview
  ): Promise<void>
  readonly multichainRuntime: {
    readonly confidentialFundingCoordinator: Pick<
      ConfidentialFundingCoordinator,
      'authorizeNativeZecHardwareSpend' | 'claimNativeZecNearIntentsSpend'
    > | null
  }
  recordUncertainBroadcast(
    accountKey: string,
    transactionId: string,
    txHash: string,
    txHashes?: string[]
  ): Promise<void>
  readonly walletSessionLifecycle: Pick<WalletSessionLifecycle, 'isLockCleanupPending'>
  readonly zcashTransactionAccountRuntime: ZcashTransactionAccountRuntime
}

type BuildRequest = { requestId: string } & Omit<
  Parameters<typeof handleHardwarePcztBuild>[0],
  'kind'
> & { kind: string }

type Submission = { requestId: string; transactionId: string } & (
  | { vendor: 'keystone'; signedPcztBase64: string }
  | { vendor: 'ledger'; signatures: unknown }
)

const BUILD_FIELDS = [
  'kind',
  'walletId',
  'accountId',
  'to',
  'amount',
  'maxTransfer',
  'memo',
  'fundingSource',
  'marginalFeeZats',
  'feeQuoteId'
] as const

const REVIEW_CHANGED = 'Hardware signing request expired or changed. Review this action again.'

export function createHardwarePcztFlow({
  assertHardwareDAppBinding,
  ensurePendingHardwareTransactionRecord,
  multichainRuntime,
  recordUncertainBroadcast,
  walletSessionLifecycle,
  zcashTransactionAccountRuntime
}: HardwarePcztDependencies) {
  const getWallet = (walletId: string) => useWalletStore.getState().getWallet(walletId)

  async function assertReview(
    requestId: string,
    request: HardwareSignRequest,
    unlockEpoch: string,
    assertSigningTab: () => Promise<void>
  ) {
    if (request.dappRequestId) await assertHardwareDAppBinding(request)
    else
      await zcashTransactionAccountRuntime.assertActiveAccount(request.walletId, request.accountId)
    if ((await credentialSession.getUnlockEpoch()) !== unlockEpoch) {
      throw new Error('Wallet unlock session changed. Review this action again.')
    }
    await assertSigningTab()
    if (JSON.stringify(await readHardwareSignRequest(requestId)) !== JSON.stringify(request)) {
      throw new Error(REVIEW_CHANGED)
    }
    if (walletSessionLifecycle.isLockCleanupPending) throw new Error('Wallet is locked')
  }

  async function build(message: BuildRequest, assertSigningTab: () => Promise<void>) {
    const { requestId } = message
    const request = await readHardwareSignRequest(requestId)
    if (!request || BUILD_FIELDS.some(field => request[field] !== message[field])) {
      throw new Error(REVIEW_CHANGED)
    }
    const unlockEpoch = await credentialSession.getUnlockEpoch()
    if (!unlockEpoch) throw new Error('Wallet is locked')
    const validateReview = () => assertReview(requestId, request, unlockEpoch, assertSigningTab)
    if (
      request.quoteBinding?.provider === 'near-intents' &&
      request.quoteBinding.recipientType === 'CONFIDENTIAL_INTENTS'
    ) {
      const coordinator = multichainRuntime.confidentialFundingCoordinator
      if (!coordinator || request.kind !== 'swap' || request.dappRequestId) {
        throw new Error('Native ZEC Confidential swap is unavailable')
      }
      await validateReview()
      await coordinator.authorizeNativeZecHardwareSpend(
        {
          ...request,
          binding: request.quoteBinding,
          expiresAt: hardwareSignRequestDeadline(request)
        },
        validateReview
      )
    }

    return accountContextTransition.runActiveOperation(async () => {
      await validateReview()
      await clearPreparedHardwareSignRequest(requestId)
      const built = await handleHardwarePcztBuild(
        request,
        {
          ...zcashTransactionAccountRuntime,
          getWallet,
          withTxSyncPause,
          readLedgerProvisioningCredential
        },
        Boolean(request.dappRequestId)
      )
      if (!built.success) return built
      await validateReview()
      const { full, ledgerPayload, ...signerReview } = built
      await writePreparedHardwareSignRequest(requestId, {
        request,
        fullPcztBase64: full,
        vendor: built.vendor,
        ...(built.vendor === 'ledger' ? { redactedPcztBase64: built.redacted } : {}),
        review: { amount: built.amount ?? request.amount, feeZats: built.feeZats, unlockEpoch }
      })
      try {
        await validateReview()
      } catch (error) {
        await clearPreparedHardwareSignRequest(requestId).catch(() => {})
        throw error
      }
      return built.vendor === 'ledger' ? { ...signerReview, ledgerPayload } : signerReview
    })
  }

  async function submit(message: Submission, assertSigningTab: () => Promise<void>) {
    const { requestId, transactionId, vendor } = message
    let consumed = false
    try {
      const txHash = await accountContextTransition.runActiveOperation(async () => {
        await assertSigningTab()
        const prepared = await consumePreparedHardwareSignRequest(requestId, {
          retainRequest: true
        })
        if (!prepared) throw new Error(REVIEW_CHANGED)
        consumed = true
        try {
          const { request, review, redactedPcztBase64 } = prepared
          if (!review) throw new Error(REVIEW_CHANGED)
          if (prepared.vendor !== vendor) {
            throw new Error('Hardware signature does not match the reviewed signing device')
          }
          const { walletId, accountId, quoteBinding } = request
          const validateReview = () =>
            assertReview(requestId, request, review.unlockEpoch, assertSigningTab)
          await validateReview()
          const wallet = getWallet(walletId)
          const account = wallet?.accounts.find(item => item.id === accountId)
          if (wallet?.keySource !== vendor || !account) {
            throw new Error('Hardware account is no longer active')
          }
          const network = useWalletStore.getState().currentNetwork
          const accountKey = buildAccountKey(network, walletId, accountId)
          const validatePending = () =>
            ensurePendingHardwareTransactionRecord(accountKey, transactionId, {
              network,
              kind: request.kind,
              to:
                request.kind === 'shield'
                  ? account.addresses.shielded
                  : request.displayTo || request.to,
              amount: review.amount,
              feeZats: review.feeZats,
              fundingSource:
                request.kind === 'shield' ? 'transparent' : (request.fundingSource ?? 'shielded'),
              memo:
                request.kind === 'shield' ? 'Shielding transparent funds' : (request.memo ?? ''),
              quoteBinding,
              reviewedAt: request.createdAt
            })
          return await withTxSyncPause(walletId, async () => {
            await validatePending()
            const walletCore = await zcashTransactionAccountRuntime.prepareAccount(
              walletId,
              accountId,
              Boolean(request.dappRequestId)
            )
            let signedPcztBase64: string
            if (message.vendor === 'ledger') {
              if (!redactedPcztBase64) throw new Error(REVIEW_CHANGED)
              signedPcztBase64 = await walletCore.pcztApplyLedgerSignatures(
                redactedPcztBase64,
                account.derivationIndex,
                parseLedgerPcztSignatures(message.signatures)
              )
            } else {
              signedPcztBase64 = message.signedPcztBase64
            }

            await validateReview()
            const deadline =
              quoteBinding?.provider === 'near-intents'
                ? await multichainRuntime.confidentialFundingCoordinator?.claimNativeZecNearIntentsSpend(
                    {
                      walletId,
                      accountId,
                      transactionId,
                      binding: quoteBinding,
                      to: request.to ?? '',
                      amount: request.amount,
                      fundingSource: request.fundingSource ?? ''
                    }
                  )
                : await readRheaZcashTransferDeadline(
                    quoteBinding,
                    request.to,
                    request.amount,
                    request.fundingSource
                  )
            if (quoteBinding?.provider === 'near-intents') {
              if (!deadline) throw new Error('Native ZEC Intents quote is unavailable')
              await transactionRecorder.updateTransaction(accountKey, transactionId, {
                depositAddress: quoteBinding.depositAddress
              })
            }
            await validatePending()
            await validateReview()
            try {
              const hash = await walletCore.pcztProveSend(
                prepared.fullPcztBase64,
                signedPcztBase64,
                deadline
              )
              await transactionRecorder
                .updateTransaction(accountKey, transactionId, { txHash: hash })
                .catch(() => logger.error('Hardware broadcast could not be recorded'))
              return hash
            } catch (error) {
              if (isTransactionSubmissionUnknown(error)) {
                await recordUncertainBroadcast(
                  accountKey,
                  transactionId,
                  error.txId,
                  error.txIds
                ).catch(() => logger.error('Uncertain hardware broadcast could not be recorded'))
              }
              throw error
            }
          })
        } finally {
          await clearHardwareSignRequest(requestId).catch(() => {})
        }
      })
      return { success: true, txHash }
    } catch (error) {
      logger.error('Hardware signing submission failed')
      const completionPending =
        error instanceof TimeoutError || isTransactionSubmissionUnknown(error)
      return {
        success: false,
        error: completionPending
          ? TRANSACTION_PENDING_MESSAGE
          : error instanceof Error
            ? error.message
            : formatHardwareSigningError(error),
        completionPending,
        retryable: !consumed
      }
    }
  }

  return { build, submit }
}
