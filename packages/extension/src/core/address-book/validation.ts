export const ADDRESS_BOOK_MAX_CONTACTS = 500
export const ADDRESS_BOOK_MAX_NAME_LENGTH = 64

const contactErrors = {
  limit: `Address Book supports up to ${ADDRESS_BOOK_MAX_CONTACTS} contacts`,
  name: `Contact name must contain 1-${ADDRESS_BOOK_MAX_NAME_LENGTH} characters`,
  evm: 'Invalid EVM contact'
}

export class ContactValidationError extends Error {
  constructor(readonly reason: keyof typeof contactErrors) {
    super(contactErrors[reason])
  }
}
