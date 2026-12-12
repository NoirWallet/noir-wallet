import {
  isLedgerDerivationIndex,
  ledgerPageForIndex,
  ledgerPageIndexes,
  parseLedgerDerivationIndex,
  type LedgerDerivationIndex,
  type LedgerDerivationIndexParseResult,
  type LedgerIntegerParseCode,
  type LedgerPageNumber
} from './ledger-account-page'

type LedgerAccountSlotTemplateId = 'near' | 'evm-standard'
type LedgerIndexOnlyTemplateId =
  | 'evm-legacy'
  | 'evm-ledger-live'
  | 'zcash-mainnet'
  | 'zcash-testnet'

export type LedgerPathTemplateId = LedgerAccountSlotTemplateId | LedgerIndexOnlyTemplateId

export type LedgerPathFixed =
  | { readonly templateId: LedgerAccountSlotTemplateId; readonly account: LedgerDerivationIndex }
  | { readonly templateId: LedgerIndexOnlyTemplateId }

export type LedgerPathDraft =
  | {
      readonly templateId: LedgerAccountSlotTemplateId
      readonly account: LedgerDerivationIndex
      readonly paged: LedgerDerivationIndex
    }
  | {
      readonly templateId: LedgerIndexOnlyTemplateId
      readonly paged: LedgerDerivationIndex
    }

export interface LedgerPathEditorModel {
  readonly text: string
  readonly suffix: string
  readonly fullPath: string
}

export type LedgerPathFieldCode = LedgerIntegerParseCode | 'disallowed-field'

export type LedgerPathFieldError = {
  readonly ok: false
  readonly code: LedgerPathFieldCode
  readonly message: string
}

export type LedgerPathEditResult =
  | {
      readonly ok: true
      readonly draft: LedgerPathDraft
      readonly page: LedgerPageNumber
      readonly reread: boolean
    }
  | LedgerPathFieldError

type LedgerPathSegment =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'slot'; readonly slot: 'account' | 'paged'; readonly hardened: boolean }

interface LedgerPathTemplate {
  readonly text: 'full' | 'prefix'
  readonly segments: readonly LedgerPathSegment[]
  readonly disallowedMessage: string
}

const NEAR_AND_STANDARD_DISALLOWED = 'Only the third path field and the index can be changed.'

export const LEDGER_PATH_EMPTY_MESSAGE = 'Enter a derivation path.'
export const LEDGER_PATH_NON_CANONICAL_MESSAGE =
  'Enter the account field as a canonical decimal integer.'
export const LEDGER_PATH_RANGE_MESSAGE = 'Enter an account index from 0 to 2147483647.'

export const LEDGER_PATH_TEMPLATES: Record<LedgerPathTemplateId, LedgerPathTemplate> = {
  near: {
    text: 'full',
    segments: [
      { kind: 'literal', text: "44'" },
      { kind: 'literal', text: "397'" },
      { kind: 'slot', slot: 'account', hardened: true },
      { kind: 'literal', text: "0'" },
      { kind: 'slot', slot: 'paged', hardened: true }
    ],
    disallowedMessage: NEAR_AND_STANDARD_DISALLOWED
  },
  'evm-standard': {
    text: 'full',
    segments: [
      { kind: 'literal', text: "44'" },
      { kind: 'literal', text: "60'" },
      { kind: 'slot', slot: 'account', hardened: true },
      { kind: 'literal', text: '0' },
      { kind: 'slot', slot: 'paged', hardened: false }
    ],
    disallowedMessage: NEAR_AND_STANDARD_DISALLOWED
  },
  'evm-legacy': {
    text: 'full',
    segments: [
      { kind: 'literal', text: "44'" },
      { kind: 'literal', text: "60'" },
      { kind: 'literal', text: "0'" },
      { kind: 'slot', slot: 'paged', hardened: false }
    ],
    disallowedMessage: 'Only the index can be changed.'
  },
  'evm-ledger-live': {
    text: 'prefix',
    segments: [
      { kind: 'literal', text: "44'" },
      { kind: 'literal', text: "60'" },
      { kind: 'slot', slot: 'paged', hardened: true },
      { kind: 'literal', text: '0' },
      { kind: 'literal', text: '0' }
    ],
    disallowedMessage: 'Only the account index can be changed.'
  },
  'zcash-mainnet': {
    text: 'full',
    segments: [
      { kind: 'literal', text: "32'" },
      { kind: 'literal', text: "133'" },
      { kind: 'slot', slot: 'paged', hardened: true }
    ],
    disallowedMessage: 'Only the index can be changed.'
  },
  'zcash-testnet': {
    text: 'full',
    segments: [
      { kind: 'literal', text: "32'" },
      { kind: 'literal', text: "1'" },
      { kind: 'slot', slot: 'paged', hardened: true }
    ],
    disallowedMessage: 'Only the index can be changed.'
  }
}

