import { test } from 'node:test'
import { expect } from '@playwright/test'
import { hashTypedData } from 'viem'

import {
  formatSpendingCap,
  parseSpendingCapInput,
  replaceErc20ApproveAmount,
  unlimitedSpendingCapRaw
} from '../../../../src/infrastructure/chains/evm/erc20-approve-amount.ts'
import { evmApprovalIconChain } from '../../../../src/config/icons.ts'
import { presentEvmDappConfirmation } from '../../../../src/services/hardware/signing-review/evm-confirmation-template.ts'

const from = '0x1111111111111111111111111111111111111111'
const spender = '0x2222222222222222222222222222222222222222'
const token = '0x3333333333333333333333333333333333333333'
const recipient = '0x4444444444444444444444444444444444444444'
const uint256Max = ((1n << 256n) - 1n).toString()

const word = address => address.slice(2).toLowerCase().padStart(64, '0')
const amountWord = raw => BigInt(raw).toString(16).padStart(64, '0')
const approveCalldata = (amount = '1000', spenderAddress = spender) =>
  `0x095ea7b3${word(spenderAddress)}${amountWord(amount)}`
const transferCalldata = (amount = '1000', to = recipient) =>
  `0xa9059cbb${word(to)}${amountWord(amount)}`
const transferFromCalldata = (amount = '2500') =>
  `0x23b872dd${word(from)}${word(recipient)}${amountWord(amount)}`

const content = (value, encoding = 'hex') => ({
  encoding,
  value,
  byteLength: encoding === 'hex' ? Math.max(0, (value.length - 2) / 2) : value.length,
  sha256: '00'.repeat(32)
})

function transaction(fields) {
  return {
    schema: 'evm.transaction.v1',
    chainId: 'eip155:1',
    operation: 'transaction',
    review: { level: 'caution', issues: [] },
    fields: {
      transactionType: 'eip1559',
      from,
      to: token,
      nonce: '1',
      valueWei: '0',
      gasLimit: '60000',
      maximumFeeWei: '2',
      gasPriceWei: null,
      maxFeePerGasWei: '1',
      maxPriorityFeePerGasWei: '1',
      accessList: [],
      calldata: content('0x'),
      methodSelector: null,
      ...fields
    }
  }
}

const knownToken = {
  tokenMetadata: [{ contractAddress: token, symbol: 'USDC', decimals: 6 }]
}

const scalar = (solidityType, value) => ({ kind: 'scalar', solidityType, value })
const struct = (typeName, entries) => ({
  kind: 'struct',
  typeName,
  fields: entries.map(([name, value]) => ({ name, value }))
})

function permitSummary(digestHex) {
  return {
    schema: 'evm.typed-data.v1',
    chainId: 'eip155:1',
    operation: 'message',
    review: { level: 'standard', issues: [] },
    fields: {
      signer: from,
      primaryType: 'Permit',
      domain: struct('EIP712Domain', [
        ['name', scalar('string', 'Token')],
        ['version', scalar('string', '1')],
        ['chainId', scalar('uint256', '1')],
        ['verifyingContract', scalar('address', token)]
      ]),
      message: struct('Permit', [
        ['owner', scalar('address', from)],
        ['spender', scalar('address', spender)],
        ['value', scalar('uint256', '1000')],
        ['nonce', scalar('uint256', '1')],
        ['deadline', scalar('uint256', '999')]
      ]),
      digestHex
    }
  }
}

const permitJson = JSON.stringify({
  domain: { name: 'Token', version: '1', chainId: 1, verifyingContract: token },
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' }
    ],
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' }
    ]
  },
  primaryType: 'Permit',
  message: { owner: from, spender, value: '1000', nonce: '1', deadline: '999' }
})

test('classifies a known ERC-20 approve as a spending cap and copies the calldata', () => {
  const calldata = approveCalldata('1000')
  const confirmation = presentEvmDappConfirmation(
    transaction({
      calldata: content(calldata),
      methodSelector: '0x095ea7b3'
    }),
    knownToken
  )

  expect(confirmation).toMatchObject({
    kind: 'spending-cap-transaction',
    editable: true,
    token: { contractAddress: token, symbol: 'USDC', decimals: 6 },
    spender,
    amountRaw: '1000',
    unlimited: false,
    siteAmountRaw: '1000',
    calldata
  })

  const unknown = presentEvmDappConfirmation(
    transaction({
      calldata: content(calldata),
      methodSelector: '0x095ea7b3'
    })
  )
  expect(unknown.kind).toBe('transaction-request')
})

