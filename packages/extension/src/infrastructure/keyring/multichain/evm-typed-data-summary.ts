import { hashTypedData } from 'viem'
import type { ChainId } from '@/core/chains/domain'
import {
  parseSigningSummary,
  type EvmTypedDataValue,
  type SigningSummary
} from '@/core/keyring/domain'

type TypedField = { readonly name: string; readonly type: string }
type TypedTypes = Readonly<Record<string, readonly TypedField[]>>

function typedValue(type: string, value: unknown, types: TypedTypes, depth = 0): EvmTypedDataValue {
  if (depth > 12) throw new Error('EIP-712 typed data exceeds the maximum depth')
  const array = /^(.*)\[([0-9]*)\]$/.exec(type)
  if (array) {
    if (
      !Array.isArray(value) ||
      value.length > 128 ||
      (array[2] && value.length !== Number(array[2]))
    )
      throw new Error('Invalid EIP-712 typed data array')
    return Object.freeze({
      kind: 'array',
      itemType: array[1],
      items: Object.freeze(value.map(item => typedValue(array[1], item, types, depth + 1)))
    })
  }
  const fields = types[type]
  if (fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Invalid EIP-712 typed data struct')
    const record = value as Record<string, unknown>
    if (
      Object.keys(record).length !== fields.length ||
      fields.some(field => !Object.prototype.hasOwnProperty.call(record, field.name))
    ) {
      throw new Error('EIP-712 typed data struct fields do not match')
    }
    return Object.freeze({
      kind: 'struct',
      typeName: type,
      fields: Object.freeze(
        fields.map(field =>
          Object.freeze({
            name: field.name,
            value: typedValue(field.type, record[field.name], types, depth + 1)
          })
        )
      )
    })
  }
  if (
    typeof value !== 'string' &&
    typeof value !== 'boolean' &&
    !(typeof value === 'number' && Number.isSafeInteger(value))
  ) {
    throw new Error('Invalid EIP-712 typed data scalar')
  }
  const normalized =
    /^(?:u?int)(?:[0-9]+)?$/.test(type) &&
    (typeof value === 'number' ||
      (typeof value === 'string' && /^(?:-?(?:0|[1-9][0-9]*)|0x[0-9a-fA-F]+)$/.test(value)))
      ? BigInt(value).toString()
      : String(value)
  return Object.freeze({ kind: 'scalar', solidityType: type, value: normalized })
}

export function createEvmTypedDataSummary(
  chainId: ChainId,
  address: string,
  typedData: Readonly<Record<string, unknown>>
): SigningSummary {
  const types = typedData.types as TypedTypes
  const primaryType = typedData.primaryType
  if (
    !types ||
    typeof types !== 'object' ||
    typeof primaryType !== 'string' ||
    !Array.isArray(types.EIP712Domain) ||
    !Array.isArray(types[primaryType])
  ) {
    throw new Error('Invalid EIP-712 types')
  }
  const domain = typedValue('EIP712Domain', typedData.domain, types)
  const message = typedValue(primaryType, typedData.message, types)
  const digestHex = hashTypedData(typedData as unknown as Parameters<typeof hashTypedData>[0])
  return parseSigningSummary(
    {
      schema: 'evm.typed-data.v1',
      chainId,
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: { signer: address, primaryType, domain, message, digestHex }
    },
    { family: 'evm', chainId, operation: 'message' }
  )
}
