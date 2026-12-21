import type {
  EvmPersonalMessageSummary,
  EvmTransactionSummary,
  EvmTypedDataSummary,
  SigningSummary
} from '@/core/keyring/domain'
import { english, type Translator } from '@/i18n/translator'
import { decodeErc20CalldataRequest } from '@/infrastructure/chains/evm/evm-contract-call-classification'
import { unlimitedSpendingCapRaw } from '@/infrastructure/chains/evm/erc20-approve-amount'
import { decodeEvmPermitReview } from '@/infrastructure/chains/evm/evm-permit-review'
import { isDisplayedErc20Symbol } from '@/core/chains/evm/displayed-erc20-metadata'
import { evmTypedDataJsonForDigest } from '@/infrastructure/chains/evm/evm-typed-data-copy'
import {
  evmPersonalMessageReview,
  evmTypedDataReview,
  type EvmReviewPresentationOptions
} from './protocol-review'
import type { SigningSummaryReviewPresentation, TokenAuthorizationReview } from './review-model'

export type EvmDappConfirmation =
  | {
      readonly kind: 'spending-cap-transaction'
      readonly editable: boolean
      readonly token: {
        readonly contractAddress: string
        readonly symbol: string
        readonly decimals: number
      }
      readonly spender: string
      readonly amountRaw: string
      readonly unlimited: boolean
      readonly siteAmountRaw: string
      readonly calldata: string
    }
  | {
      readonly kind: 'sending'
      readonly asset:
        | { readonly kind: 'native'; readonly symbol: string; readonly decimals: number }
        | {
            readonly kind: 'erc20'
            readonly contractAddress: string
            readonly symbol: string | null
            readonly decimals: number | null
            readonly chainRead: boolean
          }
      readonly from: string
      readonly to: string
      readonly amountRaw: string
      readonly method: 'transfer' | 'transferFrom' | null
      readonly calldata: string | null
    }
  | {
      readonly kind: 'transaction-request'
      readonly contractAddress: string | null
      readonly selector: string | null
      readonly calldata: string
    }
  | {
      readonly kind: 'spending-cap-signature'
      readonly authorization: TokenAuthorizationReview
      readonly messageRows: readonly { readonly label: string; readonly value: string }[]
      readonly copyText: string | null
    }
  | {
      readonly kind: 'signature-request'
      readonly interactingAddress: string | null
      readonly interactingSymbol: string | null
      readonly messageRows: readonly { readonly label: string; readonly value: string }[]
      readonly copyText: string | null
    }

export function evmDappConfirmationTitle(confirmation: EvmDappConfirmation): string {
  switch (confirmation.kind) {
    case 'spending-cap-transaction':
    case 'spending-cap-signature':
      return 'Spending cap request'
    case 'sending':
      return 'Sending'
    case 'transaction-request':
      return 'Transaction request'
    case 'signature-request':
      return 'Signature request'
    default:
      return assertNever(confirmation)
  }
}

function assertNever(value: never): never {
  return value
}

function validDecimals(decimals: number): boolean {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 255
}

function listedToken(
  tokens:
    | readonly {
        readonly contractAddress: string
        readonly symbol: string
        readonly decimals: number
      }[]
    | undefined,
  contractAddress: string,
  chainRead: boolean
): { readonly symbol: string; readonly decimals: number } | null {
  const token = tokens?.find(
    item => item.contractAddress.toLowerCase() === contractAddress.toLowerCase()
  )
  if (!token || !validDecimals(token.decimals)) return null
  if (chainRead ? !isDisplayedErc20Symbol(token.symbol) : token.symbol.length === 0) return null
  return { symbol: token.symbol, decimals: token.decimals }
}

function knownToken(
  presentation: EvmReviewPresentationOptions,
  contractAddress: string
): { readonly symbol: string; readonly decimals: number } | null {
  return listedToken(presentation.tokenMetadata, contractAddress, false)
}

function chainReadToken(
  presentation: EvmReviewPresentationOptions,
  contractAddress: string
): { readonly symbol: string; readonly decimals: number } | null {
  return listedToken(presentation.displayTokenMetadata, contractAddress, true)
}

function nativeAsset(presentation: EvmReviewPresentationOptions): {
  readonly kind: 'native'
  readonly symbol: string
  readonly decimals: number
} {
  const currency = presentation.nativeCurrency
  if (currency && validDecimals(currency.decimals) && currency.symbol.length > 0) {
    return { kind: 'native', symbol: currency.symbol, decimals: currency.decimals }
  }
  return { kind: 'native', symbol: 'Native', decimals: 18 }
}

function positiveWei(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/.test(value) && value !== '0'
}

function messageRows(
  presentation: SigningSummaryReviewPresentation
): readonly { readonly label: string; readonly value: string }[] {
  return presentation.sections.flatMap(section =>
    section.rows
      .filter(
        row => row.role === 'content' || row.label === 'Message' || row.label.startsWith('Message.')
      )
      .map(row => ({ label: row.label, value: row.value }))
  )
}

