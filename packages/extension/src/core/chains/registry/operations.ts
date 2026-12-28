import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  isAdapterFamily,
  type AdapterFamily
} from '@/config/multichain-feature-flags'

const requiredMethods = {
  product: ['chains', 'assets'],
  address: ['getAddress', 'validateAddress'],
  evidence: ['validateTransactionHash'],
  read: ['balance'],
  rpc: ['attest'],
  transfer: ['forAccount', 'buildTransaction', 'estimateFee', 'sendTransaction'],
  signing: [],
  runtime: []
} as const

const signingMethods = ['signMessage', 'signTransaction', 'signTypedData', 'signPsbt'] as const
type Domain = keyof typeof requiredMethods
type Operation = (...args: never[]) => unknown
type SigningMethod = (typeof signingMethods)[number]
type Operations<Kind extends Domain> = Kind extends 'runtime'
  ? { readonly enabled: boolean }
  : Kind extends 'signing'
    ? { [Method in SigningMethod]: Record<Method, Operation> }[SigningMethod]
    : Record<(typeof requiredMethods)[Kind][number], Operation>

type Policy = typeof CHAIN_FAMILY_POLICY
type RequiredFamily<Kind extends Domain> = {
  [Family in AdapterFamily]: Kind extends 'signing'
    ? never
    : Kind extends 'runtime' | 'transfer'
      ? Policy[Family]['multichainSend'] extends true
        ? Family
        : never
      : Kind extends 'rpc'
        ? Policy[Family]['rpcProtocol'] extends null
          ? never
          : Family
        : Family
}[AdapterFamily]

type Registration<Kind extends Domain> = Partial<Record<AdapterFamily, Operations<Kind>>> &
  Record<RequiredFamily<Kind>, Operations<Kind>>

function required(kind: Domain, family: AdapterFamily) {
  const policy = CHAIN_FAMILY_POLICY[family]
  if (kind === 'signing') return false
  if (kind === 'transfer' || kind === 'runtime') return policy.multichainSend
  if (kind === 'rpc') return policy.rpcProtocol !== null
  return true
}

export function defineChainCapabilities<
  Kind extends Domain,
  const Table extends Registration<Kind>
>(kind: Kind, table: Table & Record<Exclude<keyof Table, AdapterFamily>, never>) {
  for (const key of Object.keys(table)) {
    if (!isAdapterFamily(key)) throw new Error(`Unknown ${kind} family: ${key}`)
  }
  return Object.freeze(
    Object.fromEntries(
      ADAPTER_FAMILIES.filter(
        family => required(kind, family) || Object.prototype.hasOwnProperty.call(table, family)
      ).map(family => {
        const operation = table[family]
        if (!Object.prototype.hasOwnProperty.call(table, family) || !operation) {
          throw new Error(`Missing ${family} ${kind} registration`)
        }
        if (typeof operation !== 'object' || 'family' in operation) {
          throw new Error(`Invalid ${family} ${kind} registration`)
        }
        const registered = { ...operation, family }
        if (kind === 'runtime' && typeof Reflect.get(registered, 'enabled') !== 'boolean') {
          throw new Error(`Invalid ${family} runtime policy`)
        }
        if (
          kind === 'signing' &&
          !signingMethods.some(method => typeof Reflect.get(registered, method) === 'function')
        ) {
          throw new Error(`Missing ${family} signing operation`)
        }
        for (const method of requiredMethods[kind]) {
          if (typeof Reflect.get(registered, method) !== 'function') {
            throw new Error(`Missing ${family} ${kind} operation: ${method}`)
          }
        }
        return [family, Object.freeze(registered)]
      })
    )
  ) as {
    readonly [Family in keyof Table]: Readonly<Table[Family] & { family: Family }>
  }
}
