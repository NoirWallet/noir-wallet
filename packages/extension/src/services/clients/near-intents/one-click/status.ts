import { formatUnits } from 'viem'
import type { SwapStatus, SwapStatusType } from '../types'
import {
  isOneClickResponseRecord,
  readOneClickRawAmount,
  readOneClickString
} from './response-fields'

const SWAP_STATUS_TYPES = Object.freeze([
  'KNOWN_DEPOSIT_TX',
  'PENDING_DEPOSIT',
  'INCOMPLETE_DEPOSIT',
  'PROCESSING',
  'SUCCESS',
  'REFUNDED',
  'FAILED'
] as const satisfies readonly SwapStatusType[])

function readOptionalQuoteString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : readOneClickString(value, label)
}

function readOptionalStatusAmount(value: unknown): string | undefined {
  return value === undefined || value === null || value === ''
    ? undefined
    : readOneClickString(value, 'formatted status output amount')
}

function readOptionalExplorerUrl(value: unknown, label: string): string | undefined {
  return value === undefined || value === '' ? undefined : readOneClickString(value, label)
}

function readStatusTransactionHashes(
  value: unknown,
  label: string
): Array<{ hash: string; explorerUrl?: string }> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  const hashes = value.map((entry, index) => {
    if (!isOneClickResponseRecord(entry)) throw new Error(`Invalid Near Intents ${label}`)
    const hash = readOneClickString(entry.hash, `${label}[${index}].hash`)
    const explorerUrl = readOptionalExplorerUrl(entry.explorerUrl, `${label}[${index}].explorerUrl`)
    return Object.freeze({ hash, ...(explorerUrl === undefined ? {} : { explorerUrl }) })
  })
  if (new Set(hashes.map(entry => entry.hash)).size !== hashes.length) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return hashes
}

export function parseSwapStatusResponse(value: unknown, outputDecimals?: number): SwapStatus {
  if (!isOneClickResponseRecord(value)) throw new Error('Invalid Near Intents status response')
  const rheaStatusCandidate = value.status_response
  if (
    rheaStatusCandidate !== undefined &&
    rheaStatusCandidate !== null &&
    !isOneClickResponseRecord(rheaStatusCandidate)
  ) {
    throw new Error('Invalid Near Intents RHEA status response')
  }
  const rheaStatus = isOneClickResponseRecord(rheaStatusCandidate) ? rheaStatusCandidate : undefined
  const returnedStatus = value.status ?? rheaStatus?.status ?? 'PENDING_DEPOSIT'
  const rawStatus = returnedStatus === 'COMPLETED' ? 'SUCCESS' : returnedStatus
  if (typeof rawStatus !== 'string' || !SWAP_STATUS_TYPES.includes(rawStatus as SwapStatusType)) {
    throw new Error('Invalid Near Intents status')
  }
  const detailsCandidate = value.swapDetails ?? rheaStatus?.swapDetails
  const details = detailsCandidate === undefined ? undefined : detailsCandidate
  if (details !== undefined && !isOneClickResponseRecord(details)) {
    throw new Error('Invalid Near Intents swap details')
  }
  const originChainTxHashes = readStatusTransactionHashes(
    details?.originChainTxHashes,
    'origin transaction hashes'
  )
  const destinationChainTxHashes = readStatusTransactionHashes(
    details?.destinationChainTxHashes,
    'destination transaction hashes'
  )
  const amountOutFormatted =
    readOptionalStatusAmount(details?.amountOutFormatted) ??
    (outputDecimals !== undefined && details?.amountOut != null && details.amountOut !== ''
      ? formatUnits(
          BigInt(readOneClickRawAmount(details.amountOut, 'settled output amount')),
          outputDecimals
        )
      : undefined)
  const quoteResponseCandidate =
    value.quoteResponse ?? rheaStatus?.quoteResponse ?? value.quote_response
  if (quoteResponseCandidate !== undefined && !isOneClickResponseRecord(quoteResponseCandidate)) {
    throw new Error('Invalid Near Intents status quote response')
  }
  const quoteRequestCandidate = quoteResponseCandidate?.quoteRequest
  if (quoteRequestCandidate !== undefined && !isOneClickResponseRecord(quoteRequestCandidate)) {
    throw new Error('Invalid Near Intents status quote request')
  }
  const originAsset = readOptionalQuoteString(
    quoteRequestCandidate?.originAsset,
    'status origin asset'
  )
  const destinationAsset = readOptionalQuoteString(
    quoteRequestCandidate?.destinationAsset,
    'status destination asset'
  )
  const swapDetails =
    amountOutFormatted === undefined &&
    originChainTxHashes === undefined &&
    destinationChainTxHashes === undefined
      ? undefined
      : Object.freeze({
          ...(amountOutFormatted === undefined ? {} : { amountOutFormatted }),
          ...(originChainTxHashes === undefined ? {} : { originChainTxHashes }),
          ...(destinationChainTxHashes === undefined ? {} : { destinationChainTxHashes })
        })
  return Object.freeze({
    status: rawStatus as SwapStatusType,
    ...(swapDetails === undefined ? {} : { swapDetails }),
    ...(originAsset === undefined ? {} : { originAsset }),
    ...(destinationAsset === undefined ? {} : { destinationAsset })
  })
}