test('classifies native and exact ERC-20 transfers as sending', () => {
  const native = presentEvmDappConfirmation(
    transaction({
      to: recipient,
      valueWei: '1000000000000000000',
      calldata: content('0x'),
      methodSelector: null
    }),
    { nativeCurrency: { symbol: 'ETH', decimals: 18 } }
  )
  expect(native).toMatchObject({
    kind: 'sending',
    asset: { kind: 'native', symbol: 'ETH', decimals: 18 },
    from,
    to: recipient,
    amountRaw: '1000000000000000000',
    method: null,
    calldata: null
  })

  const transfer = transferCalldata('1500000')
  const known = presentEvmDappConfirmation(
    transaction({
      calldata: content(transfer),
      methodSelector: '0xa9059cbb'
    }),
    knownToken
  )
  expect(known).toMatchObject({
    kind: 'sending',
    asset: {
      kind: 'erc20',
      contractAddress: token,
      symbol: 'USDC',
      decimals: 6,
      chainRead: false
    },
    from,
    to: recipient,
    amountRaw: '1500000',
    method: 'transfer',
    calldata: transfer
  })

  const transferFrom = transferFromCalldata('2500')
  const unknown = presentEvmDappConfirmation(
    transaction({
      calldata: content(transferFrom),
      methodSelector: '0x23b872dd'
    })
  )
  expect(unknown).toMatchObject({
    kind: 'sending',
    asset: {
      kind: 'erc20',
      contractAddress: token,
      symbol: null,
      decimals: null,
      chainRead: false
    },
    from,
    to: recipient,
    amountRaw: '2500',
    method: 'transferFrom',
    calldata: transferFrom
  })
})

test('classifies arbitrary calldata as a transaction request and copies the raw selector', () => {
  const calldata = `0x39509351${word(spender)}${amountWord('5')}`
  const confirmation = presentEvmDappConfirmation(
    transaction({
      calldata: content(calldata),
      methodSelector: '0x39509351'
    }),
    knownToken
  )

  expect(confirmation).toMatchObject({
    kind: 'transaction-request',
    contractAddress: token,
    selector: '0x39509351',
    calldata
  })
  expect(confirmation.selector).toBe(calldata.slice(0, 10))
  expect(confirmation.selector).not.toBe('increaseAllowance')
})

test('copies Permit JSON only when that JSON hashes to the reviewed digest', () => {
  const digest = hashTypedData(JSON.parse(permitJson))
  const matched = presentEvmDappConfirmation(permitSummary(digest), knownToken, permitJson)
  expect(matched.kind).toBe('spending-cap-signature')
  expect(matched.copyText).toBe(permitJson)
  expect(matched.authorization.tokens.length).toBeGreaterThan(0)

  const mismatched = presentEvmDappConfirmation(
    permitSummary(`0x${'ab'.repeat(32)}`),
    knownToken,
    permitJson
  )
  expect(mismatched.kind).toBe('spending-cap-signature')
  expect(mismatched.copyText).toBeNull()
})

test('copies a personal message as the reviewed text', () => {
  const confirmation = presentEvmDappConfirmation({
    schema: 'evm.personal-message.v1',
    chainId: 'eip155:1',
    operation: 'message',
    review: { level: 'standard', issues: [] },
    fields: {
      signer: from,
      message: content('Sign in to Noir', 'utf8')
    }
  })

  expect(confirmation).toMatchObject({
    kind: 'signature-request',
    interactingAddress: null,
    copyText: 'Sign in to Noir'
  })
  expect(confirmation.copyText.startsWith('{')).toBe(false)
})

test('replaces only the approve amount word', () => {
  const original = approveCalldata('1000')
  const next = replaceErc20ApproveAmount(original, '42')
  expect(next.slice(0, 10)).toBe('0x095ea7b3')
  expect(next.slice(10, 74)).toBe(word(spender))
  expect(next.slice(74)).toBe(amountWord('42'))
  expect(next).not.toBe(original)

  expect(() => replaceErc20ApproveAmount(transferCalldata(), '1')).toThrow()
  expect(() =>
    replaceErc20ApproveAmount(
      `0x095ea7b3${'f'.repeat(24)}${spender.slice(2)}${amountWord('1')}`,
      '1'
    )
  ).toThrow()
  expect(() => replaceErc20ApproveAmount(original, '')).toThrow()
  expect(() => replaceErc20ApproveAmount(original, '-1')).toThrow()
  expect(() => replaceErc20ApproveAmount(original, (1n << 256n).toString())).toThrow()
})

