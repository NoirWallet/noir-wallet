import {
  ADDRESS_BOOK_MAX_CONTACTS,
  ContactValidationError,
  ADDRESS_BOOK_MAX_NAME_LENGTH
} from '@/core/address-book/address-book'
import type { Translator } from '@/i18n/translator'

export function contactSaveErrorMessage(
  error: unknown,
  translate: Translator,
  fallback: 'settings.addressSaveFailed' | 'settings.contactSaveFailed'
) {
  if (!(error instanceof ContactValidationError)) return translate(fallback)
  switch (error.reason) {
    case 'limit':
      return translate('settings.contactLimit', { max: ADDRESS_BOOK_MAX_CONTACTS })
    case 'name':
      return translate('settings.contactNameInvalid', { max: ADDRESS_BOOK_MAX_NAME_LENGTH })
    case 'evm':
      return translate('settings.invalidEvmContact')
  }
}