function zeroIndex(): LedgerDerivationIndex {
  const index = 0
  if (!isLedgerDerivationIndex(index)) throw new Error('Invalid Ledger derivation index')
  return index
}

function hasAccountSlot(
  templateId: LedgerPathTemplateId
): templateId is LedgerAccountSlotTemplateId {
  return templateId === 'near' || templateId === 'evm-standard'
}

export function ledgerDefaultDraft(
  templateId: LedgerPathTemplateId,
  paged: LedgerDerivationIndex
): LedgerPathDraft {
  if (hasAccountSlot(templateId)) return { templateId, account: zeroIndex(), paged }
  return { templateId, paged }
}

export function ledgerPathFixed(draft: LedgerPathDraft): LedgerPathFixed {
  if (draft.templateId === 'near' || draft.templateId === 'evm-standard') {
    return { templateId: draft.templateId, account: draft.account }
  }
  return { templateId: draft.templateId }
}

function accountOf(value: LedgerPathDraft | LedgerPathFixed): LedgerDerivationIndex | undefined {
  if (value.templateId === 'near' || value.templateId === 'evm-standard') return value.account
  return undefined
}

function pagedSlotIndex(template: LedgerPathTemplate): number {
  return template.segments.findIndex(segment => segment.kind === 'slot' && segment.slot === 'paged')
}

function editableSegments(template: LedgerPathTemplate): readonly LedgerPathSegment[] {
  const pagedAt = pagedSlotIndex(template)
  if (template.text === 'prefix') return template.segments.slice(0, pagedAt)
  return template.segments.filter(segment => segment.kind !== 'slot' || segment.slot !== 'paged')
}

function suffixSegments(template: LedgerPathTemplate): readonly LedgerPathSegment[] {
  if (template.text !== 'prefix') return []
  return template.segments.slice(pagedSlotIndex(template) + 1)
}

function renderSegment(
  segment: LedgerPathSegment,
  account: LedgerDerivationIndex | undefined,
  paged: LedgerDerivationIndex
): string {
  if (segment.kind === 'literal') return segment.text
  const value = segment.slot === 'account' ? account : paged
  if (value === undefined) throw new Error('Ledger path template is missing its account slot')
  return segment.hardened ? `${value}'` : String(value)
}

function joinSegments(
  segments: readonly LedgerPathSegment[],
  account: LedgerDerivationIndex | undefined,
  paged: LedgerDerivationIndex
): string {
  return segments.map(segment => renderSegment(segment, account, paged)).join('/')
}

export function ledgerTemplatePath(fixed: LedgerPathFixed, paged: LedgerDerivationIndex): string {
  const template = LEDGER_PATH_TEMPLATES[fixed.templateId]
  return `m/${joinSegments(template.segments, accountOf(fixed), paged)}`
}

export function ledgerPathEditorModel(draft: LedgerPathDraft): LedgerPathEditorModel {
  const template = LEDGER_PATH_TEMPLATES[draft.templateId]
  const account = accountOf(draft)
  const suffix = suffixSegments(template)
  return {
    text: joinSegments(editableSegments(template), account, draft.paged),
    suffix: suffix.length === 0 ? '' : `/${joinSegments(suffix, account, draft.paged)}`,
    fullPath: ledgerTemplatePath(ledgerPathFixed(draft), draft.paged)
  }
}

