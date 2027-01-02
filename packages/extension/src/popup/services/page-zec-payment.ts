import { parseUnits } from 'viem'
import type {
  PagePaymentAsset,
  PagePaymentRequest,
  PagePaymentView
} from '@/config/page-zec-payment'
import { parsePageAmount } from '@/lib/page-payment'

export async function readPagePayment(): Promise<PagePaymentView | null> {
  const response = await chrome.runtime.sendMessage({ type: 'READ_PAGE_PAYMENT' })
  return response?.view ?? null
}

/** Resolves with whether ZEC was sent, once the payment window closes. */
export async function payPageWithZec(request: PagePaymentRequest): Promise<boolean> {
  const response = await chrome.runtime.sendMessage({ type: 'PAY_PAGE_WITH_ZEC', ...request })
  if (response?.success !== true) throw new Error(response?.error || 'ZEC could not be sent')
  return response.sent === true
}

/** The amount in base units, or null when it cannot be paid exactly as written. */
export function pagePaymentAmountRaw(value: string, asset: PagePaymentAsset): string | null {
  const amount = parsePageAmount(value, asset.symbol)
  if (!amount || (amount.split('.')[1]?.length ?? 0) > asset.decimals) return null
  return parseUnits(amount, asset.decimals).toString()
}
