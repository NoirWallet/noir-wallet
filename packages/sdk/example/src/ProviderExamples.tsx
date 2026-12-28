import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Coins,
  Database,
  LogOut,
  Play,
  Plus,
  Wallet
} from 'lucide-react'
import {
  addEvmNetwork,
  detectBitcoinProvider,
  detectEvmProvider,
  detectNearProvider,
  detectSolanaProvider,
  getNoirWallet,
  switchEvmChain,
  type BitcoinBalance,
  type BitcoinChainInfo,
  type BitcoinNetwork,
  type BitcoinProvider,
  type Caip25Session,
  type EvmProvider,
  type NearBroadcastResult,
  type NearChainId,
  type NearProvider,
  type SolanaProvider
} from '@noir-wallet/sdk'
import {
  encodeFunctionData,
  formatEther as formatEtherAmount,
  isAddress,
  parseEther as parseEtherAmount
} from 'viem'
import testContractDeployments from './evm-test-contracts.json'
import {
  getEvmNetworkExample,
  getEvmNetworkExamples,
  getExampleChainIconUrl,
  parseEvmNetworkChainId,
  parseEvmNetworkRequest,
  type EvmNetworkExample
} from './evm-network-catalog'
import {
  buildExampleMultichainSessionRequest,
  sessionReadLabel,
  sessionResultSummary
} from './multichain-session-request'

const NOIR_TEST_BENCH_ABI = [
  {
    type: 'function',
    name: 'setValue',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'nextValue', type: 'uint256' }],
    outputs: []
  },
  {
    type: 'function',
    name: 'increment',
    stateMutability: 'nonpayable',
    inputs: [],
    outputs: []
  },
  {
    type: 'function',
    name: 'deposit',
    stateMutability: 'payable',
    inputs: [],
    outputs: []
  },
  {
    type: 'function',
    name: 'alwaysRevert',
    stateMutability: 'pure',
    inputs: [],
    outputs: []
  }
] as const

const TEST_BENCH_DEPLOYMENTS = testContractDeployments as Readonly<
  Record<string, { readonly NoirTestBench?: string }>
>

export type ExampleProviderId = 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near'

export interface ExampleNavigationProps {
  active: ExampleProviderId
  onChange: (provider: ExampleProviderId) => void
  networkMode: EvmNetworkExample['mode']
  onNetworkModeChange: (mode: EvmNetworkExample['mode']) => void
  selectedEvmNetwork: EvmNetworkExample
  evmSelectionVersion: number
  evmChainId?: string
  onSelectEvmNetwork: (network: EvmNetworkExample) => void
  onSyncEvmNetwork: (network: EvmNetworkExample) => void
}

function ExampleChainIcon({
  iconUrl,
  label,
  className
}: {
  iconUrl: string
  label: string
  className: string
}) {
  return (
    <span className={`${className} example-chain-icon`} aria-hidden="true">
      <span>{label.slice(0, 1)}</span>
      <img
        key={iconUrl}
        src={iconUrl}
        alt=""
        onLoad={event => {
          event.currentTarget.style.visibility = 'visible'
        }}
      />
    </span>
  )
}