function disallowed(template: LedgerPathTemplate): LedgerPathFieldError {
  return { ok: false, code: 'disallowed-field', message: template.disallowedMessage }
}

function accountFieldError(code: LedgerIntegerParseCode): LedgerPathFieldError {
  if (code === 'out-of-range') return { ok: false, code, message: LEDGER_PATH_RANGE_MESSAGE }
  if (code === 'empty') return { ok: false, code, message: LEDGER_PATH_EMPTY_MESSAGE }
  return { ok: false, code, message: LEDGER_PATH_NON_CANONICAL_MESSAGE }
}

function parseAccountPart(
  part: string,
  hardened: boolean,
  template: LedgerPathTemplate
): { readonly ok: true; readonly index: LedgerDerivationIndex } | LedgerPathFieldError {
  if (part === '') return accountFieldError('empty')
  if (part.endsWith("'") !== hardened) return disallowed(template)
  const body = hardened ? part.slice(0, -1) : part
  const parsed = parseLedgerDerivationIndex(body)
  if (!parsed.ok) return accountFieldError(parsed.code)
  return { ok: true, index: parsed.index }
}

function withAccount(draft: LedgerPathDraft, account: LedgerDerivationIndex): LedgerPathDraft {
  if (!hasAccountSlot(draft.templateId)) return draft
  return { templateId: draft.templateId, account, paged: draft.paged }
}

export function confirmLedgerPathText(
  draft: LedgerPathDraft,
  page: LedgerPageNumber,
  text: string
): LedgerPathEditResult {
  if (text === '') return accountFieldError('empty')
  const template = LEDGER_PATH_TEMPLATES[draft.templateId]
  const expected = editableSegments(template)
  const parts = text.split('/')
  if (parts.length !== expected.length) return disallowed(template)

  let account = accountOf(draft)
  let accountChanged = false
  for (let index = 0; index < expected.length; index += 1) {
    const segment = expected[index]
    const part = parts[index]
    if (segment === undefined || part === undefined) return disallowed(template)
    if (segment.kind === 'literal') {
      if (part !== segment.text) return disallowed(template)
      continue
    }
    if (segment.slot !== 'account') return disallowed(template)
    const parsed = parseAccountPart(part, segment.hardened, template)
    if (!parsed.ok) return parsed
    accountChanged = parsed.index !== account
    account = parsed.index
  }

  if (hasAccountSlot(draft.templateId) && account === undefined) return disallowed(template)
  return {
    ok: true,
    draft: account === undefined || !accountChanged ? draft : withAccount(draft, account),
    page,
    reread: accountChanged
  }
}

function withPaged(draft: LedgerPathDraft, paged: LedgerDerivationIndex): LedgerPathDraft {
  if (draft.templateId === 'near' || draft.templateId === 'evm-standard') {
    return { templateId: draft.templateId, account: draft.account, paged }
  }
  return { templateId: draft.templateId, paged }
}

export function stepLedgerPagedIndex(
  draft: LedgerPathDraft,
  page: LedgerPageNumber,
  indexParse: LedgerDerivationIndexParseResult
): LedgerPathEditResult {
  if (!indexParse.ok) return { ok: false, code: indexParse.code, message: indexParse.message }
  const nextPage = ledgerPageForIndex(indexParse.index)
  const moved = nextPage !== page
  return {
    ok: true,
    draft: withPaged(draft, indexParse.index),
    page: moved ? nextPage : page,
    reread: moved
  }
}

export function ledgerTemplatePagePaths(
  fixed: LedgerPathFixed,
  page: LedgerPageNumber
): readonly string[] {
  return ledgerPageIndexes(page).map(paged => ledgerTemplatePath(fixed, paged))
}
