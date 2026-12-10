import { parseDisplayUnitAmount } from '@/lib/number-format'

export function parseShieldQuoteAmount(amount: string, decimals: number): string {
  let raw: string
  try {
    raw = parseDisplayUnitAmount(amount, decimals)
  } catch {
    throw new Error('Shield amount is invalid.')
  }
  if (!/^[1-9]\d*$/.test(raw)) throw new Error('Shield amount is invalid.')
  return raw
}

export function buildShieldQuoteBinding(input: {
  readonly action: 'receive' | 'transfer'
  readonly originAsset: string
  readonly destinationAsset: string
  readonly amountRaw: string
  readonly signerId: string
  readonly recipient: string
  readonly confidentialRecipient: boolean
  readonly refundTo?: string
}) {
  const receive = input.action === 'receive'
  const sourceType = receive ? 'ORIGIN_CHAIN' : 'CONFIDENTIAL_INTENTS'
  return Object.freeze({
    originAsset: input.originAsset,
    destinationAsset: receive ? input.originAsset : input.destinationAsset,
    amountRaw: input.amountRaw,
    signerId: input.signerId,
    recipient: receive ? input.signerId : input.recipient,
    ...(receive && input.refundTo ? { refundTo: input.refundTo } : {}),
    depositType: sourceType,
    refundType: sourceType,
    recipientType:
      receive || input.confidentialRecipient ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN',
    slippageBps: 50
  } as const)
}