function MultichainSessionBar({
  networkMode,
  selectedEvmNetwork,
  evmChainId
}: Pick<ExampleNavigationProps, 'networkMode' | 'selectedEvmNetwork' | 'evmChainId'>) {
  const [session, setSession] = useState<Caip25Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [result, setResult] = useState<{ summary: string; json: string } | null>(null)
  const [showData, setShowData] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('getTokenList')
  const revision = useRef(0)
  const wallet = getNoirWallet()
  const multichain = wallet?.multichain
  useEffect(() => {
    if (!multichain) return
    const initial = revision.current
    const handleSessionChanged = (next: Caip25Session | null) => {
      revision.current++
      setResult(null)
      setNotice('')
      setSessionError(null)
      setSession(next && Object.keys(next.scopes).length > 0 ? next : null)
    }
    multichain.on('wallet_sessionChanged', handleSessionChanged)
    void multichain
      .getSession()
      .then(next => {
        if (initial === revision.current) handleSessionChanged(next)
      })
      .catch(error => {
        if (initial === revision.current) setSessionError(formatError(error))
      })
    return () => {
      revision.current++
      multichain.removeListener('wallet_sessionChanged', handleSessionChanged)
    }
  }, [multichain])

  const reads = Object.entries(session?.scopes ?? {}).flatMap(([scope, grant]) =>
    grant.methods
      .filter(method =>
        ['eth_chainId', 'eth_accounts', 'zcash_getAccounts', 'getAccounts'].includes(method)
      )
      .map(method => ({ scope, request: { method } }))
  )
  const selected = reads.find(({ scope, request }) => `${scope}/${request.method}` === query)
  const canListTokens = typeof multichain?.getTokenList === 'function'
  const currentQuery =
    selected || (query === 'getTokenList' && canListTokens) ? query : 'getSession'

  const run = async (
    action: 'connect' | 'revoke' | 'openNetworkManager' | 'openTokenManager' | 'query'
  ) => {
    if (!multichain || !wallet || sessionLoading) return
    const current = ++revision.current
    setSessionLoading(true)
    setSessionError(null)
    setNotice('')
    setResult(null)
    try {
      if (action === 'connect') {
        const next = await multichain.createSession(
          buildExampleMultichainSessionRequest(
            wallet,
            networkMode,
            evmChainId && !getEvmNetworkExample(evmChainId)
              ? evmChainId
              : selectedEvmNetwork.request.chainId
          )
        )
        if (current === revision.current) setSession(next)
      } else if (action === 'revoke') {
        await multichain.revokeSession()
        if (current === revision.current) setSession(null)
      } else if (action === 'query') {
        const response = selected
          ? await multichain.invokeMethod(selected)
          : currentQuery === 'getTokenList'
            ? await multichain.getTokenList()
            : await multichain.getSession()
        if (current === revision.current) {
          const summary = sessionResultSummary(selected?.request.method ?? currentQuery, response)
          setResult({ summary, json: JSON.stringify(response, null, 2) })
        }
      } else {
        if (action === 'openNetworkManager') await multichain.openNetworkManager()
        else await multichain.openTokenManager()
        if (current === revision.current) {
          setNotice(
            action === 'openNetworkManager' ? 'Add Networks opened' : 'Token Manager opened'
          )
        }
      }
    } catch (error) {
      if (current === revision.current) setSessionError(formatError(error))
    } finally {
      setSessionLoading(false)
    }
  }

  const count = Object.keys(session?.scopes ?? {}).length
  return (
    <section className="multichain-session-bar" aria-label="Wallet connection">
      <div className="session-summary">
        <Wallet size={19} aria-hidden="true" />
        <strong>
          {session
            ? `${count} ${count === 1 ? 'network' : 'networks'} connected`
            : multichain
              ? 'Wallet not connected'
              : 'Noir Wallet not detected'}
        </strong>
      </div>
      {session && multichain ? (
        <>
          <div className="provider-actions">
            {typeof multichain.openNetworkManager === 'function' && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                title="multichain.openNetworkManager()"
                disabled={sessionLoading}
                onClick={() => void run('openNetworkManager')}
              >
                <Plus size={16} aria-hidden="true" /> Add Networks
              </button>
            )}
            {typeof multichain.openTokenManager === 'function' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title="multichain.openTokenManager()"
                disabled={sessionLoading}
                onClick={() => void run('openTokenManager')}
              >
                <Coins size={16} aria-hidden="true" /> Manage Tokens
              </button>
            )}
            <button
              className="btn btn-secondary btn-sm"
              aria-expanded={showData}
              onClick={() => setShowData(!showData)}
            >
              <Database size={15} aria-hidden="true" /> Wallet data{' '}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              title="Disconnect all networks"
              disabled={sessionLoading}
              onClick={() => void run('revoke')}
            >
              <LogOut size={15} aria-hidden="true" /> Disconnect all
            </button>
          </div>
          {showData && (
            <div className="session-query">
              <select
                className="input input-sm"
                aria-label="Session query"
                value={currentQuery}
                disabled={sessionLoading}
                onChange={event => {
                  setQuery(event.target.value)
                  setResult(null)
                  setNotice('')
                  setSessionError(null)
                }}
              >
                <option value="getSession">Connected networks and permissions</option>
                {canListTokens && <option value="getTokenList">Token list</option>}
                {reads.map(({ scope, request }) => (
                  <option key={`${scope}/${request.method}`} value={`${scope}/${request.method}`}>
                    {sessionReadLabel(scope, request.method)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title={selected ? `invokeMethod · ${currentQuery}` : `multichain.${currentQuery}()`}
                disabled={sessionLoading}
                onClick={() => void run('query')}
              >
                <Play size={14} aria-hidden="true" /> Run query
              </button>
              {result && (
                <details className="session-response">
                  <summary>{result.summary} · View JSON</summary>
                  <div className="label">
                    {selected ? `invokeMethod · ${currentQuery}` : `${currentQuery}()`}
                  </div>
                  <pre className="result-code">{result.json}</pre>
                </details>
              )}
            </div>
          )}
        </>
      ) : (
        multichain && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            title="multichain.createSession()"
            disabled={sessionLoading}
            onClick={() => void run('connect')}
          >
            {sessionLoading ? 'Connecting…' : 'Connect all networks'}
          </button>
        )
      )}
      {sessionError && (
        <span className="multichain-session-error" role="alert">
          {sessionError}
        </span>
      )}
      {notice && <span role="status">{notice}</span>}
    </section>
  )
}

function ProviderSwitcher({
  active,
  onChange,
  networkMode,
  onNetworkModeChange,
  selectedEvmNetwork,
  onSelectEvmNetwork,
  evmChainId
}: ExampleNavigationProps) {
  const options = [
    {
      id: 'zcash' as const,
      label: 'Zcash',
      iconUrl: getExampleChainIconUrl('zcash')
    },
    ...getEvmNetworkExamples(networkMode).map(network => ({
      id: 'evm' as const,
      label: network.label,
      iconUrl: network.iconUrl,
      network
    })),
    { id: 'bitcoin' as const, label: 'Bitcoin', iconUrl: getExampleChainIconUrl('bitcoin') },
    {
      id: 'solana' as const,
      label: networkMode === 'mainnet' ? 'Solana' : 'Solana Devnet',
      iconUrl: getExampleChainIconUrl('solana')
    },
    {
      id: 'near' as const,
      label: networkMode === 'mainnet' ? 'NEAR' : 'NEAR Testnet',
      iconUrl: getExampleChainIconUrl('near')
    },
    ...(evmChainId && !getEvmNetworkExample(evmChainId)
      ? [
          {
            id: 'evm' as const,
            label: `Custom EVM (${evmChainId})`,
            iconUrl: getExampleChainIconUrl('custom-evm'),
            network: undefined
          }
        ]
      : [])
  ]
  type Option = (typeof options)[number]
  const keyOf = (option: Option) =>
    option.id === 'evm' ? (option.network?.request.chainId ?? evmChainId) : option.id
  const selected = active === 'evm' ? evmChainId || selectedEvmNetwork.request.chainId : active
  const choose = (option: Option) => {
    if (option.id === 'evm' && option.network) onSelectEvmNetwork(option.network)
    onChange(option.id)
  }
  return (
    <nav className="provider-network-nav" aria-label="Networks">
      <h2>Networks</h2>
      <div className="network-mode-tabs" aria-label="Example network mode">
        {(['mainnet', 'testnet'] as const).map(mode => (
          <button
            key={mode}
            type="button"
            aria-pressed={networkMode === mode}
            onClick={() => onNetworkModeChange(mode)}
          >
            {mode === 'mainnet' ? 'Mainnet' : 'Testnet'}
          </button>
        ))}
      </div>
      <select
        className="input network-select"
        aria-label="Network"
        value={selected}
        onChange={event => {
          const next = options.find(option => keyOf(option) === event.target.value)
          if (next) choose(next)
        }}
      >
        {options.map(option => (
          <option key={keyOf(option)} value={keyOf(option)}>
            {option.label}
          </option>
        ))}
      </select>
      <div className="provider-network-grid">
        {options.map(option => (
          <button
            key={keyOf(option)}
            type="button"
            className="provider-network-button"
            aria-pressed={selected === keyOf(option)}
            onClick={() => choose(option)}
          >
            <ExampleChainIcon
              className="provider-network-icon-frame"
              iconUrl={option.iconUrl}
              label={option.label}
            />
            <span>{option.label}</span>
            {selected === keyOf(option) && <ChevronRight size={16} aria-hidden="true" />}
          </button>
        ))}
      </div>
    </nav>
  )
}

export function ExampleLayout({
  navigation,
  available,
  connected,
  label,
  iconUrl,
  actions,
  children
}: {
  navigation: ExampleNavigationProps
  available: boolean
  connected: boolean
  label: string
  iconUrl: string
  actions: ReactNode
  children: ReactNode
}) {
  return (
    <div className="app">
      <header className="header">
        <div className="header-content">
          <a href={import.meta.env.BASE_URL} className="logo-link">
            <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" className="logo-img" />
            <span>
              Noir <span className="logo-wallet">Wallet</span>
            </span>
          </a>
          <h1>SDK Playground</h1>
        </div>
      </header>
      <main className="main">
        <MultichainSessionBar {...navigation} />
        <div className="workspace">
          <ProviderSwitcher {...navigation} />
          <div className="network-workspace">
            <div className="provider-summary">
              <div className="provider-summary-copy">
                <ExampleChainIcon className="provider-hero-icon" iconUrl={iconUrl} label={label} />
                <div>
                  <h2>{label}</h2>
                  <span className={`status-badge ${connected ? 'connected' : ''}`}>
                    {!available ? 'Unavailable' : connected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
              </div>
              {available && actions && <div className="provider-actions">{actions}</div>}
            </div>
            {children}
          </div>
        </div>
      </main>
    </div>
  )
}

export function formatError(error: unknown): string {
  if (!(error instanceof Error) || !error.message) return 'The wallet request failed.'
  return 'code' in error && typeof error.code === 'number'
    ? `${error.code}: ${error.message}`
    : error.message
}

function utf8ToHex(value: string): string {
  return `0x${Array.from(new TextEncoder().encode(value), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('')}`
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0))
}

