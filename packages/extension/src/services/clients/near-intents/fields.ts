const QUOTE_RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/
const QUOTE_STRING_LIMIT = 512

export function readNearIntentsQuoteString(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > QUOTE_STRING_LIMIT ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}

export function readNearIntentsRawAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !QUOTE_RAW_AMOUNT_PATTERN.test(value)) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}
