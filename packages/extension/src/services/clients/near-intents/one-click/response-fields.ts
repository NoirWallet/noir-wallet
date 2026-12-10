const RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/
const STRING_LIMIT = 512

export function isOneClickResponseRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function readOneClickString(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > STRING_LIMIT ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}

export function readOneClickRawAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !RAW_AMOUNT_PATTERN.test(value)) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}