function bytesToBase64(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function parseEther(value: string): string {
  const normalized = value.trim()
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(normalized)) {
    throw new Error('ETH amount must be a non-negative decimal with at most 18 decimal places.')
  }
  const wei = parseEtherAmount(normalized)
  if (wei <= 0n) throw new Error('ETH amount must be greater than zero.')
  return `0x${wei.toString(16)}`
}

function formatEther(hexWei: string): string {
  if (!/^0x[0-9a-f]+$/i.test(hexWei)) return hexWei
  return formatEtherAmount(BigInt(hexWei))
}

const NEAR_YOCTO_SCALE = 10n ** 24n
const NEAR_EXAMPLE_RPC: Record<NearChainId, string> = {
  'near:mainnet': 'https://free.rpc.fastnear.com',
  'near:testnet': 'https://rpc.testnet.near.org'
}

function isNearChainId(value: string): value is NearChainId {
  return value === 'near:mainnet' || value === 'near:testnet'
}

function formatNear(yocto: string): string {
  if (!/^(?:0|[1-9]\d*)$/.test(yocto)) return ''
  const value = BigInt(yocto)
  const whole = value / NEAR_YOCTO_SCALE
  const fraction = (value % NEAR_YOCTO_SCALE).toString().padStart(24, '0').replace(/0+$/, '')
  return fraction.length > 0 ? `${whole.toString()}.${fraction}` : whole.toString()
}

function parseNearAmount(value: string): string {
  const normalized = value.trim()
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,24})?$/.test(normalized)) {
    throw new Error('NEAR amount must be a non-negative decimal with at most 24 decimal places.')
  }
  const [whole, fraction = ''] = normalized.split('.')
  const yocto = BigInt(whole) * NEAR_YOCTO_SCALE + BigInt(fraction.padEnd(24, '0'))
  if (yocto <= 0n) throw new Error('NEAR amount must be greater than zero.')
  return yocto.toString()
}

function readNearTransactionHash(value: NearBroadcastResult): string {
  const hash = value.transaction?.hash
  return typeof hash === 'string' ? hash : ''
}

async function readNearNativeBalance(chainId: NearChainId, accountId: string): Promise<string> {
  const response = await fetch(NEAR_EXAMPLE_RPC[chainId], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'near-balance',
      method: 'query',
      params: {
        request_type: 'view_account',
        finality: 'final',
        account_id: accountId
      }
    })
  })
  if (!response.ok) return ''
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== 'object') return ''
  const result = Reflect.get(payload, 'result')
  if (!result || typeof result !== 'object') return ''
  const amount = Reflect.get(result, 'amount')
  return typeof amount === 'string' ? formatNear(amount) : ''
}

function Result({ label, value }: { label: string; value: string }) {
  return (
    <div className="result-item">
      <span className="label">{label}</span>
      <code className="result-code">{value}</code>
    </div>
  )
}

function AuthorizedAccountsExample({
  accounts,
  busy,
  onReview
}: {
  accounts: readonly string[]
  busy: boolean
  onReview: () => void
}) {
  return (
    <section className="card card-compact">
      <h2>Batch account authorization</h2>
      <p className="card-hint">
        The current account is selected by default. Review the connection to authorize more wallets
        for this site.
      </p>
      {accounts.length === 0 ? (
        <p className="field-help">No accounts authorized.</p>
      ) : (
        <div className="batch-list">
          {accounts.map((address, index) => (
            <div className="batch-item" key={address}>
              <div className="batch-item-header">
                <span className="batch-label">
                  {index === 0 ? 'Current account' : `Account ${index + 1}`}
                </span>
              </div>
              <code className="result-code">{address}</code>
            </div>
          ))}
        </div>
      )}
      <button className="btn btn-secondary btn-full" disabled={busy} onClick={onReview}>
        Review authorized accounts
      </button>
    </section>
  )
}

