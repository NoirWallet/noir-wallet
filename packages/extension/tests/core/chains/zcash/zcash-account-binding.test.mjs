import { test } from 'node:test'
import { expect } from '@playwright/test'
import { ZcashWalletCore } from '../../../../src/infrastructure/zcash/wallet-core.ts'

test('restores the selected WASM account before estimating a spend', async () => {
  const previousLocation = globalThis.location
  globalThis.location = { href: 'chrome-extension://test/index.html' }
  try {
    const core = new ZcashWalletCore({
      walletId: 'synthetic-account-binding',
      network: 'mainnet',
      lightwalletdUrl: 'https://example.invalid'
    })
    const estimatedAccountIds = []
    const quotedAccountIds = []
    const submissions = []
    core.client = {
      getAccountIds: async () => [0, 1],
      getAccountHdIndex: async id => id,
      markAccountReady: () => {},
      getFeeQuote: async id => {
        quotedAccountIds.push(id)
        return { id: 'synthetic-quote', standardMarginalFeeZats: 5000, expiresAt: 1 }
      },
      estimateMaxTransfer: async input => {
        estimatedAccountIds.push(input.accountId)
        return { maxAmountZats: '1', feeZats: '1' }
      },
      estimateTransferFee: async input => {
        estimatedAccountIds.push(input.accountId)
        return { feeZats: '1', marginalFeeZats: '5000', feeQuote: {} }
      },
      sendTransaction: async input => {
        submissions.push(input)
        return { txId: 'synthetic-transaction' }
      }
    }

    const assertSelectedSpend = async () => {
      await core.getFeeQuote()
      await core.estimateMaxTransfer('synthetic-recipient', undefined, undefined, 'transparent')
      await core.estimateTransferFee(
        'synthetic-recipient',
        '0.0001',
        undefined,
        undefined,
        'transparent'
      )
      await core.sendTransaction(
        {
          to: 'synthetic-recipient',
          amount: '0.0001',
          fundingSource: 'transparent',
          marginalFeeZats: 5000
        },
        '10000',
        undefined,
        undefined,
        undefined,
        true
      )
    }

    core.accountId = 1
    core.accountIndex = 0
    core.setSessionCredential(0)
    expect(await core.hasAccountForDerivation(0)).toBe(false)
    expect(await core.restoreFromDB(0)).toBe(true)
    expect(await core.hasAccountForDerivation(0)).toBe(true)
    await assertSelectedSpend()

    core.setSessionCredential(1)
    expect(await core.hasAccountForDerivation(1)).toBe(false)
    expect(await core.restoreFromDB(1)).toBe(true)
    await assertSelectedSpend()
    expect(quotedAccountIds).toEqual([0, 1])
    expect(estimatedAccountIds).toEqual([0, 0, 1, 1])
    expect(submissions.map(({ accountIndex }) => accountIndex)).toEqual([0, 1])
    for (const { approvedFeeZats, checkTransparentSpendability } of submissions) {
      expect(approvedFeeZats).toBe('10000')
      expect(checkTransparentSpendability).toBe(true)
    }
  } finally {
    globalThis.location = previousLocation
  }
})

test('delegation uses the attested Worker credential for a password-unlocked account', async () => {
  const previousLocation = globalThis.location
  globalThis.location = { href: 'chrome-extension://test/index.html' }
  try {
    const core = new ZcashWalletCore({
      walletId: 'synthetic-voting-binding',
      network: 'mainnet',
      lightwalletdUrl: 'https://example.invalid'
    })
    const submitted = []
    const binding = {
      credentialGenerationId: 'credential-generation:synthetic',
      globalUnlockEpoch: 'global-unlock:synthetic'
    }
    core.client = {
      markAccountReady: () => {},
      requestVoting: async (method, input) => {
        submitted.push({ method, input })
        return { phase: 'delegation_pending' }
      }
    }

    core.accountId = 7
    const delegate = () =>
      core.voting('voting.submitDelegation', { roundId: 'synthetic-round', ...binding })
    expect(delegate).toThrow()
    core.setWatchOnly()
    expect(delegate).toThrow()

    core.setSeedPhrase('synthetic test credential')
    await expect(delegate()).resolves.toEqual({
      phase: 'delegation_pending'
    })
    expect(submitted).toEqual([
      {
        method: 'voting.submitDelegation',
        input: {
          walletId: 'synthetic-voting-binding',
          accountId: 7,
          roundId: 'synthetic-round',
          ...binding
        }
      }
    ])
  } finally {
    globalThis.location = previousLocation
  }
})
