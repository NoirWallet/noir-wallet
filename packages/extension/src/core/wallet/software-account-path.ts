import {
  isSoftwareAccountIndex,
  MAX_SELECTABLE_ACCOUNT_INDEX,
  type SoftwareAccountIndex
} from './account-index'

export type SoftwareAccountPathFamily = 'zcash' | 'evm' | 'near' | 'bitcoin' | 'solana'
export type SoftwareAccountPathNetwork = 'mainnet' | 'testnet'

export const SOFTWARE_ACCOUNT_INDEX_ERROR = `Enter an index from 0 to ${MAX_SELECTABLE_ACCOUNT_INDEX}.`
export const SOFTWARE_ACCOUNT_PATH_LOCKED_MESSAGE = 'Only the index can be changed.'

export type SoftwareAccountIndexParseResult =
  | { readonly ok: true; readonly index: SoftwareAccountIndex }
  | { readonly ok: false; readonly message: typeof SOFTWARE_ACCOUNT_INDEX_ERROR }

export interface SoftwareAccountPathEditor {
  readonly prefix: string
  readonly indexText: string
  readonly suffix: string
}

type PathSegment =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'primary'; readonly hardened: boolean }

const literal = (text: string): PathSegment => ({ kind: 'literal', text })
const primary = (hardened: boolean): PathSegment => ({ kind: 'primary', hardened })

const TEMPLATES = {
  'zcash-mainnet': [literal("32'"), literal("133'"), primary(true)],
  'zcash-testnet': [literal("32'"), literal("1'"), primary(true)],
  evm: [literal("44'"), literal("60'"), literal("0'"), literal('0'), primary(false)],
  near: [literal("44'"), literal("397'"), primary(true)],
  'bitcoin-mainnet': [literal("84'"), literal("0'"), primary(true), literal('0'), literal('0')],
  'bitcoin-testnet': [literal("84'"), literal("1'"), primary(true), literal('0'), literal('0')],
  solana: [literal("44'"), literal("501'"), primary(true), literal("0'")]
} as const satisfies Record<string, readonly PathSegment[]>

type TemplateId = keyof typeof TEMPLATES

const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/

export function isSoftwareAccountPathFamily(value: unknown): value is SoftwareAccountPathFamily {
  return (
    value === 'zcash' ||
    value === 'evm' ||
    value === 'near' ||
    value === 'bitcoin' ||
    value === 'solana'
  )
}

function templateId(
  family: SoftwareAccountPathFamily,
  network: SoftwareAccountPathNetwork
): TemplateId {
  if (family === 'zcash') return network === 'mainnet' ? 'zcash-mainnet' : 'zcash-testnet'
  if (family === 'bitcoin') return network === 'mainnet' ? 'bitcoin-mainnet' : 'bitcoin-testnet'
  return family
}

function requireIndex(index: number): SoftwareAccountIndex {
  if (!isSoftwareAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
  return index
}

function renderSegment(segment: PathSegment, index: SoftwareAccountIndex): string {
  if (segment.kind === 'literal') return segment.text
  return segment.hardened ? `${index}'` : String(index)
}

export function parseSoftwareAccountIndex(value: string): SoftwareAccountIndexParseResult {
  if (!CANONICAL_DECIMAL.test(value)) {
    return { ok: false, message: SOFTWARE_ACCOUNT_INDEX_ERROR }
  }
  const parsed = Number(value)
  if (!isSoftwareAccountIndex(parsed)) {
    return { ok: false, message: SOFTWARE_ACCOUNT_INDEX_ERROR }
  }
  return { ok: true, index: parsed }
}

export function softwareAccountPathEditor(
  family: SoftwareAccountPathFamily,
  network: SoftwareAccountPathNetwork,
  index: number
): SoftwareAccountPathEditor {
  const accountIndex = requireIndex(index)
  const segments = TEMPLATES[templateId(family, network)]
  const primaryAt = segments.findIndex(segment => segment.kind === 'primary')
  if (primaryAt < 0) throw new Error('Software account path is missing its index')
  const prefix = segments
    .slice(0, primaryAt)
    .map(segment => renderSegment(segment, accountIndex))
    .join('/')
  const suffixSegments = segments.slice(primaryAt + 1)
  const suffix =
    suffixSegments.length === 0
      ? ''
      : `/${suffixSegments.map(segment => renderSegment(segment, accountIndex)).join('/')}`
  return { prefix, indexText: String(accountIndex), suffix }
}

export function softwareAccountPath(
  family: SoftwareAccountPathFamily,
  network: SoftwareAccountPathNetwork,
  index: number
): string {
  const accountIndex = requireIndex(index)
  const segments = TEMPLATES[templateId(family, network)]
  return `m/${segments.map(segment => renderSegment(segment, accountIndex)).join('/')}`
}