export function EvmExample({ navigation }: { navigation: ExampleNavigationProps }) {
  const [provider, setProvider] = useState<EvmProvider | null>(
    () => getNoirWallet()?.ethereum ?? null
  )
  const [chainId, setChainId] = useState('')
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<readonly string[]>([])
  const [balance, setBalance] = useState('')
  const [recipient, setRecipient] = useState('')
  const [amount, setAmount] = useState('')
  const [message, setMessage] = useState('Hello Noir Wallet')
  const [contractAddress, setContractAddress] = useState('')
  const [contractValue, setContractValue] = useState('42')
  const [contractDeposit, setContractDeposit] = useState('0.0001')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [networkReady, setNetworkReady] = useState(false)
  const [networkRequest, setNetworkRequest] = useState(() =>
    JSON.stringify(navigation.selectedEvmNetwork.request, null, 2)
  )

  useEffect(() => {
    setNetworkRequest(JSON.stringify(navigation.selectedEvmNetwork.request, null, 2))
  }, [navigation.selectedEvmNetwork])
  const initialSelectionVersion = useRef(navigation.evmSelectionVersion)

  useEffect(() => {
    if (provider) return
    const controller = new AbortController()
    detectEvmProvider({ timeoutMs: 3000, signal: controller.signal })
      .then(setProvider)
      .catch(discoveryError => {
        if ((discoveryError as Error).name !== 'AbortError') setError(formatError(discoveryError))
      })
    return () => controller.abort()
  }, [provider])

  const refresh = useCallback(
    async (current: EvmProvider, syncNavigation = false) => {
      const [nextChainId, accounts] = await Promise.all([
        current.request<string>({ method: 'eth_chainId' }),
        current.request<readonly string[]>({ method: 'eth_accounts' })
      ])
      if (syncNavigation) {
        const selected = getEvmNetworkExample(nextChainId)
        if (selected) navigation.onSyncEvmNetwork(selected)
      }
      const nextAccount = accounts[0] ?? ''
      setAccounts(accounts)
      setChainId(nextChainId)
      setAccount(nextAccount)
      setNetworkReady(true)
      setContractAddress(value => {
        const preset = TEST_BENCH_DEPLOYMENTS[BigInt(nextChainId).toString()]?.NoirTestBench
        return preset ?? value
      })
      setBalance(
        nextAccount
          ? formatEther(
              await current.request<string>({
                method: 'eth_getBalance',
                params: [nextAccount, 'latest']
              })
            )
          : ''
      )
    },
    [navigation.onSyncEvmNetwork]
  )

  useEffect(() => {
    if (!provider) return
    const onAccountsChanged = (value: unknown) => {
      const accounts = Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
      setAccount(accounts[0] ?? '')
      setAccounts(accounts)
      void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    }
    const onChainChanged = (value: unknown) => {
      if (typeof value === 'string') setChainId(value)
      void refresh(provider, true).catch(refreshError => setError(formatError(refreshError)))
    }
    const onSessionChanged = () => {
      void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    }
    const multichain = getNoirWallet()?.multichain
    provider.on('accountsChanged', onAccountsChanged)
    provider.on('chainChanged', onChainChanged)
    multichain?.on('wallet_sessionChanged', onSessionChanged)
    void refresh(provider, initialSelectionVersion.current === 0).catch(refreshError =>
      setError(formatError(refreshError))
    )
    return () => {
      provider.removeListener('accountsChanged', onAccountsChanged)
      provider.removeListener('chainChanged', onChainChanged)
      multichain?.removeListener('wallet_sessionChanged', onSessionChanged)
    }
  }, [provider, refresh])

  const run = async (operation: () => Promise<string | void>) => {
    setBusy(true)
    setError('')
    setResult('')
    try {
      const nextResult = await operation()
      if (nextResult) setResult(nextResult)
      if (provider) await refresh(provider)
    } catch (operationError) {
      setError(formatError(operationError))
    } finally {
      setBusy(false)
    }
  }

  const lastHandledSelectionVersion = useRef(0)
  useEffect(() => {
    const selectionVersion = navigation.evmSelectionVersion
    if (
      !provider ||
      !networkReady ||
      !chainId ||
      selectionVersion === 0 ||
      selectionVersion === lastHandledSelectionVersion.current
    ) {
      return
    }
    lastHandledSelectionVersion.current = selectionVersion
    const targetChainId = navigation.selectedEvmNetwork.request.chainId
    if (chainId === targetChainId) return
    void run(async () => {
      try {
        await switchEvmChain(provider, targetChainId)
      } catch (switchError) {
        const active = getEvmNetworkExample(chainId)
        if (active) navigation.onSyncEvmNetwork(active)
        throw switchError
      }
      return `Switched to ${navigation.selectedEvmNetwork.label}`
    })
  }, [
    chainId,
    navigation.evmSelectionVersion,
    navigation.selectedEvmNetwork,
    networkReady,
    provider
  ])

  const connect = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet EVM provider is unavailable.')
      const accounts = await provider.request<readonly string[]>({ method: 'eth_requestAccounts' })
      if (!accounts[0]) throw new Error('No EVM account was authorized.')
      return `Connected ${accounts[0]}`
    })

  const disconnect = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet EVM provider is unavailable.')
      await provider.request({
        method: 'wallet_revokePermissions',
        params: [{ eth_accounts: {} }]
      })
      return 'EVM permission revoked.'
    })

  const reviewAccounts = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet EVM provider is unavailable.')
      await provider.request({
        method: 'wallet_requestPermissions',
        params: [{ eth_accounts: {} }]
      })
      return 'EVM account authorization updated.'
    })

  const sendTransaction = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || !account) throw new Error('Connect an EVM account first.')
      const transactionHash = await provider.request<string>({
        method: 'eth_sendTransaction',
        params: [{ from: account, to: recipient.trim(), value: parseEther(amount) }]
      })
      return `Transaction: ${transactionHash}`
    })
  }

  const signMessage = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || !account) throw new Error('Connect an EVM account first.')
      const signature = await provider.request<string>({
        method: 'personal_sign',
        params: [utf8ToHex(message), account]
      })
      return `Personal signature: ${signature}`
    })
  }

  const signTypedData = () =>
    run(async () => {
      if (!provider || !account || !chainId) throw new Error('Connect an EVM account first.')
      const payload = JSON.stringify({
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
            { name: 'verifyingContract', type: 'address' }
          ],
          Message: [{ name: 'contents', type: 'string' }]
        },
        primaryType: 'Message',
        domain: {
          name: 'Noir Wallet SDK Example',
          version: '1',
          chainId: Number(BigInt(chainId)),
          verifyingContract: account
        },
        message: { contents: message }
      })
      const signature = await provider.request<string>({
        method: 'eth_signTypedData_v4',
        params: [account, payload]
      })
      return `Typed-data signature: ${signature}`
    })

  const addNetwork = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet EVM provider is unavailable.')
      const network = parseEvmNetworkRequest(networkRequest)
      await addEvmNetwork(provider, network)
      return `${network.chainName} is available in Noir Wallet.`
    })

  const switchNetwork = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet EVM provider is unavailable.')
      const requestedChainId = parseEvmNetworkChainId(networkRequest)
      lastHandledSelectionVersion.current = navigation.evmSelectionVersion
      await switchEvmChain(provider, requestedChainId)
      return `Switched to ${requestedChainId}.`
    })

  const callTestBench = (functionName: 'increment' | 'setValue' | 'deposit' | 'alwaysRevert') =>
    run(async () => {
      if (!provider || !account) throw new Error('Connect an EVM account first.')
      const target = contractAddress.trim()
      if (!isAddress(target)) throw new Error('Enter a valid NoirTestBench contract address.')
      if (!/^\d+$/.test(contractValue)) throw new Error('Test value must be an unsigned integer.')
      const data = encodeFunctionData({
        abi: NOIR_TEST_BENCH_ABI,
        functionName,
        ...(functionName === 'setValue' ? { args: [BigInt(contractValue)] } : {})
      })
      const transactionHash = await provider.request<string>({
        method: 'eth_sendTransaction',
        params: [
          {
            from: account,
            to: target,
            value: functionName === 'deposit' ? parseEther(contractDeposit) : '0x0',
            data
          }
        ]
      })
      return `${functionName} transaction: ${transactionHash}`
    })

  const activeNetwork = getEvmNetworkExample(chainId)
  const networkLabel =
    activeNetwork?.label ??
    (chainId ? `Custom EVM (${chainId})` : navigation.selectedEvmNetwork.label)
  const networkIconUrl =
    activeNetwork?.iconUrl ??
    (chainId ? getExampleChainIconUrl('custom-evm') : navigation.selectedEvmNetwork.iconUrl)

  return (
    <ExampleLayout
      navigation={{ ...navigation, evmChainId: chainId }}
      available={provider !== null}
      connected={account !== ''}
      label={networkLabel}
      iconUrl={networkIconUrl}
      actions={
        <>
          <button
            className="btn btn-primary"
            onClick={() => void connect()}
            disabled={!provider || busy}
          >
            {account ? 'Reconnect EVM' : 'Connect EVM'}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => void disconnect()}
            disabled={!account || busy}
          >
            Disconnect
          </button>
        </>
      }
    >
      {!provider && <div className="message warning">EVM provider is not enabled.</div>}
      <div className="tab-panel grid-2">
        <section className="card card-compact">
          <h2>Account &amp; network</h2>
          <Result label="Chain ID" value={chainId || 'Unavailable'} />
          <Result label="Address" value={account || 'Not connected'} />
          <Result
            label="Native balance"
            value={balance ? `${balance} native units` : 'Unavailable'}
          />
          <details className="network-method-example">
            <summary>Add or switch network</summary>
            <label className="label" htmlFor="evm-network-request">
              EIP-3085 parameters
            </label>
            <textarea
              id="evm-network-request"
              className="input textarea"
              rows={10}
              value={networkRequest}
              onChange={event => setNetworkRequest(event.target.value)}
              spellCheck={false}
            />
            <div className="provider-actions compact-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void addNetwork()}
                disabled={!provider || busy}
              >
                Add network
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void switchNetwork()}
                disabled={!provider || busy}
              >
                Switch network
              </button>
            </div>
          </details>
        </section>
        <AuthorizedAccountsExample
          accounts={accounts}
          busy={busy}
          onReview={() => void reviewAccounts()}
        />
        <section className="card card-compact">
          <h2>Send native asset</h2>
          <form className="form-stack" onSubmit={sendTransaction}>
            <label className="label" htmlFor="evm-recipient">
              Recipient
            </label>
            <input
              id="evm-recipient"
              className="input input-sm"
              value={recipient}
              onChange={event => setRecipient(event.target.value)}
              placeholder="0x…"
              required
            />
            <label className="label" htmlFor="evm-amount">
              Amount (native token)
            </label>
            <input
              id="evm-amount"
              className="input input-sm"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              placeholder="0.001"
              inputMode="decimal"
              required
            />
            <button className="btn btn-primary btn-full" disabled={!account || busy}>
              Send transaction
            </button>
          </form>
        </section>
        <section className="card card-compact grid-span-2">
          <h2>Smart contract testing</h2>
          <p className="card-hint">
            Exercises arbitrary calldata, payable value, simulation rejection, approval, signing,
            broadcast, and Activity through the real EIP-1193 provider.
          </p>
          <div className="form-stack">
            <label className="label" htmlFor="evm-contract-address">
              NoirTestBench address
            </label>
            <input
              id="evm-contract-address"
              className="input input-sm"
              value={contractAddress}
              onChange={event => setContractAddress(event.target.value)}
              placeholder="0x…"
            />
            <div className="contract-fields">
              <div className="form-group">
                <label className="label" htmlFor="evm-contract-value">
                  setValue argument
                </label>
                <input
                  id="evm-contract-value"
                  className="input input-sm"
                  value={contractValue}
                  onChange={event => setContractValue(event.target.value)}
                  inputMode="numeric"
                />
              </div>
              <div className="form-group">
                <label className="label" htmlFor="evm-contract-deposit">
                  Deposit amount
                </label>
                <input
                  id="evm-contract-deposit"
                  className="input input-sm"
                  value={contractDeposit}
                  onChange={event => setContractDeposit(event.target.value)}
                  inputMode="decimal"
                />
              </div>
            </div>
            <div className="contract-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void callTestBench('increment')}
                disabled={!account || busy}
              >
                Increment
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void callTestBench('setValue')}
                disabled={!account || busy}
              >
                Set value
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void callTestBench('deposit')}
                disabled={!account || busy}
              >
                Payable deposit
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void callTestBench('alwaysRevert')}
                disabled={!account || busy}
              >
                Verify revert block
              </button>
            </div>
          </div>
        </section>
        <section className="card card-compact grid-span-2">
          <h2>Sign messages</h2>
          <form className="form-stack" onSubmit={signMessage}>
            <label className="label" htmlFor="evm-message">
              Message
            </label>
            <textarea
              id="evm-message"
              className="input textarea"
              value={message}
              onChange={event => setMessage(event.target.value)}
              rows={3}
              required
            />
            <div className="btn-row">
              <button className="btn btn-primary" disabled={!account || busy}>
                Personal sign
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void signTypedData()}
                disabled={!account || busy}
              >
                Sign EIP-712
              </button>
            </div>
          </form>
        </section>
      </div>
      {result && <div className="message success provider-result">{result}</div>}
      {error && <div className="message error provider-result">{error}</div>}
    </ExampleLayout>
  )
}

