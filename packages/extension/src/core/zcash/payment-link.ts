import { base64urlnopad } from '@scure/base'

const MAX_MEMO_BYTES = 512

export interface ZcashPaymentLink {
  readonly address: string
  readonly amount?: string
  readonly memo?: string
}

/**
 * Reads a ZIP 321 payment link with one recipient. Returns null for anything else, including links
 * with several payments or a required extension, so that no part of a request is dropped silently.
 */
export function parseZcashPaymentLink(value: string): ZcashPaymentLink | null {
  const match = /^zcash:([^?]*)(?:\?(.*))?$/i.exec(value.trim())
  if (!match) return null
  const fields = new Map<string, string>()
  if (match[1]) fields.set('address', match[1])
  for (const part of (match[2] ?? '').split('&')) {
    if (!part) continue
    const [key, ...rest] = part.split('=')
    if (fields.has(key) || /\.\d+$/.test(key) || key.startsWith('req-')) return null
    fields.set(key, rest.join('='))
  }
  const address = fields.get('address')
  const amount = fields.get('amount')
  if (!address || (amount !== undefined && !/^\d+(?:\.\d{1,8})?$/.test(amount))) return null
  let memo: string | undefined
  if (fields.has('memo')) {
    try {
      const bytes = base64urlnopad.decode(fields.get('memo') ?? '')
      if (bytes.length > MAX_MEMO_BYTES) return null
      memo = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return null
    }
  }
  return {
    address,
    ...(amount === undefined ? {} : { amount }),
    ...(memo === undefined ? {} : { memo })
  }
}
