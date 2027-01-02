const PUBLIC_PATH = /^m\/44'\/60'\/(0|[1-9]\d*)'\/(0\/)?(0|[1-9]\d*)$/

export function evmPathFields(path: string) {
  if (typeof path !== 'string' || path.length > 128) return null
  const match = PUBLIC_PATH.exec(path)
  if (!match) return null
  const account = Number(match[1])
  const addressIndex = Number(match[3])
  if (account > 0x7fffffff || addressIndex > 0x7fffffff) return null
  return { account, addressIndex, legacy: !match[2] }
}