test('parses a spending cap and keeps unlimited on the uint256 maximum', () => {
  expect(() => parseSpendingCapInput('', 6)).toThrow()
  expect(() => parseSpendingCapInput('-1', 6)).toThrow()
  expect(() => parseSpendingCapInput('1.1234567', 6)).toThrow()
  expect(parseSpendingCapInput('0', 6)).toBe('0')
  expect(parseSpendingCapInput('1.5', 6)).toBe('1500000')
  expect(unlimitedSpendingCapRaw()).toBe(uint256Max)
  expect(formatSpendingCap(uint256Max, 6)).toBe('Unlimited')
})

test('formats a chain-read Permit amount and keeps the contract address', () => {
  const ausdt = '0xa9251ca90E909CB71783723713B21E4233fbf1B1'
  const amount = '510000000000000000'
  const confirmation = presentEvmDappConfirmation(
    {
      schema: 'evm.typed-data.v1',
      chainId: 'eip155:56',
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: {
        signer: from,
        primaryType: 'Permit',
        domain: struct('EIP712Domain', [
          ['name', scalar('string', 'Token')],
          ['version', scalar('string', '1')],
          ['chainId', scalar('uint256', '56')],
          ['verifyingContract', scalar('address', ausdt)]
        ]),
        message: struct('Permit', [
          ['owner', scalar('address', from)],
          ['spender', scalar('address', spender)],
          ['value', scalar('uint256', amount)],
          ['nonce', scalar('uint256', '1')],
          ['deadline', scalar('uint256', '999')]
        ]),
        digestHex: `0x${'11'.repeat(32)}`
      }
    },
    {
      displayTokenMetadata: [{ contractAddress: ausdt, symbol: 'AUSDT', decimals: 18 }]
    }
  )

  expect(confirmation.kind).toBe('spending-cap-signature')
  expect(confirmation.authorization.tokens[0]).toMatchObject({
    contractAddress: ausdt,
    symbol: 'AUSDT',
    amount: '0.51',
    chainRead: true
  })
})

test('keeps a chain-read approve read-only and an unknown approve as a transaction request', () => {
  const calldata = approveCalldata('1000')
  const fields = {
    calldata: content(calldata),
    methodSelector: '0x095ea7b3'
  }
  const chainRead = presentEvmDappConfirmation(transaction(fields), {
    displayTokenMetadata: [{ contractAddress: token, symbol: 'AUSDT', decimals: 18 }]
  })
  expect(chainRead).toMatchObject({
    kind: 'spending-cap-transaction',
    editable: false,
    token: { contractAddress: token, symbol: 'AUSDT', decimals: 18 }
  })

  const unknown = presentEvmDappConfirmation(transaction(fields))
  expect(unknown.kind).toBe('transaction-request')
})

test('formats an unknown transfer with chain-read symbol and decimals', () => {
  const amount = '510000000000000000'
  const calldata = transferCalldata(amount)
  const confirmation = presentEvmDappConfirmation(
    transaction({
      calldata: content(calldata),
      methodSelector: '0xa9059cbb'
    }),
    {
      displayTokenMetadata: [{ contractAddress: token, symbol: 'AUSDT', decimals: 18 }]
    }
  )

  expect(confirmation).toMatchObject({
    kind: 'sending',
    asset: {
      kind: 'erc20',
      contractAddress: token,
      symbol: 'AUSDT',
      decimals: 18,
      chainRead: true
    },
    amountRaw: amount
  })
})

test('uses the signature chain icon when the approval icon is generic', () => {
  expect(evmApprovalIconChain('eip155:56', 'evm')).toBe('bsc')
  expect(evmApprovalIconChain('eip155:56')).toBe('bsc')
  expect(evmApprovalIconChain('eip155:56', 'bsc')).toBe('bsc')
})

test('leaves non-EVM summaries outside the EVM confirmation', () => {
  for (const schema of [
    'zcash.message.v1',
    'bitcoin.psbt.v1',
    'solana.transaction.v1',
    'near.transaction.v1'
  ]) {
    expect(presentEvmDappConfirmation({ schema })).toBeNull()
  }
})
