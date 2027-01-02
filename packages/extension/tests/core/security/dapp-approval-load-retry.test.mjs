import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canRetryPendingApprovalLoad,
  loadPendingApproval,
  recheckTieredApprovalFee,
  requirePendingApproval,
  updateApprovalReview
} from '../../../src/services/dapp/dapp-approval-request.ts'
import {
  approvePendingRequest,
  submitReviewedApproval
} from '../../../src/services/dapp/approval-submit.ts'

const requestId = 'approval-1'

function mockApprovalRuntime(context, sendMessage) {
  const originalChrome = globalThis.chrome
  globalThis.chrome = { runtime: { sendMessage } }
  context.after(() => {
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  })
}

test('approval read retry accepts transient failures without reviving expired authorization', () => {
  for (const error of [
    'Request timed out.',
    'Network error',
    'Unable to load this approval request.'
  ]) {
    assert.equal(canRetryPendingApprovalLoad(error), true, error)
  }
  for (const error of [
    'Request not found or expired',
    'Invalid or unsupported approval request.',
    'Unauthorized approval request',
    'Wallet account or site connection changed. Reconnect and try again.',
    'Account is no longer available',
    'Wallet is locked'
  ]) {
    assert.equal(canRetryPendingApprovalLoad(error), false, error)
  }
})

test('distinguishes a disconnected transport from an expired or mismatched approval', async context => {
  const sendMessage = context.mock.fn(async () => {
    throw new Error('Message port closed')
  })
  mockApprovalRuntime(context, sendMessage)
  assert.deepEqual(await loadPendingApproval(requestId), { status: 'transport-error' })
  assert.deepEqual(sendMessage.mock.calls[0].arguments, [
    { type: 'GET_PENDING_REQUEST', requestId }
  ])
  sendMessage.mock.mockImplementationOnce(async () => ({ error: 'Request not found or expired' }))
  assert.deepEqual(await loadPendingApproval(requestId), {
    status: 'error',
    error: 'Request not found or expired',
    retryable: false
  })
  sendMessage.mock.mockImplementationOnce(async () => ({
    request: {
      id: 'different-approval',
      origin: 'https://dapp.example',
      action: 'connect',
      data: {}
    }
  }))
  await assert.rejects(requirePendingApproval(requestId), /unsupported approval request/)
})

test('preserves review errors and treats a renewed Shield fee as another review', async context => {
  const fee = { networkFee: '0.0001', networkFeeExpiresAt: '1800000000000' }
  mockApprovalRuntime(context, async message => {
    assert.equal(message.requestId, requestId)
    if (message.type === 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE') {
      return { error: 'Approval already rejected' }
    }
    assert.deepEqual(message, {
      type: 'DAPP_APPROVAL_RESULT',
      requestId,
      success: true,
      feeZats: 5_000
    })
    return { success: false, review: fee }
  })
  await assert.rejects(
    updateApprovalReview(
      requestId,
      { kind: 'evm-transfer-privacy', enabled: true },
      { failed: 'Review failed', invalid: 'Invalid review' }
    ),
    /Approval already rejected/
  )
  assert.deepEqual(
    await submitReviewedApproval(
      requestId,
      { ...fee, networkFee: '0.00005' },
      {
        hasShieldDepositFee: true,
        privacyTransferEligible: false,
        selectsAccounts: false,
        selectedIds: [],
        isMultichainConnect: false,
        selectedScopes: {}
      }
    ),
    {
      status: 'shield-fee-review',
      fee: { networkFee: fee.networkFee, expiresAt: 1_800_000_000_000, feeZats: 10_000 }
    }
  )
  await assert.rejects(
    approvePendingRequest(requestId, { feeZats: 5_000 }),
    /The approval could not be completed/
  )
})

test('a tiered approval can only submit the reviewed quote and amount', async context => {
  const feeQuote = {
    id: 'reviewed-quote',
    standardMarginalFeeZats: 5_000,
    expiresAt: 1_800_000_000_000
  }
  const review = { feeQuote, feeZats: 18_000, feeTier: 'standard' }
  const confirmed = { fee: '18000', feeQuote, marginalFeeZats: '6000' }
  const sendMessage = context.mock.fn(async () => confirmed)
  mockApprovalRuntime(context, sendMessage)

  assert.deepEqual(await recheckTieredApprovalFee(requestId, review), {
    marginalFeeZats: 6_000,
    feeQuoteId: feeQuote.id,
    feeTier: 'standard',
    feeZats: 18_000
  })
  for (const changed of [
    { fee: '24000' },
    { feeQuote: { ...feeQuote, id: 'new-quote' } },
    { marginalFeeZats: '8000' }
  ]) {
    sendMessage.mock.mockImplementationOnce(async () => ({ ...confirmed, ...changed }))
    assert.equal(await recheckTieredApprovalFee(requestId, review), null)
  }
})