export function BitcoinExample({ navigation }: { navigation: ExampleNavigationProps }) {
  const [provider, setProvider] = useState<BitcoinProvider | null>(
    () => getNoirWallet()?.bitcoin ?? null
  )
  const [network, setNetwork] = useState<BitcoinNetwork | ''>('')
  const [chain, setChain] = useState<BitcoinChainInfo | null>(null)
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<readonly string[]>([])
  const [publicKey, setPublicKey] = useState('')
  const [balance, setBalance] = useState<BitcoinBalance | null>(null)
  const [recipient, setRecipient] = useState('')
  const [satoshis, setSatoshis] = useState('')
  const [feeRate, setFeeRate] = useState('')
  const [message, setMessage] = useState('Hello Noir Bitcoin')
  const [psbt, setPsbt] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (provider) return
    const controller = new AbortController()
    detectBitcoinProvider({ timeoutMs: 3000, signal: controller.signal })
      .then(setProvider)
      .catch(discoveryError => {
        if ((discoveryError as Error).name !== 'AbortError') setError(formatError(discoveryError))
      })
    return () => controller.abort()
  }, [provider])

  const refresh = useCallback(async (current: BitcoinProvider) => {
    const [nextNetwork, nextChain, accounts] = await Promise.all([
      current.getNetwork(),
      current.getChain(),
      current.getAccounts()
    ])
    const nextAccount = accounts[0] ?? ''
    setAccounts(accounts)
    setNetwork(nextNetwork)
    setChain(nextChain)
    setAccount(nextAccount)
    if (!nextAccount) {
      setPublicKey('')
      setBalance(null)
      return
    }
    const [nextPublicKey, nextBalance] = await Promise.all([
      current.getPublicKey(),
      current.getBalance()
    ])
    setPublicKey(nextPublicKey)
    setBalance(nextBalance)
  }, [])

  useEffect(() => {
    if (!provider) return
    const onAccountsChanged = () => {
      void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    }
    provider.on('accountsChanged', onAccountsChanged)
    void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    return () => {
      provider.removeListener('accountsChanged', onAccountsChanged)
    }
  }, [provider, refresh])

  const run = async (operation: () => Promise<string | void>) => {
    setBusy(true)
    setError('')
    setResult('')
    try {
      const nextResult = await operation()
      if (nextResult) setResult(nextResult)
      if (provider) await refresh(provider)
    } catch (operationError) {
      setError(formatError(operationError))
    } finally {
      setBusy(false)
    }
  }

  const connect = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet Bitcoin provider is unavailable.')
      const connected = await provider.connect()
      setPublicKey(connected.publicKey)
      return `Connected ${connected.address}`
    })

  const disconnect = () =>
    run(async () => {
      if (!provider) throw new Error('Noir Wallet Bitcoin provider is unavailable.')
      await provider.disconnect()
      return 'Bitcoin permission revoked.'
    })

  const validateNetwork = () =>
    run(async () => {
      if (!provider || !network) throw new Error('Connect a Bitcoin account first.')
      await provider.switchNetwork(network)
      return `${network} matches Noir Wallet global mode.`
    })

  const validateChain = () =>
    run(async () => {
      if (!provider || !chain) throw new Error('Connect a Bitcoin account first.')
      await provider.switchChain({ enum: chain.enum })
      return `${chain.name} matches Noir Wallet global mode.`
    })

  const sendBitcoin = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || !account) throw new Error('Connect a Bitcoin account first.')
      if (!/^\d+$/.test(satoshis)) throw new Error('Satoshis must be a positive integer.')
      const amount = Number(satoshis)
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error('Satoshis must be a positive safe integer.')
      }
      const parsedFeeRate = feeRate === '' ? undefined : Number(feeRate)
      if (
        parsedFeeRate !== undefined &&
        (!Number.isSafeInteger(parsedFeeRate) || parsedFeeRate <= 0)
      ) {
        throw new Error('Fee rate must be a positive integer in sat/vB.')
      }
      const transactionId = await provider.sendBitcoin(
        recipient.trim(),
        amount,
        parsedFeeRate === undefined ? undefined : { feeRate: parsedFeeRate }
      )
      return `Transaction: ${transactionId}`
    })
  }

  const signMessage = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || !account) throw new Error('Connect a Bitcoin account first.')
      return `BIP-322 signature: ${await provider.signMessage(message, 'bip322-simple')}`
    })
  }

  const signPsbt = () =>
    run(async () => {
      if (!provider || !account) throw new Error('Connect a Bitcoin account first.')
      if (!/^(?:[0-9a-f]{2})+$/i.test(psbt.trim())) throw new Error('Enter a PSBT as hex bytes.')
      return `Signed PSBT: ${await provider.signPsbt(psbt.trim(), { autoFinalized: false })}`
    })

  const pushPsbt = () =>
    run(async () => {
      if (!provider || !account) throw new Error('Connect a Bitcoin account first.')
      if (!/^(?:[0-9a-f]{2})+$/i.test(psbt.trim())) throw new Error('Enter a PSBT as hex bytes.')
      return `Broadcast transaction: ${await provider.pushPsbt(psbt.trim())}`
    })

  return (
    <ExampleLayout
      navigation={navigation}
      available={provider !== null}
      connected={account !== ''}
      label="Bitcoin"
      iconUrl={getExampleChainIconUrl('bitcoin')}
      actions={
        <>
          <button
            className="btn btn-primary"
            onClick={() => void connect()}
            disabled={!provider || busy}
          >
            {account ? 'Reconnect Bitcoin' : 'Connect Bitcoin'}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => void disconnect()}
            disabled={!account || busy}
          >
            Disconnect
          </button>
        </>
      }
    >
      {!provider && <div className="message warning">Bitcoin provider is not enabled.</div>}
      <div className="tab-panel grid-2">
        <section className="card card-compact">
          <h2>Account &amp; network</h2>
          <Result label="Network" value={network || 'Unavailable'} />
          <Result label="Chain" value={chain?.name ?? 'Unavailable'} />
          <Result label="Address" value={account || 'Not connected'} />
          <Result label="Public key" value={publicKey || 'Unavailable'} />
          <Result
            label="Balance"
            value={
              balance ? `${balance.total} sats (${balance.unconfirmed} unconfirmed)` : 'Unavailable'
            }
          />
          <div className="button-row compact-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void validateNetwork()}
              disabled={!account || busy}
            >
              Validate network
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void validateChain()}
              disabled={!account || busy}
            >
              Validate chain
            </button>
          </div>
          <p className="field-help">
            These compatibility methods validate the active mode. Change Mainnet/Testnet Mode in
            Noir Wallet settings.
          </p>
        </section>
        <AuthorizedAccountsExample
          accounts={accounts}
          busy={busy}
          onReview={() => void connect()}
        />
        <section className="card card-compact">
          <h2>Send Bitcoin</h2>
          <form className="form-stack" onSubmit={sendBitcoin}>
            <label className="label" htmlFor="bitcoin-recipient">
              Recipient
            </label>
            <input
              id="bitcoin-recipient"
              className="input input-sm"
              value={recipient}
              onChange={event => setRecipient(event.target.value)}
              placeholder="bc1q… / tb1q…"
              required
            />
            <label className="label" htmlFor="bitcoin-fee-rate">
              Fee rate (sat/vB, optional)
            </label>
            <input
              id="bitcoin-fee-rate"
              className="input input-sm"
              value={feeRate}
              onChange={event => setFeeRate(event.target.value)}
              inputMode="numeric"
              placeholder="Wallet estimate"
            />
            <label className="label" htmlFor="bitcoin-satoshis">
              Amount (satoshis)
            </label>
            <input
              id="bitcoin-satoshis"
              className="input input-sm"
              value={satoshis}
              onChange={event => setSatoshis(event.target.value)}
              inputMode="numeric"
              placeholder="1000"
              required
            />
            <button className="btn btn-primary btn-full" disabled={!account || busy}>
              Send Bitcoin
            </button>
          </form>
        </section>
        <section className="card card-compact">
          <h2>Sign BIP-322 message</h2>
          <form className="form-stack" onSubmit={signMessage}>
            <textarea
              className="input textarea"
              value={message}
              onChange={event => setMessage(event.target.value)}
              rows={3}
              required
            />
            <button className="btn btn-primary btn-full" disabled={!account || busy}>
              Sign message
            </button>
          </form>
        </section>
        <section className="card card-compact">
          <h2>Sign PSBT</h2>
          <textarea
            className="input textarea"
            value={psbt}
            onChange={event => setPsbt(event.target.value)}
            rows={4}
            placeholder="PSBT hex"
          />
          <button
            className="btn btn-secondary btn-full"
            onClick={() => void signPsbt()}
            disabled={!account || !psbt || busy}
          >
            Sign PSBT
          </button>
          <button
            className="btn btn-secondary btn-full"
            onClick={() => void pushPsbt()}
            disabled={!account || !psbt || busy}
          >
            Broadcast PSBT
          </button>
        </section>
      </div>
      {result && <div className="message success provider-result">{result}</div>}
      {error && <div className="message error provider-result">{error}</div>}
    </ExampleLayout>
  )
}

