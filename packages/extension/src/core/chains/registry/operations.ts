import {
  ADAPTER_FAMILIES,
  isAdapterFamily,
  type AdapterFamily
} from '@/config/multichain-feature-flags'

const requiredMethods = {
  product: ['chains', 'assets'],
  address: ['getAddress', 'validateAddress'],
  read: ['balance'],
  rpc: ['attest'],
  transfer: ['buildTransaction', 'estimateFee', 'sendTransaction'],
  signing: ['signMessage'],
  runtime: ['mount']
} as const

type Domain = keyof typeof requiredMethods
type Operations<Kind extends Domain> = Record<
  (typeof requiredMethods)[Kind][number],
  (...args: never[]) => unknown
>

type Registered<Family, Entry> = Entry extends null ? null : Readonly<Entry & { family: Family }>

export function defineChainCapabilities<
  Kind extends Domain,
  const Table extends Record<AdapterFamily, Operations<Kind> | null>
>(kind: Kind, table: Table & Record<Exclude<keyof Table, AdapterFamily>, never>) {
  for (const key of Object.keys(table)) {
    if (!isAdapterFamily(key)) throw new Error(`Unknown ${kind} family: ${key}`)
  }
  return Object.freeze(
    Object.fromEntries(
      ADAPTER_FAMILIES.map(family => {
        const operation = table[family]
        if (!Object.prototype.hasOwnProperty.call(table, family)) {
          throw new Error(`Missing ${family} ${kind} registration`)
        }
        if (operation === null) return [family, null]
        if (!operation || 'family' in operation) {
          throw new Error(`Invalid ${family} ${kind} registration`)
        }
        const registered = { ...operation, family }
        for (const method of requiredMethods[kind]) {
          if (typeof Reflect.get(registered, method) !== 'function') {
            throw new Error(`Missing ${family} ${kind} operation: ${method}`)
          }
        }
        return [family, Object.freeze(registered)]
      })
    )
  ) as {
    readonly [Family in AdapterFamily]: Registered<Family, Table[Family]>
  }
}
