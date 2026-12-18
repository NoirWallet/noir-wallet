import {
  isLedgerDerivationIndex,
  LEDGER_ACCOUNT_PAGE_SIZE,
  LEDGER_PAGED_INDEX_COUNT,
  ledgerPageForIndex,
  ledgerPageStart,
  parseLedgerDerivationIndex,
  type LedgerDerivationIndex,
  type LedgerIntegerParseCode,
  type LedgerPageNumber
} from './ledger-account-page'
import type { LedgerEvmDerivationMode } from './ledger-derivation-path'
import {
  LEDGER_PATH_EMPTY_MESSAGE,
  LEDGER_PATH_NON_CANONICAL_MESSAGE,
  LEDGER_PATH_RANGE_MESSAGE,
  type LedgerPathFieldCode
} from './ledger-path-template'

export type EvmPathField = 'account' | 'address-index'

/** Free selection and an EVM follower page the same field. The follower locks the other one. */
export type EvmLedgerPaging = 'free' | 'follower'

export interface EvmLedgerSelection {
  readonly mode: LedgerEvmDerivationMode
  readonly account: LedgerDerivationIndex
  readonly addressIndex: LedgerDerivationIndex
}

export interface EvmLedgerEditor {
  readonly text: string
  readonly addressIndex: LedgerDerivationIndex
  readonly fullPath: string
}

export interface EvmLedgerPager {
  readonly paged: LedgerDerivationIndex
  readonly held: LedgerDerivationIndex
  readonly page: LedgerPageNumber
}

export type EvmLedgerEdit =
  | {
      readonly ok: true
      readonly selection: EvmLedgerSelection
      readonly page: LedgerPageNumber
      readonly paged: LedgerDerivationIndex
      readonly held: LedgerDerivationIndex
      readonly reread: boolean
    }
  | {
      readonly ok: false
      readonly code: LedgerPathFieldCode
      readonly message: string
    }

const ACCOUNT_DISALLOWED = 'Only the third path field and the index can be changed.'
const LOCKED_ACCOUNT = 'Only the index can be changed.'
const LOCKED_INDEX = 'Only the account field can be changed.'
const FIVE_COMPONENT_PATH = /^m\/44'\/60'\/(0|[1-9]\d*)'\/0\/(0|[1-9]\d*)$/
const FOUR_COMPONENT_PATH = /^m\/44'\/60'\/(0|[1-9]\d*)'\/(0|[1-9]\d*)$/

function derivationIndex(value: number): LedgerDerivationIndex {
  if (!isLedgerDerivationIndex(value)) throw new Error('Invalid Ledger derivation index')
  return value
}

function zeroIndex(): LedgerDerivationIndex {
  return derivationIndex(0)
}

function otherField(field: EvmPathField): EvmPathField {
  return field === 'account' ? 'address-index' : 'account'
}

function fieldValue(selection: EvmLedgerSelection, field: EvmPathField): LedgerDerivationIndex {
  return field === 'account' ? selection.account : selection.addressIndex
}

function withField(
  selection: EvmLedgerSelection,
  field: EvmPathField,
  value: LedgerDerivationIndex
): EvmLedgerSelection {
  if (field === 'account') return { ...selection, account: value }
  return { ...selection, addressIndex: value }
}

/** Ledger Live pages the account. Standard and Legacy page the address index. */
export function evmModeField(mode: LedgerEvmDerivationMode): EvmPathField {
  return mode === 'ledger-live' ? 'account' : 'address-index'
}

/** Ledger Live shares the address index. Standard and Legacy share the account. */
export function evmFollowerLockedField(mode: LedgerEvmDerivationMode): EvmPathField {
  return otherField(evmModeField(mode))
}

export function evmPagingField(
  mode: LedgerEvmDerivationMode,
  paging: EvmLedgerPaging
): EvmPathField {
  if (paging === 'free') return evmModeField(mode)
  // The locked field is the opposite of the free paging field. Page the unlocked one.
  return otherField(evmFollowerLockedField(mode))
}

export function evmDefaultSelection(mode: LedgerEvmDerivationMode): EvmLedgerSelection {
  return { mode, account: zeroIndex(), addressIndex: zeroIndex() }
}

export function evmSelectionPath(selection: EvmLedgerSelection): string {
  if (selection.mode === 'legacy') {
    return `m/44'/60'/${selection.account}'/${selection.addressIndex}`
  }
  return `m/44'/60'/${selection.account}'/0/${selection.addressIndex}`
}

