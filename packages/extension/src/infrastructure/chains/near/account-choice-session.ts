import {
  NEAR_CHAIN_OPENED_SESSION_KEY,
  NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY,
  parseNearMnemonicCreateKind,
  type NearMnemonicAccountKind
} from '@/core/chains/near/mnemonic-create'
import {
  NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY,
  NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY,
  parseNearImportAccountPage,
  parseNearMnemonicImportChoice,
  type NearImportAccountPageMarker,
  type NearMnemonicImportChoice
} from '@/core/chains/near/mnemonic-import'
import {
  NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY,
  parseNearAddAccountChoice,
  type NearAddAccountEntry
} from '@/core/chains/near/near-choice-entry'

export async function stageNearMnemonicCreateKind(kind: NearMnemonicAccountKind): Promise<void> {
  await chrome.storage.session.set({ [NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY]: kind })
}

export async function stageNearChainOpened(): Promise<void> {
  await chrome.storage.session.set({ [NEAR_CHAIN_OPENED_SESSION_KEY]: true })
}

export async function takeNearChainOpened(): Promise<boolean> {
  const stored = await chrome.storage.session.get(NEAR_CHAIN_OPENED_SESSION_KEY)
  const opened = stored[NEAR_CHAIN_OPENED_SESSION_KEY] === true
  if (opened) await chrome.storage.session.remove(NEAR_CHAIN_OPENED_SESSION_KEY)
  return opened
}

export async function takeNearMnemonicCreateKind(): Promise<NearMnemonicAccountKind | null> {
  const stored = await chrome.storage.session.get(NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY)
  await chrome.storage.session.remove(NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY)
  return parseNearMnemonicCreateKind(stored[NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY])
}

export async function stageNearMnemonicImportChoice(
  choice: NearMnemonicImportChoice
): Promise<void> {
  await chrome.storage.session.set({
    [NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY]: parseNearMnemonicImportChoice(choice)
  })
}

export async function stageNearImportAccountPage(wordCount: 12 | 24): Promise<void> {
  const marker: NearImportAccountPageMarker = { wordCount }
  await chrome.storage.session.set({ [NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY]: marker })
}

export async function readNearImportAccountPage(): Promise<NearImportAccountPageMarker | null> {
  const stored = await chrome.storage.session.get(NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY)
  return parseNearImportAccountPage(stored[NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY])
}

export async function clearNearImportAccountPage(): Promise<void> {
  await chrome.storage.session.remove(NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY)
}

export async function takeNearMnemonicImportChoice(): Promise<NearMnemonicImportChoice | null> {
  const stored = await chrome.storage.session.get(NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)
  await chrome.storage.session.remove(NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)
  if (!Object.prototype.hasOwnProperty.call(stored, NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)) {
    return null
  }
  return parseNearMnemonicImportChoice(stored[NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY])
}

export async function stageNearAddAccountChoice(entry: NearAddAccountEntry): Promise<void> {
  const parsed = parseNearAddAccountChoice(entry)
  if (!parsed) throw new Error('NEAR account choice is invalid')
  await chrome.storage.session.set({ [NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY]: parsed })
}

export async function readNearAddAccountChoice(): Promise<NearAddAccountEntry | null> {
  const stored = await chrome.storage.session.get(NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY)
  return parseNearAddAccountChoice(stored[NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY])
}

export async function clearNearAddAccountChoice(): Promise<void> {
  await chrome.storage.session.remove(NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY)
}
