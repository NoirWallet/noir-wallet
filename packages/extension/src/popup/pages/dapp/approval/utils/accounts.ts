import type { ZcashProviderAddresses } from '@/types/wallet'
import type {
  MultichainConnectionScope as MultichainScopeOption,
  MultichainConnectionAccountOption
} from '@/services/dapp/dapp-connection-presentation'

export interface BatchAccountOption {
  id: string
  label: string
  required: boolean
  addresses: ZcashProviderAddresses
}

export interface ChainAccountOption {
  id: string
  label: string
  address: string
  required?: boolean
}

export function readPreselectedIds(data: Record<string, unknown>): string[] {
  return Array.isArray(data.preselectedIds)
    ? data.preselectedIds.filter((id): id is string => typeof id === 'string')
    : []
}

export function readScopeSelections(data: Record<string, unknown>): Record<string, string[]> {
  const scopeSelections: Record<string, string[]> = Object.create(null)
  if (!Array.isArray(data.scopes)) return scopeSelections
  for (const scope of data.scopes) {
    if (
      typeof scope === 'object' &&
      scope !== null &&
      typeof Reflect.get(scope, 'chainId') === 'string' &&
      Array.isArray(Reflect.get(scope, 'preselectedIds'))
    ) {
      scopeSelections[Reflect.get(scope, 'chainId')] = Reflect.get(scope, 'preselectedIds').filter(
        (id: unknown): id is string => typeof id === 'string'
      )
    }
  }
  return scopeSelections
}

export function parseChainAccountOptions(value: unknown): ChainAccountOption[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item: unknown): item is ChainAccountOption =>
      typeof item === 'object' &&
      item !== null &&
      typeof Reflect.get(item, 'id') === 'string' &&
      typeof Reflect.get(item, 'label') === 'string' &&
      typeof Reflect.get(item, 'address') === 'string'
  )
}

export function parseBatchAccountOptions(value: unknown): BatchAccountOption[] {
  return Array.isArray(value) ? (value as BatchAccountOption[]) : []
}

export function parseMultichainScopes(value: unknown): MultichainScopeOption[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (scope: unknown): scope is MultichainScopeOption =>
      typeof scope === 'object' &&
      scope !== null &&
      typeof Reflect.get(scope, 'chainId') === 'string' &&
      typeof Reflect.get(scope, 'chainName') === 'string' &&
      typeof Reflect.get(scope, 'iconChain') === 'string' &&
      Array.isArray(Reflect.get(scope, 'accounts')) &&
      Array.isArray(Reflect.get(scope, 'preselectedIds'))
  )
}

export function isRequiredAccountOption(accounts: unknown, id: string): boolean {
  const option = Array.isArray(accounts)
    ? accounts.find((item: unknown) =>
        typeof item === 'object' && item !== null ? Reflect.get(item, 'id') === id : false
      )
    : undefined
  return Boolean(option && Reflect.get(option, 'required') === true)
}

export function toggleScopeAccount(
  { chainId }: MultichainScopeOption,
  { id, required }: MultichainConnectionAccountOption,
  previous: Record<string, string[]>
): Record<string, string[]> {
  if (required) return previous
  const selected = previous[chainId] ?? []
  return {
    ...previous,
    [chainId]: selected.includes(id)
      ? selected.filter(selectedId => selectedId !== id)
      : [...selected, id]
  }
}

export function readLabeledNetwork(
  value: unknown
): { readonly label: string; readonly icon: string } | null {
  if (typeof value !== 'object' || value === null) return null
  const label = Reflect.get(value, 'label')
  const icon = Reflect.get(value, 'icon')
  return typeof label === 'string' && typeof icon === 'string' ? { label, icon } : null
}