/** One-field paths used by older callers. The field that is not `index` stays 0. */
export function evmHistoricalPath(
  mode: LedgerEvmDerivationMode,
  index: LedgerDerivationIndex
): string {
  const field = evmModeField(mode)
  return evmSelectionPath(withField(evmDefaultSelection(mode), field, index))
}

export function evmPagerValues(
  selection: EvmLedgerSelection,
  paging: EvmLedgerPaging
): EvmLedgerPager {
  const pagedField = evmPagingField(selection.mode, paging)
  const paged = fieldValue(selection, pagedField)
  return {
    paged,
    held: fieldValue(selection, otherField(pagedField)),
    page: ledgerPageForIndex(paged)
  }
}

export function evmSelectionFromPager(input: {
  readonly mode: LedgerEvmDerivationMode
  readonly paged: LedgerDerivationIndex
  readonly held: LedgerDerivationIndex
  readonly paging: EvmLedgerPaging
}): EvmLedgerSelection {
  const pagedField = evmPagingField(input.mode, input.paging)
  const base = evmDefaultSelection(input.mode)
  return withField(withField(base, pagedField, input.paged), otherField(pagedField), input.held)
}

export function evmCandidatePaths(input: {
  readonly mode: LedgerEvmDerivationMode
  readonly start: LedgerDerivationIndex
  readonly held: LedgerDerivationIndex
  readonly paging: EvmLedgerPaging
}): readonly string[] {
  const count = Math.min(LEDGER_ACCOUNT_PAGE_SIZE, LEDGER_PAGED_INDEX_COUNT - input.start)
  const paths: string[] = []
  for (let offset = 0; offset < count; offset += 1) {
    const paged = input.start + offset
    if (!isLedgerDerivationIndex(paged)) break
    paths.push(
      evmSelectionPath(
        evmSelectionFromPager({
          mode: input.mode,
          paged,
          held: input.held,
          paging: input.paging
        })
      )
    )
  }
  return paths
}

export function evmPathsForSelection(
  selection: EvmLedgerSelection,
  paging: EvmLedgerPaging
): readonly string[] {
  const pager = evmPagerValues(selection, paging)
  return evmCandidatePaths({
    mode: selection.mode,
    start: ledgerPageStart(pager.page),
    held: pager.held,
    paging
  })
}

export function evmSelectionForPage(
  selection: EvmLedgerSelection,
  page: LedgerPageNumber,
  paging: EvmLedgerPaging
): EvmLedgerSelection {
  return withField(selection, evmPagingField(selection.mode, paging), ledgerPageStart(page))
}

export function evmLedgerEditor(selection: EvmLedgerSelection): EvmLedgerEditor {
  const account = `${selection.account}'`
  const text = selection.mode === 'legacy' ? `44'/60'/${account}` : `44'/60'/${account}/0`
  return {
    text,
    addressIndex: selection.addressIndex,
    fullPath: evmSelectionPath(selection)
  }
}

type EvmFieldError = {
  readonly ok: false
  readonly code: LedgerPathFieldCode
  readonly message: string
}

function accountFieldError(code: LedgerIntegerParseCode): EvmFieldError {
  if (code === 'out-of-range') {
    return { ok: false, code, message: LEDGER_PATH_RANGE_MESSAGE }
  }
  if (code === 'empty') return { ok: false, code, message: LEDGER_PATH_EMPTY_MESSAGE }
  return { ok: false, code: 'non-canonical', message: LEDGER_PATH_NON_CANONICAL_MESSAGE }
}

function disallowed(message = ACCOUNT_DISALLOWED): EvmFieldError {
  return { ok: false, code: 'disallowed-field', message }
}

export function evmParseAccountText(
  mode: LedgerEvmDerivationMode,
  text: string
): { readonly ok: true; readonly account: LedgerDerivationIndex } | EvmFieldError {
  if (text === '') return accountFieldError('empty')
  const parts = text.split('/')
  const legacy = mode === 'legacy'
  if (parts.length !== (legacy ? 3 : 4)) return disallowed()
  if (parts[0] !== "44'" || parts[1] !== "60'") return disallowed()
  if (!legacy && parts[3] !== '0') return disallowed()
  const accountPart = parts[2]
  if (accountPart === undefined || accountPart === '') return accountFieldError('empty')
  if (!accountPart.endsWith("'")) return disallowed()
  const body = accountPart.slice(0, -1)
  if (body === '') return accountFieldError('empty')
  const parsed = parseLedgerDerivationIndex(body)
  if (!parsed.ok) return accountFieldError(parsed.code)
  return { ok: true, account: parsed.index }
}