function presentTransaction(
  summary: EvmTransactionSummary,
  presentation: EvmReviewPresentationOptions
): EvmDappConfirmation {
  const calldataValue = summary.fields.calldata.value
  const decoded =
    summary.fields.to !== null && summary.fields.calldata.encoding === 'hex'
      ? decodeErc20CalldataRequest(calldataValue)
      : null
  if (summary.fields.to !== null && decoded?.kind === 'approve') {
    const trusted = knownToken(presentation, summary.fields.to)
    const token = trusted ?? chainReadToken(presentation, summary.fields.to)
    if (token) {
      return {
        kind: 'spending-cap-transaction',
        editable: trusted !== null,
        token: {
          contractAddress: summary.fields.to,
          symbol: token.symbol,
          decimals: token.decimals
        },
        spender: decoded.spender,
        amountRaw: decoded.amountRaw,
        unlimited: decoded.amountRaw === unlimitedSpendingCapRaw(),
        siteAmountRaw: decoded.amountRaw,
        calldata: calldataValue
      }
    }
  }
  if (
    summary.fields.to !== null &&
    calldataValue === '0x' &&
    positiveWei(summary.fields.valueWei)
  ) {
    return {
      kind: 'sending',
      asset: nativeAsset(presentation),
      from: summary.fields.from,
      to: summary.fields.to,
      amountRaw: summary.fields.valueWei,
      method: null,
      calldata: null
    }
  }
  if (
    summary.fields.to !== null &&
    (decoded?.kind === 'transfer' || decoded?.kind === 'transferFrom')
  ) {
    const trusted = knownToken(presentation, summary.fields.to)
    const token = trusted ?? chainReadToken(presentation, summary.fields.to)
    return {
      kind: 'sending',
      asset: token
        ? {
            kind: 'erc20',
            contractAddress: summary.fields.to,
            symbol: token.symbol,
            decimals: token.decimals,
            chainRead: trusted === null
          }
        : {
            kind: 'erc20',
            contractAddress: summary.fields.to,
            symbol: null,
            decimals: null,
            chainRead: false
          },
      from: summary.fields.from,
      to: decoded.recipient,
      amountRaw: decoded.amountRaw,
      method: decoded.kind,
      calldata: calldataValue === '0x' ? null : calldataValue
    }
  }
  return {
    kind: 'transaction-request',
    contractAddress: summary.fields.to,
    selector: summary.fields.methodSelector,
    calldata: calldataValue
  }
}

function verifyingContract(summary: EvmTypedDataSummary): string | null {
  const domain = summary.fields.domain
  if (domain.kind !== 'struct') return null
  const field = domain.fields.find(item => item.name === 'verifyingContract')
  if (
    !field ||
    field.value.kind !== 'scalar' ||
    field.value.solidityType !== 'address' ||
    !/^0x[0-9a-fA-F]{40}$/.test(field.value.value)
  ) {
    return null
  }
  return field.value.value
}

function presentTypedData(
  summary: EvmTypedDataSummary,
  presentation: EvmReviewPresentationOptions,
  copy: string | null | undefined,
  t: Translator
): EvmDappConfirmation {
  const reviewed = evmTypedDataReview(summary, presentation, t)
  const rows = messageRows(reviewed)
  const copyText = evmTypedDataJsonForDigest(summary, copy)
  if (decodeEvmPermitReview(summary) && reviewed.tokenAuthorization) {
    return {
      kind: 'spending-cap-signature',
      authorization: reviewed.tokenAuthorization,
      messageRows: rows,
      copyText
    }
  }
  const interactingAddress = verifyingContract(summary)
  const token = interactingAddress ? knownToken(presentation, interactingAddress) : null
  return {
    kind: 'signature-request',
    interactingAddress,
    interactingSymbol: token?.symbol ?? null,
    messageRows: rows,
    copyText
  }
}

function presentPersonal(summary: EvmPersonalMessageSummary, t: Translator): EvmDappConfirmation {
  return {
    kind: 'signature-request',
    interactingAddress: null,
    interactingSymbol: null,
    messageRows: messageRows(evmPersonalMessageReview(summary, t)),
    copyText: summary.fields.message.value
  }
}

export function presentEvmDappConfirmation(
  summary: SigningSummary,
  presentation: EvmReviewPresentationOptions = {},
  copy?: string | null,
  t: Translator = english
): EvmDappConfirmation | null {
  switch (summary.schema) {
    case 'evm.transaction.v1':
      return presentTransaction(summary, presentation)
    case 'evm.typed-data.v1':
      return presentTypedData(summary, presentation, copy, t)
    case 'evm.personal-message.v1':
      return presentPersonal(summary, t)
    default:
      return null
  }
}