interface NearConnectAccount {
  readonly accountId: string
}

interface NearConnectWallet {
  readonly manifest: { readonly id: string }
  signIn: () => Promise<readonly NearConnectAccount[]>
  signOut: () => Promise<void>
  getAccounts: () => Promise<readonly NearConnectAccount[]>
  on: (event: string, handler: (data: unknown) => void) => void
  removeListener: (event: string, handler: (data: unknown) => void) => void
}

function isNearConnectWallet(value: unknown): value is NearConnectWallet {
  if (!value || typeof value !== 'object') return false
  const manifest = Reflect.get(value, 'manifest')
  return (
    !!manifest &&
    typeof manifest === 'object' &&
    Reflect.get(manifest, 'id') === 'noir-wallet' &&
    typeof Reflect.get(value, 'signIn') === 'function' &&
    typeof Reflect.get(value, 'signOut') === 'function' &&
    typeof Reflect.get(value, 'getAccounts') === 'function' &&
    typeof Reflect.get(value, 'on') === 'function' &&
    typeof Reflect.get(value, 'removeListener') === 'function'
  )
}

function NearConnectExample() {
  const [wallet, setWallet] = useState<NearConnectWallet | null>(null)
  const [account, setAccount] = useState('')
  const [logs, setLogs] = useState<readonly string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onInjected = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : undefined
      if (isNearConnectWallet(detail)) setWallet(detail)
    }
    window.addEventListener('near-wallet-injected', onInjected)
    window.dispatchEvent(new Event('near-selector-ready'))
    return () => window.removeEventListener('near-wallet-injected', onInjected)
  }, [])

  useEffect(() => {
    if (!wallet) return
    let cancelled = false
    const readAccount = async () => {
      const accounts = await wallet.getAccounts()
      return accounts[0]?.accountId ?? ''
    }
    const refreshFromEvent = (eventName: 'accountsChanged' | 'signedOut') => {
      void readAccount()
        .then(nextAccount => {
          if (cancelled) return
          setAccount(nextAccount)
          setLogs(current => [
            ...current,
            eventName === 'signedOut' ? 'signedOut' : `accountsChanged: ${nextAccount || 'none'}`
          ])
        })
        .catch(refreshError => {
          if (!cancelled) setError(formatError(refreshError))
        })
    }
    const onAccountsChanged = () => refreshFromEvent('accountsChanged')
    const onSignedOut = () => refreshFromEvent('signedOut')
    wallet.on('accountsChanged', onAccountsChanged)
    wallet.on('signedOut', onSignedOut)
    void readAccount()
      .then(nextAccount => {
        if (!cancelled) setAccount(nextAccount)
      })
      .catch(refreshError => {
        if (!cancelled) setError(formatError(refreshError))
      })
    return () => {
      cancelled = true
      wallet.removeListener('accountsChanged', onAccountsChanged)
      wallet.removeListener('signedOut', onSignedOut)
    }
  }, [wallet])

  const run = async (operation: () => Promise<void>) => {
    if (!wallet || busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
      const accounts = await wallet.getAccounts()
      setAccount(accounts[0]?.accountId ?? '')
    } catch (operationError) {
      setError(formatError(operationError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card card-compact">
      <h2>NEAR Connect</h2>
      <Result label="Account" value={account || (wallet ? 'Not connected' : 'Unavailable')} />
      <div className="provider-actions compact-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!wallet || busy}
          onClick={() =>
            void run(async () => {
              if (!wallet) throw new Error('NEAR Connect wallet is unavailable.')
              await wallet.signIn()
            })
          }
        >
          Connect
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={!wallet || busy}
          onClick={() =>
            void run(async () => {
              if (!wallet) throw new Error('NEAR Connect wallet is unavailable.')
              await wallet.signOut()
            })
          }
        >
          Disconnect
        </button>
      </div>
      {logs.map((line, index) => (
        <Result key={`${index}-${line}`} label="Event" value={line} />
      ))}
      {error && <div className="message error">{error}</div>}
    </section>
  )
}

type NativeExampleProvider = SolanaProvider | NearProvider

export function NativeTransferExample({
  navigation,
  chain
}: {
  navigation: ExampleNavigationProps
  chain: 'solana' | 'near'
}) {
  const walletProvider = getNoirWallet()?.[chain] ?? null
  const [provider, setProvider] = useState<NativeExampleProvider | null>(walletProvider)
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<readonly string[]>([])
  const [nearChainId, setNearChainId] = useState('')
  const [nearBalance, setNearBalance] = useState('')
  const [serializedTransaction, setSerializedTransaction] = useState('')
  const [message, setMessage] = useState('Hello Noir Wallet')
  const [messageRecipient, setMessageRecipient] = useState(() => window.location.host)
  const [nearSendRecipient, setNearSendRecipient] = useState('')
  const [nearSendAmount, setNearSendAmount] = useState('')
  const [nearReceiver, setNearReceiver] = useState('')
  const [nearMethod, setNearMethod] = useState('get_status')
  const [nearArgs, setNearArgs] = useState('{}')
  const [nearGas, setNearGas] = useState('30000000000000')
  const [nearDeposit, setNearDeposit] = useState('0')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const displayName = chain === 'solana' ? 'Solana' : 'NEAR'

  useEffect(() => {
    if (provider) return
    const controller = new AbortController()
    const detection =
      chain === 'solana'
        ? detectSolanaProvider({ timeoutMs: 3000, signal: controller.signal })
        : detectNearProvider({ timeoutMs: 3000, signal: controller.signal })
    detection.then(setProvider).catch(discoveryError => {
      if ((discoveryError as Error).name !== 'AbortError') setError(formatError(discoveryError))
    })
    return () => controller.abort()
  }, [chain, provider])

  const refresh = useCallback(
    async (current: NativeExampleProvider) => {
      const authorized = await current.getAccounts()
      const nextAccount = authorized[0] ?? ''
      setAccounts(authorized)
      setAccount(nextAccount)
      if (chain !== 'near') return
      let nextChainId: NearChainId | '' = ''
      const near = current as NearProvider
      if (typeof near.getNetwork === 'function') {
        try {
          const reported = await near.getNetwork()
          nextChainId = isNearChainId(reported) ? reported : ''
        } catch {
          nextChainId = ''
        }
      }
      setNearChainId(nextChainId)
      if (!nextAccount || !nextChainId) {
        setNearBalance('')
        return
      }
      try {
        setNearBalance(await readNearNativeBalance(nextChainId, nextAccount))
      } catch {
        setNearBalance('')
      }
    },
    [chain]
  )

  useEffect(() => {
    if (!provider) return
    const onAccountsChanged = () => {
      void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    }
    if (chain === 'solana') {
      ;(provider as SolanaProvider).on('accountsChanged', onAccountsChanged)
    } else {
      ;(provider as NearProvider).on('accountChanged', onAccountsChanged)
    }
    void refresh(provider).catch(refreshError => setError(formatError(refreshError)))
    return () => {
      if (chain === 'solana') {
        ;(provider as SolanaProvider).removeListener('accountsChanged', onAccountsChanged)
      } else {
        ;(provider as NearProvider).removeListener('accountChanged', onAccountsChanged)
      }
    }
  }, [chain, provider, refresh])

  const run = async (operation: () => Promise<string>) => {
    setBusy(true)
    setError('')
    setResult('')
    try {
      setResult(await operation())
      if (provider) await refresh(provider)
    } catch (operationError) {
      setError(formatError(operationError))
    } finally {
      setBusy(false)
    }
  }

  const sendNear = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || chain !== 'near' || !account)
        throw new Error('Connect a NEAR account first.')
      const sent = await (provider as NearProvider).signAndSendTransaction({
        receiverId: nearSendRecipient.trim(),
        actions: [{ type: 'Transfer', params: { deposit: parseNearAmount(nearSendAmount) } }]
      })
      const hash = readNearTransactionHash(sent)
      return hash ? `Transaction: ${hash}` : 'Transaction submitted.'
    })
  }

  const signNearTransaction = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      if (!provider || chain !== 'near' || !account)
        throw new Error('Connect a NEAR account first.')
      const signed = await (provider as NearProvider).signTransaction({
        receiverId: nearReceiver.trim(),
        actions: [
          {
            methodName: nearMethod.trim(),
            args: JSON.parse(nearArgs) as Readonly<Record<string, unknown>>,
            gas: nearGas,
            deposit: nearDeposit
          }
        ]
      })
      return `Signed transaction: ${signed}`
    })
  }

  return (
    <ExampleLayout
      navigation={navigation}
      available={provider !== null}
      connected={account !== ''}
      label={displayName}
      iconUrl={getExampleChainIconUrl(chain)}
      actions={
        <>
          <button
            className="btn btn-primary"
            disabled={!provider || busy}
            onClick={() =>
              void run(async () => {
                if (!provider) throw new Error(`${displayName} provider is unavailable.`)
                if (chain === 'solana') {
                  return `Connected ${(await (provider as SolanaProvider).connect()).publicKey.toString()}`
                }
                return `Connected ${(await (provider as NearProvider).requestSignIn()).accountId}`
              })
            }
          >
            {account ? `Reconnect ${displayName}` : `Connect ${displayName}`}
          </button>
          <button
            className="btn btn-secondary"
            disabled={!account || busy}
            onClick={() =>
              void run(async () => {
                if (!provider) throw new Error(`${displayName} provider is unavailable.`)
                if (chain === 'solana') await (provider as SolanaProvider).disconnect()
                else await (provider as NearProvider).signOut()
                return `${displayName} disconnected.`
              })
            }
          >
            Disconnect
          </button>
        </>
      }
    >
      {!provider && <div className="message warning">{displayName} provider is not enabled.</div>}
      <div className="tab-panel grid-2">
        <section className="card card-compact">
          <h2>{chain === 'near' ? 'Account & network' : 'Authorized account'}</h2>
          {chain === 'near' && <Result label="Chain ID" value={nearChainId || 'Unavailable'} />}
          <Result label="Address" value={account || 'Not connected'} />
          {chain === 'near' ? (
            <Result
              label="Native balance"
              value={nearBalance ? `${nearBalance} NEAR` : 'Unavailable'}
            />
          ) : (
            <p className="provider-hint">
              Balance and token reads use the dApp&apos;s own {displayName} RPC client.
            </p>
          )}
        </section>
        <AuthorizedAccountsExample
          accounts={accounts}
          busy={busy}
          onReview={() =>
            void run(async () => {
              if (!provider) throw new Error(`${displayName} provider is unavailable.`)
              if (chain === 'solana') {
                await (provider as SolanaProvider).connect()
              } else {
                await (provider as NearProvider).requestSignIn()
              }
              return `${displayName} account authorization updated.`
            })
          }
        />
        {chain === 'near' && (
          <section className="card card-compact">
            <h2>Send native asset</h2>
            <form className="form-stack" onSubmit={sendNear}>
              <label className="label" htmlFor="near-send-recipient">
                Recipient
              </label>
              <input
                id="near-send-recipient"
                className="input input-sm"
                value={nearSendRecipient}
                onChange={event => setNearSendRecipient(event.target.value)}
                placeholder="account.near"
                required
              />
              <label className="label" htmlFor="near-send-amount">
                Amount (NEAR)
              </label>
              <input
                id="near-send-amount"
                className="input input-sm"
                value={nearSendAmount}
                onChange={event => setNearSendAmount(event.target.value)}
                placeholder="0.001"
                inputMode="decimal"
                required
              />
              <button className="btn btn-primary btn-full" disabled={!account || busy}>
                Send transaction
              </button>
            </form>
          </section>
        )}
        {chain === 'near' && (
          <section className="card card-compact">
            <h2>Sign NEAR function call</h2>
            <form className="form-stack" onSubmit={signNearTransaction}>
              <input
                className="input input-sm"
                value={nearReceiver}
                onChange={event => setNearReceiver(event.target.value)}
                placeholder="receiver.near"
                required
              />
              <input
                className="input input-sm"
                value={nearMethod}
                onChange={event => setNearMethod(event.target.value)}
                placeholder="Method name"
                required
              />
              <textarea
                className="input"
                value={nearArgs}
                onChange={event => setNearArgs(event.target.value)}
                rows={3}
                aria-label="JSON arguments"
              />
              <input
                className="input input-sm"
                value={nearGas}
                onChange={event => setNearGas(event.target.value)}
                aria-label="Gas"
                required
              />
              <input
                className="input input-sm"
                value={nearDeposit}
                onChange={event => setNearDeposit(event.target.value)}
                aria-label="Deposit in yoctoNEAR"
                required
              />
              <button className="btn btn-primary btn-full" disabled={!account || busy}>
                Sign transaction
              </button>
            </form>
          </section>
        )}
        {chain === 'solana' && (
          <section className="card card-compact">
            <h2>Sign serialized transaction</h2>
            <label className="label" htmlFor="solana-serialized-transaction">
              Canonical base64 transaction
            </label>
            <textarea
              id="solana-serialized-transaction"
              className="input"
              value={serializedTransaction}
              onChange={event => setSerializedTransaction(event.target.value)}
              rows={5}
            />
            <div className="provider-actions">
              <button
                className="btn btn-secondary"
                disabled={!account || !serializedTransaction || busy}
                onClick={() =>
                  void run(async () => {
                    if (!provider) throw new Error('Solana provider is unavailable.')
                    const signed = await (provider as SolanaProvider).signTransaction(
                      base64ToBytes(serializedTransaction.trim())
                    )
                    return `Signed transaction: ${bytesToBase64(signed)}`
                  })
                }
              >
                Sign only
              </button>
              <button
                className="btn btn-primary"
                disabled={!account || !serializedTransaction || busy}
                onClick={() =>
                  void run(async () => {
                    if (!provider) throw new Error('Solana provider is unavailable.')
                    const { signature } = await (provider as SolanaProvider).signAndSendTransaction(
                      base64ToBytes(serializedTransaction.trim())
                    )
                    return `Transaction: ${signature}`
                  })
                }
              >
                Sign &amp; broadcast
              </button>
            </div>
          </section>
        )}
        <section className="card card-compact">
          <h2>Sign message</h2>
          <div className="form-stack">
            {chain === 'near' && (
              <div>
                <label className="label" htmlFor="near-message-recipient">
                  Recipient
                </label>
                <input
                  id="near-message-recipient"
                  className="input input-sm"
                  value={messageRecipient}
                  onChange={event => setMessageRecipient(event.target.value)}
                  placeholder="example.com"
                  required
                />
              </div>
            )}
            <textarea
              className="input"
              value={message}
              onChange={event => setMessage(event.target.value)}
              rows={4}
            />
            <button
              className="btn btn-primary btn-full"
              disabled={
                !account || !message || busy || (chain === 'near' && !messageRecipient.trim())
              }
              onClick={() =>
                void run(async () => {
                  if (!provider) throw new Error(`${displayName} provider is unavailable.`)
                  if (chain === 'solana') {
                    const signed = await (provider as SolanaProvider).signMessage(
                      new TextEncoder().encode(message)
                    )
                    return `Signature: ${bytesToBase64(signed.signature)}`
                  }
                  const recipient = messageRecipient.trim()
                  if (!recipient) throw new Error('Enter a NEAR message recipient.')
                  const signed = await (provider as NearProvider).signMessage({
                    message,
                    recipient,
                    nonce: crypto.getRandomValues(new Uint8Array(32))
                  })
                  return `Signature: ${signed.signature}`
                })
              }
            >
              Sign message
            </button>
          </div>
        </section>
      </div>
      {chain === 'near' && <NearConnectExample />}
      {result && <div className="message success provider-result">{result}</div>}
      {error && <div className="message error provider-result">{error}</div>}
    </ExampleLayout>
  )
}
