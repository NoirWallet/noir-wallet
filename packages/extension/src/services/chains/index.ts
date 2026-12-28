import {
  CHAIN_FAMILY_POLICY,
  isAdapterFamily,
  type AdapterFamily
} from '@/config/multichain-feature-flags'
import { privateIdentityPolicy, type ExecutionMode } from '@/core/accounts/execution-identity'
import { addressAdapters } from '@/core/chains/registry/addresses'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  accountNetworksClient,
  getNetworkExecutionCapabilities,
  resolveProductionChains,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { attestChainRpc } from '@/services/account/rpc-adapters'
import { createChainReads } from './chain-reads'
import { transferAdapters } from './transfer-adapters'

type Transfers = typeof transferAdapters
export type AccountTransfer<Family extends keyof Transfers> = ReturnType<
  Transfers[Family]['forAccount']
>
type IntentTransfer<Family extends keyof Transfers> = Transfers[Family] extends {
  forIntent: (...args: never[]) => infer Intent
}
  ? Intent
  : never
type AccountOperation = 'forAccount' | 'forIntent' | 'buildTransaction' | 'sendTransaction'
type Adapters = {
  [Family in AdapterFamily]: {
    readonly family: Family
    readonly address: (typeof addressAdapters)[Family]
  } & (Family extends keyof Transfers
    ? { readonly transaction: Omit<Transfers[Family], AccountOperation> }
    : unknown)
}
export type ChainAdapter<Family extends AdapterFamily> = Adapters[Family]

interface ChainSelection {
  readonly chainId: string
  readonly family?: AdapterFamily
  readonly mode?: ExecutionMode
}

interface AccountSelection extends ChainSelection {
  readonly account: AccountNetworksView
}

interface AccountLookup extends ChainSelection {
  readonly accountId: string
  readonly walletId?: string
}

function transferFor(family: AdapterFamily) {
  return Object.prototype.hasOwnProperty.call(transferAdapters, family)
    ? transferAdapters[family as keyof Transfers]
    : undefined
}

function familyAdapter(family: AdapterFamily) {
  if (!isAdapterFamily(family)) throw new Error('Unsupported chain family')
  const provider = transferFor(family)
  if (!provider) return Object.freeze({ family, address: addressAdapters[family] })
  const { forAccount, forIntent, buildTransaction, sendTransaction, ...transaction } = {
    forIntent: undefined,
    ...provider
  }
  return Object.freeze({
    family,
    address: addressAdapters[family],
    transaction: Object.freeze(transaction)
  })
}

function bindAccount({
  chainId,
  account,
  mode = 'main',
  family: expectedFamily
}: AccountSelection) {
  const chain = resolveProductionChains().resolve(chainId)
  if (
    (expectedFamily && chain.family !== expectedFamily) ||
    (mode !== 'main' && mode !== 'private')
  )
    throw new Error('Invalid chain selection')
  const entry = account.networks.find(item => item.chain.id === chain.id)
  if (!entry || entry.chain.family !== chain.family || !isAdapterFamily(chain.family))
    throw new Error('Chain unavailable for this account')
  const { family } = chain
  const address = addressAdapters[family]
  const { walletId, accountId } = account
  const protocol = CHAIN_FAMILY_POLICY[family].rpcProtocol
  const execution = getNetworkExecutionCapabilities(account, chain.id, mode)
  const direct = mode === 'main' || privateIdentityPolicy(chain)?.transfer === 'direct'
  const provider = account.active && execution.transaction ? transferFor(family) : undefined
  const scope = {
    chainId: chain.id,
    keyDomainId: walletId,
    accountId,
    network: DEFAULT_NETWORK,
    mode,
    privateAddress: entry.privateExecutionAddress
  }
  const transaction = direct ? provider?.forAccount(scope) : undefined
  const intentTransaction =
    !direct && provider && 'forIntent' in provider ? provider.forIntent(scope) : undefined
  return Object.freeze({
    family,
    address: {
      getAddress: () => address.getAddress(entry, mode === 'main' ? 'public' : 'private'),
      validateAddress: (value: string, scheme?: string) =>
        address.validateAddress(value, chain, scheme)
    },
    network: {
      getNetworkInfo: () => chain,
      ...(protocol
        ? {
            validateRpc: (url: string, signal?: AbortSignal) =>
              attestChainRpc(chain.id, protocol, url, signal)
          }
        : {})
    },
    ...createChainReads({ chainId: chain.id, walletId, accountId, mode }),
    ...(intentTransaction ? { intentTransaction } : {}),
    ...(transaction ? { transaction } : {})
  })
}

async function resolveAccount({ accountId, walletId, ...selection }: AccountLookup) {
  const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
  const matches = catalog?.accounts.filter(
    account =>
      account.accountId === accountId && (walletId === undefined || account.walletId === walletId)
  )
  if (matches?.length !== 1) throw new Error('Unknown or ambiguous chain account')
  return bindAccount({ ...selection, account: matches[0] })
}

type BoundAdapter<Family extends AdapterFamily> = Omit<
  ReturnType<typeof bindAccount>,
  'family' | 'transaction' | 'intentTransaction'
> & {
  readonly family: Family
  readonly transaction?: Family extends keyof Transfers ? AccountTransfer<Family> : never
  readonly intentTransaction?: Family extends keyof Transfers ? IntentTransfer<Family> : never
}

export function getChainAdapter<Family extends AdapterFamily>(family: Family): ChainAdapter<Family>
export function getChainAdapter<Family extends AdapterFamily>(
  selection: AccountSelection & { family: Family }
): BoundAdapter<Family>
export function getChainAdapter<Family extends AdapterFamily>(
  selection: AccountLookup & { family: Family }
): Promise<BoundAdapter<Family>>
export function getChainAdapter(selection: AccountSelection): ReturnType<typeof bindAccount>
export function getChainAdapter(selection: AccountLookup): ReturnType<typeof resolveAccount>
export function getChainAdapter(
  selection: AdapterFamily | AccountSelection | AccountLookup
): unknown {
  if (typeof selection === 'string') return familyAdapter(selection)
  return 'account' in selection ? bindAccount(selection) : resolveAccount(selection)
}

export function requireAccountTransfer<Family extends keyof Transfers>(
  family: Family,
  chainId: string,
  account: AccountNetworksView | null | undefined,
  mode: ExecutionMode = 'main'
) {
  const adapter = account && getChainAdapter({ family, chainId, account, mode })
  if (!adapter?.transaction) throw new Error('Transfer unavailable for this account and network')
  return adapter.transaction
}
