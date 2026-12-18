import {
  ADDRESS_BOOK_MAX_CONTACTS,
  ADDRESS_BOOK_MAX_NAME_LENGTH
} from '@/core/address-book/address-book'
import { english, type Translator } from '@/i18n/translator'

export function contactSaveErrorMessage(
  error: unknown,
  translate: Translator,
  fallback: 'settings.addressSaveFailed' | 'settings.contactSaveFailed'
) {
  if (!(error instanceof Error)) return translate(fallback)
  const limits = { max: ADDRESS_BOOK_MAX_CONTACTS }
  const length = { max: ADDRESS_BOOK_MAX_NAME_LENGTH }
  switch (error.message) {
    case english('settings.contactLimit', limits):
      return translate('settings.contactLimit', limits)
    case english('settings.contactNameInvalid', length):
      return translate('settings.contactNameInvalid', length)
    case english('settings.invalidEvmContact'):
      return translate('settings.invalidEvmContact')
    default:
      return error.message
  }
}