function editResult(
  previous: EvmLedgerSelection,
  next: EvmLedgerSelection,
  paging: EvmLedgerPaging
): EvmLedgerEdit {
  const pager = evmPagerValues(next, paging)
  return {
    ok: true,
    selection: next,
    page: pager.page,
    paged: pager.paged,
    held: pager.held,
    reread: previous.account !== next.account || previous.addressIndex !== next.addressIndex
  }
}

export function evmConfirmControl(input: {
  readonly selection: EvmLedgerSelection
  readonly paging: EvmLedgerPaging
  readonly confirmed: EvmPathField
  readonly accountText: string
  readonly indexText: string
}): EvmLedgerEdit {
  const locked = input.paging === 'follower' ? evmFollowerLockedField(input.selection.mode) : null
  if (locked === input.confirmed) {
    return disallowed(locked === 'account' ? LOCKED_ACCOUNT : LOCKED_INDEX)
  }
  const accountParsed = evmParseAccountText(input.selection.mode, input.accountText)
  const indexParsed = parseLedgerDerivationIndex(input.indexText)
  if (input.confirmed === 'account' && !accountParsed.ok) return accountParsed
  if (input.confirmed === 'address-index' && !indexParsed.ok) {
    return { ok: false, code: indexParsed.code, message: indexParsed.message }
  }
  let account = accountParsed.ok ? accountParsed.account : input.selection.account
  let addressIndex = indexParsed.ok ? indexParsed.index : input.selection.addressIndex
  if (locked === 'account') account = input.selection.account
  if (locked === 'address-index') addressIndex = input.selection.addressIndex
  return editResult(
    input.selection,
    { mode: input.selection.mode, account, addressIndex },
    input.paging
  )
}

function parsedIndex(value: string): LedgerDerivationIndex | null {
  if (!/^(0|[1-9]\d*)$/.test(value)) return null
  const parsed = Number(value)
  return isLedgerDerivationIndex(parsed) ? parsed : null
}

export function evmPathFields(path: string): {
  readonly account: LedgerDerivationIndex
  readonly addressIndex: LedgerDerivationIndex
  readonly legacy: boolean
} | null {
  const five = FIVE_COMPONENT_PATH.exec(path)
  if (five?.[1] !== undefined && five[2] !== undefined) {
    const account = parsedIndex(five[1])
    const addressIndex = parsedIndex(five[2])
    if (account === null || addressIndex === null) return null
    return { account, addressIndex, legacy: false }
  }
  const four = FOUR_COMPONENT_PATH.exec(path)
  if (four?.[1] === undefined || four[2] === undefined) return null
  const account = parsedIndex(four[1])
  const addressIndex = parsedIndex(four[2])
  if (account === null || addressIndex === null) return null
  return { account, addressIndex, legacy: true }
}

export function evmApplyRow(
  selection: EvmLedgerSelection,
  path: string,
  paging: EvmLedgerPaging
): EvmLedgerSelection | null {
  const fields = evmPathFields(path)
  if (!fields) return null
  if ((selection.mode === 'legacy') !== fields.legacy) return null
  if (paging === 'follower') {
    const unlocked = otherField(evmFollowerLockedField(selection.mode))
    const value = unlocked === 'account' ? fields.account : fields.addressIndex
    return withField(selection, unlocked, value)
  }
  return { mode: selection.mode, account: fields.account, addressIndex: fields.addressIndex }
}

export function evmFirstChainSharedIndex(selection: EvmLedgerSelection): LedgerDerivationIndex {
  return fieldValue(selection, evmFollowerLockedField(selection.mode))
}

export function evmSharedIndexForContinue(input: {
  readonly paging: EvmLedgerPaging
  readonly selection: EvmLedgerSelection
  readonly previousSharedIndex: LedgerDerivationIndex
}): LedgerDerivationIndex {
  if (input.paging === 'follower') return input.previousSharedIndex
  return evmFirstChainSharedIndex(input.selection)
}

export function evmFollowerSelection(
  mode: LedgerEvmDerivationMode,
  sharedIndex: LedgerDerivationIndex
): EvmLedgerSelection {
  return withField(evmDefaultSelection(mode), evmFollowerLockedField(mode), sharedIndex)
}
