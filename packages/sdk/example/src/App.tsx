import { useCallback, useState, useEffect, useRef } from 'react'
import {
  getNoirWallet,
  publicKeyToAddress,
  type Caip25Session,
  type NoirWalletProvider,
  type ZcashConnectResult,
  type ZcashBalanceResult,
  type ZcashClient,
  type Balance,
  type FundingSource,
  type ShieldFundsParams,
  type MaxTransferEstimate,
  type SignMessageResult,
  type BonsaiSignMessageResult,
  type MessageSigningMode,
  type LendingMcaStatus,
  type SigningMode,
  type Network
} from '@noir-wallet/sdk'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { MessageVerification, type VerificationForm } from './MessageVerification'
import {
  BitcoinExample,
  ExampleLayout,
  EvmExample,
  formatError,
  NativeTransferExample,
  type ExampleNavigationProps,
  type ExampleProviderId
} from './ProviderExamples'
import {
  EVM_NETWORK_EXAMPLES,
  getEvmNetworkExamples,
  getExampleChainIconUrl
} from './evm-network-catalog'
import './App.css'

type TabId = 'overview' | 'send' | 'signing' | 'tools' | 'batch'

const ACCOUNT_ADDRESSES = [
  { id: 'transparent', label: 'Transparent' },
  { id: 'shielded', label: 'Shielded' },
  { id: 'bonsai', label: 'Quantum-Safe' }
] as const

const PUBLIC_KEY_MODES: { id: SigningMode; label: string }[] = [
  { id: 'current', label: 'Current' },
  { id: 'derived', label: 'Derived' },
  { id: 'legacy_index0', label: 'Legacy Index0' }
]

const MESSAGE_MODES: { id: MessageSigningMode; label: string }[] = [
  ...PUBLIC_KEY_MODES,
  { id: 'bonsai', label: 'Bonsai' }
]

function SigningModeSelector<Mode extends MessageSigningMode>({
  modes,
  value,
  onChange,
  disabled
}: {
  modes: { id: Mode; label: string }[]
  value: Mode
  onChange: (mode: Mode) => void
  disabled?: boolean
}) {
  return (
    <div className="mode-selector">
      {modes.map(mode => (
        <button
          key={mode.id}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode.id}
          className={`btn btn-xs ${value === mode.id ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => onChange(mode.id)}
        >
          {mode.label}
        </button>
      ))}
    </div>
  )
}

function CopyButton({
  text,
  id,
  copied,
  onCopy
}: {
  text: string
  id: string
  copied: string | null
  onCopy: (text: string, id: string) => void
}) {
  return (
    <button className="copy-btn" onClick={() => onCopy(text, id)} title="Copy">
      {copied === id ? <Check size={15} className="copied" /> : <Copy size={15} />}
    </button>
  )
}

function ResultField({
  label,
  value,
  copyId,
  copied,
  onCopy
}: {
  label: string
  value: string
  copyId: string
  copied: string | null
  onCopy: (text: string, id: string) => void
}) {
  return (
    <div className="result-item">
      <label className="label">{label}</label>
      <div className="result-row">
        <code className="result-code">{value}</code>
        <CopyButton text={value} id={copyId} copied={copied} onCopy={onCopy} />
      </div>
    </div>
  )
}

function ViewingKeyExample({ zcash }: { zcash: ZcashClient }) {
  const [requesting, setRequesting] = useState(false)
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null)

  const requestViewingKey = async () => {
    setRequesting(true)
    setResult(null)
    try {
      const viewingKey = await zcash.exportViewingKey()
      const valid = typeof viewingKey === 'string' && /^uview(?:test)?1[a-z0-9]+$/.test(viewingKey)
      setResult({
        success: valid,
        message: valid ? 'Viewing key received.' : 'The wallet returned an unexpected response.'
      })
    } catch (error) {
      const rejected = error instanceof Error && /\brejected\b/i.test(error.message)
      setResult({
        success: false,
        message: rejected ? 'Viewing key request rejected.' : 'Unable to request the viewing key.'
      })
    } finally {
      setRequesting(false)
    }
  }

  return (
    <div className="card card-compact grid-span-2">
      <h2>Zcash viewing key</h2>
      <p className="card-hint">
        Use a test wallet. Sharing reveals past and future shielded transactions, amounts, and
        readable memos.
      </p>
      <button
        type="button"
        className="btn btn-danger btn-full"
        onClick={requestViewingKey}
        disabled={requesting}
      >
        {requesting ? 'Waiting for wallet approval…' : 'Request viewing key'}
      </button>
      {result && (
        <div className={`message ${result.success ? 'success' : 'error'}`} role="status">
          {result.message}
        </div>
      )}
    </div>
  )
}

function formatBalance(value?: string): string {
  return value == null ? 'Not reported' : parseFloat(value).toFixed(8)
}

function BalanceGrid({ balance }: { balance: Balance }) {
  return (
    <div>
      <div className="balance-item">
        <span className="balance-label">Transparent</span>
        <span className="balance-value">{formatBalance(balance.transparent)}</span>
      </div>
      <div className="balance-item">
        <span className="balance-label">Shielded</span>
        <span className="balance-value">
          {balance.shieldedHidden ? 'Not shared' : formatBalance(balance.shielded)}
        </span>
      </div>
      <div className="balance-item">
        <span className="balance-label">Quantum-Safe</span>
        <span className="balance-value">{formatBalance(balance.bonsai)}</span>
      </div>
      <div className="balance-item">
        <span className="balance-label">Total (ZEC)</span>
        <span className="balance-value highlight">{formatBalance(balance.total)}</span>
      </div>
      {balance.available != null && (
        <div className="balance-item">
          <span className="balance-label">Available</span>
          <span className="balance-value">{formatBalance(balance.available)}</span>
        </div>
      )}
    </div>
  )
}

function supportsMemo(to: string, source: FundingSource): boolean {
  return source !== 'bonsai' && !/^t/i.test(to.trim())
}

function logAccountEvent(event: string, accounts: unknown): void {
  const summary = Array.isArray(accounts)
    ? { accountCount: accounts.length }
    : accounts == null || accounts === ''
      ? null
      : { accountCount: 1 }
  console.info(`[Noir SDK Demo] ${event}`, summary)
}

function App() {
  const [activeProvider, setActiveProvider] = useState<ExampleProviderId>(() => {
    try {
      const saved = window.sessionStorage.getItem('noir-example-active-provider')
      return saved === 'evm' || saved === 'bitcoin' || saved === 'solana' || saved === 'near'
        ? saved
        : 'zcash'
    } catch {
      return 'zcash'
    }
  })
  useEffect(() => {
    try {
      window.sessionStorage.setItem('noir-example-active-provider', activeProvider)
    } catch {
      // Session storage may be unavailable in a restricted browser context.
    }
  }, [activeProvider])
  const [exampleNetworkMode, setExampleNetworkMode] = useState<'mainnet' | 'testnet'>('mainnet')
  const [selectedEvmNetwork, setSelectedEvmNetwork] = useState(EVM_NETWORK_EXAMPLES[0])
  const [evmSelectionVersion, setEvmSelectionVersion] = useState(0)
  const handleExampleNetworkModeChange = useCallback((mode: 'mainnet' | 'testnet') => {
    setExampleNetworkMode(mode)
    setSelectedEvmNetwork(current =>
      current.mode === mode ? current : (getEvmNetworkExamples(mode)[0] ?? current)
    )
  }, [])
  const handleSelectEvmNetwork = useCallback((network: (typeof EVM_NETWORK_EXAMPLES)[number]) => {
    setSelectedEvmNetwork(network)
    setEvmSelectionVersion(version => version + 1)
  }, [])
  const handleSyncEvmNetwork = useCallback((network: (typeof EVM_NETWORK_EXAMPLES)[number]) => {
    setExampleNetworkMode(network.mode)
    setSelectedEvmNetwork(network)
  }, [])
  const exampleNavigation: ExampleNavigationProps = {
    active: activeProvider,
    onChange: setActiveProvider,
    networkMode: exampleNetworkMode,
    onNetworkModeChange: handleExampleNetworkModeChange,
    selectedEvmNetwork,
    evmSelectionVersion,
    onSelectEvmNetwork: handleSelectEvmNetwork,
    onSyncEvmNetwork: handleSyncEvmNetwork
  }
  const [noirWallet, setNoirWallet] = useState(() => getNoirWallet())

  useEffect(() => {
    if (noirWallet) return
    const onReady = () => setNoirWallet(getNoirWallet())
    window.addEventListener('noirwallet#initialized', onReady)
    return () => window.removeEventListener('noirwallet#initialized', onReady)
  }, [noirWallet])
  const [activeTab, setActiveTab] = useState<TabId>('overview')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!noirWallet) return
    const { zcash, ethereum, bitcoin, solana, near, multichain } = noirWallet
    const resetZcash = () => setRevision(current => current + 1)
    const onZcash = (accounts: unknown) => {
      resetZcash()
      logAccountEvent('zcash.accountsChanged', accounts)
    }
    const onEvm = (accounts: unknown) => logAccountEvent('ethereum.accountsChanged', accounts)
    const onBitcoin = (accounts: unknown) => logAccountEvent('bitcoin.accountsChanged', accounts)
    const onSolana = (accounts: unknown) => logAccountEvent('solana.accountsChanged', accounts)
    const onNear = (account: unknown) => logAccountEvent('near.accountChanged', account)
    const onSession = (session: Caip25Session) => {
      resetZcash()
      const accountCounts = Object.fromEntries(
        Object.entries(session.scopes).map(([chainId, scope]) => [chainId, scope.accounts.length])
      )
      console.info('[Noir SDK Demo] multichain.wallet_sessionChanged', accountCounts)
    }

    zcash.on('accountsChanged', onZcash)
    zcash.on('chainChanged', resetZcash)
    ethereum?.on('accountsChanged', onEvm)
    bitcoin?.on('accountsChanged', onBitcoin)
    solana?.on('accountsChanged', onSolana)
    near?.on('accountChanged', onNear)
    multichain?.on('wallet_sessionChanged', onSession)
    return () => {
      zcash.removeListener('accountsChanged', onZcash)
      zcash.removeListener('chainChanged', resetZcash)
      ethereum?.removeListener('accountsChanged', onEvm)
      bitcoin?.removeListener('accountsChanged', onBitcoin)
      solana?.removeListener('accountsChanged', onSolana)
      near?.removeListener('accountChanged', onNear)
      multichain?.removeListener('wallet_sessionChanged', onSession)
    }
  }, [noirWallet])

  if (activeProvider === 'evm') {
    return <EvmExample navigation={exampleNavigation} />
  }
  if (activeProvider === 'bitcoin') {
    return <BitcoinExample navigation={exampleNavigation} />
  }
  if (activeProvider === 'solana' || activeProvider === 'near') {
    return (
      <NativeTransferExample
        key={activeProvider}
        navigation={exampleNavigation}
        chain={activeProvider}
      />
    )
  }

  return (
    <ZcashExample
      key={revision}
      noirWallet={noirWallet}
      exampleNavigation={exampleNavigation}
      activeTab={activeTab}
      setActiveTab={setActiveTab}
      onAuthorizationChanged={() =>
        setRevision(current => (current === revision ? current + 1 : current))
      }
    />
  )
}

function ZcashExample({
  noirWallet,
  exampleNavigation,
  activeTab,
  setActiveTab,
  onAuthorizationChanged
}: {
  noirWallet: NoirWalletProvider | null
  exampleNavigation: ExampleNavigationProps
  activeTab: TabId
  setActiveTab: (tab: TabId) => void
  onAuthorizationChanged: () => void
}) {
  const isInstalled = !!noirWallet
  const [addresses, setAddresses] = useState<ZcashConnectResult | null>(null)
  const [addressResult, setAddressResult] = useState('')
  const [balance, setBalance] = useState<ZcashBalanceResult | null>(null)
  const [balanceLoading, setBalanceLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const connected = !!addresses
  const batchAccounts = addresses?.accounts ?? []
  const batchBalances = balance?.accounts ?? []

  const [sendForm, setSendForm] = useState<{
    to: string
    amount: string
    memo: string
    fundingSource: FundingSource
  }>({ to: '', amount: '', memo: '', fundingSource: 'shielded' })
  const [sending, setSending] = useState(false)
  const [estimatingMax, setEstimatingMax] = useState(false)
  const [maxEstimate, setMaxEstimate] = useState<MaxTransferEstimate | null>(null)
  const [txResult, setTxResult] = useState<{ success: boolean; message: string } | null>(null)
  const transferBusy = sending || estimatingMax
  const memoAllowed = supportsMemo(sendForm.to, sendForm.fundingSource)
  const requiresTransparent =
    /^tex(?:test)?1/i.test(sendForm.to.trim()) && sendForm.fundingSource !== 'transparent'
  const canTransfer = !transferBusy && !requiresTransparent && !!sendForm.to
  const transfer = {
    to: sendForm.to,
    fundingSource: sendForm.fundingSource,
    ...(memoAllowed && sendForm.memo && { memo: sendForm.memo })
  }

  const [signingMode, setSigningMode] = useState<MessageSigningMode>('current')
  const [publicKeyMode, setPublicKeyMode] = useState<SigningMode>('current')
  const [signForm, setSignForm] = useState({ message: '' })
  const [signing, setSigning] = useState(false)
  const [signResult, setSignResult] = useState<{
    success: boolean
    message: string
    data?: (SignMessageResult | BonsaiSignMessageResult) & VerificationForm
  } | null>(null)

  const [verifyForm, setVerifyForm] = useState<VerificationForm>({
    algorithm: 'ecdsa-secp256k1',
    network: 'mainnet',
    message: '',
    signature: '',
    pubkey: '',
    address: ''
  })

  const [publicKeyInfo, setPublicKeyInfo] = useState<{
    pubkey: string
    address: string
    signingMode?: string
    originAddress?: string
  } | null>(null)
  const [loadingPublicKey, setLoadingPublicKey] = useState(false)

  const [convertForm, setConvertForm] = useState({ pubkey: '' })
  const [convertResult, setConvertResult] = useState<{
    success: boolean
    address?: string
    error?: string
  } | null>(null)

  const [copiedAddress, setCopiedAddress] = useState<string | null>(null)

  const [mcaStatus, setMcaStatus] = useState<LendingMcaStatus | null>(null)
  const [loadingMca, setLoadingMca] = useState(false)
  const [mcaError, setMcaError] = useState<string | null>(null)

  const [shielding, setShielding] = useState<ShieldFundsParams['fundingSource'] | null>(null)
  const [shieldResult, setShieldResult] = useState<{ success: boolean; message: string } | null>(
    null
  )

  const zcashNetwork: Network = addresses?.transparent.startsWith('tm') ? 'testnet' : 'mainnet'

  const balanceRequest = useRef<number | null>(null)
  const refreshBalance = useCallback(async () => {
    if (!noirWallet || balanceRequest.current === null) return
    const request = ++balanceRequest.current
    setBalanceLoading(true)
    setError(null)
    try {
      const result = await noirWallet.zcash.getBalance()
      if (request === balanceRequest.current) setBalance(result)
    } catch (err) {
      if (request === balanceRequest.current) {
        setError(err instanceof Error ? err.message : 'Failed to load balances')
      }
    } finally {
      if (request === balanceRequest.current) setBalanceLoading(false)
    }
  }, [noirWallet])

  useEffect(() => {
    if (!noirWallet) return
    let active = true
    void noirWallet.zcash
      .getAccounts()
      .then(result => {
        if (!active || !result) return
        setAddresses(result)
        balanceRequest.current = 0
        void refreshBalance()
      })
      .catch(() => {
        if (active) setError('Failed to restore account access')
      })
    return () => {
      active = false
      balanceRequest.current = null
    }
  }, [noirWallet, refreshBalance])

  const connect = async () => {
    if (!noirWallet) return
    setLoading(true)
    setError(null)
    try {
      await noirWallet.zcash.connect()
      onAuthorizationChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed')
    } finally {
      setLoading(false)
    }
  }

  const queryAddresses = async () => {
    if (!noirWallet) return
    setLoading(true)
    setError(null)
    setAddressResult('')
    try {
      const result = await noirWallet.zcash.getAddresses()
      setAddressResult(JSON.stringify(result, null, 2))
    } catch (error) {
      setError(formatError(error))
    } finally {
      setLoading(false)
    }
  }

  const disconnect = async () => {
    if (!noirWallet) return
    setLoading(true)
    try {
      await noirWallet.zcash.disconnect()
      onAuthorizationChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed')
    } finally {
      setLoading(false)
    }
  }

  const updateTransfer = (changes: Partial<typeof sendForm>) => {
    const next = { ...sendForm, ...changes }
    if (!supportsMemo(next.to, next.fundingSource)) next.memo = ''
    if (next.fundingSource !== sendForm.fundingSource || (maxEstimate && changes.amount == null)) {
      next.amount = ''
    }
    setMaxEstimate(null)
    setSendForm(next)
  }

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!noirWallet || !canTransfer || !sendForm.amount) return
    setSending(true)
    setTxResult(null)
    try {
      const txid = await noirWallet.zcash.sendTransaction({ ...transfer, amount: sendForm.amount })
      setTxResult({ success: true, message: `Transaction Successful! TXID: ${txid}` })
      setSendForm({ to: '', amount: '', memo: '', fundingSource: 'shielded' })
      setMaxEstimate(null)
      await refreshBalance()
    } catch (err: any) {
      setTxResult({ success: false, message: err.message || 'Transaction Failed' })
    } finally {
      setSending(false)
    }
  }

  const handleMaxTransfer = async () => {
    if (!noirWallet || !canTransfer) return
    setEstimatingMax(true)
    setMaxEstimate(null)
    setTxResult(null)
    try {
      const estimate = await noirWallet.zcash.getMaxTransfer(transfer)
      setMaxEstimate(estimate)
      setSendForm(current => ({ ...current, amount: estimate.maxAmount }))
    } catch (err: any) {
      setTxResult({ success: false, message: err.message || 'Max estimation failed' })
    } finally {
      setEstimatingMax(false)
    }
  }

  const handleSign = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!noirWallet || !signForm.message) return
    setSigning(true)
    setSignResult(null)
    try {
      const result = await noirWallet.zcash.signMessage(signForm.message, { signingMode })
      const { message } = signForm
      const data =
        result.signingMode === 'bonsai'
          ? { ...result, message }
          : { ...result, message, algorithm: 'ecdsa-secp256k1' as const, network: zcashNetwork }
      setSignResult({
        success: true,
        message: `Signed (${result.signingMode})`,
        data
      })
      setVerifyForm({
        message,
        algorithm: data.algorithm,
        network: data.network,
        signature: data.signature,
        address: data.address,
        pubkey: data.pubkey
      })
    } catch (err: any) {
      setSignResult({ success: false, message: err.message || 'Signing Failed' })
    } finally {
      setSigning(false)
    }
  }

  const copyToClipboard = async (text: string, type: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedAddress(type)
      setTimeout(() => setCopiedAddress(null), 2000)
    } catch (err) {
      console.error('Failed to copy:', err)
    }
  }

  const handleGetPublicKey = async () => {
    if (!noirWallet) return
    setLoadingPublicKey(true)
    try {
      const result = await noirWallet.zcash.getPublicKey({ signingMode: publicKeyMode })
      setPublicKeyInfo(result)
    } catch (err: any) {
      console.error('Get public key failed:', err)
      setPublicKeyInfo(null)
    } finally {
      setLoadingPublicKey(false)
    }
  }

  const handleCheckMca = async () => {
    if (!noirWallet) return
    setLoadingMca(true)
    setMcaError(null)
    try {
      const result = await noirWallet.zcash.checkLendingMcaAccount()
      setMcaStatus(result)
    } catch (err: any) {
      setMcaError(err.message || 'Failed to check MCA')
      setMcaStatus(null)
    } finally {
      setLoadingMca(false)
    }
  }

  const handleConvertPubkey = (e: React.FormEvent) => {
    e.preventDefault()
    if (!convertForm.pubkey) return
    try {
      const address = publicKeyToAddress(convertForm.pubkey, zcashNetwork)
      setConvertResult({ success: true, address })
    } catch (err: any) {
      setConvertResult({ success: false, error: err.message || 'Conversion failed' })
    }
  }

  const handleShield = async (fundingSource: ShieldFundsParams['fundingSource']) => {
    if (!noirWallet || shielding) return
    setShielding(fundingSource)
    setShieldResult(null)
    try {
      const txid = await noirWallet.zcash.shieldFunds({ fundingSource })
      setShieldResult({ success: true, message: `Shield Successful! TXID: ${txid}` })
      await refreshBalance()
    } catch (err: any) {
      setShieldResult({ success: false, message: err.message || 'Shield Failed' })
    } finally {
      setShielding(null)
    }
  }

  const verification = (
    <MessageVerification
      form={verifyForm}
      onChange={setVerifyForm}
      zcash={connected ? noirWallet?.zcash : undefined}
      signingMode={signingMode}
      network={zcashNetwork}
    />
  )

  const tabs: { id: TabId; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'send', label: 'Send' },
    { id: 'signing', label: 'Sign & Verify' },
    { id: 'tools', label: 'Tools' },
    { id: 'batch', label: 'Wallets' }
  ]

  return (
    <ExampleLayout
      navigation={exampleNavigation}
      available={isInstalled}
      connected={connected}
      label="Zcash"
      iconUrl={getExampleChainIconUrl('zcash')}
      actions={
        !connected && (
          <button className="btn btn-secondary btn-sm" onClick={connect} disabled={loading}>
            {loading ? 'Connecting…' : 'Connect Zcash'}
          </button>
        )
      }
    >
      <div className="zcash-tools">
        {error && <div className="message error">{error}</div>}
        {!isInstalled && (
          <p className="message">Install Noir Wallet to sign messages and send transactions.</p>
        )}
        {!connected && (
          <details className="offline-verification">
            <summary>Verify a signature offline</summary>
            {verification}
          </details>
        )}
        {connected && (
          <>
            <nav className="tab-nav">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                  aria-pressed={activeTab === tab.id}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </nav>

            {activeTab === 'overview' && (
              <div className="tab-panel grid-2">
                <div className="card card-compact">
                  <div className="card-header">
                    <h2>Account</h2>
                    <button
                      className="btn btn-secondary btn-xs"
                      disabled={loading}
                      title="zcash.getAddresses()"
                      onClick={queryAddresses}
                    >
                      Fetch addresses
                    </button>
                  </div>
                  <div className="account-addresses">
                    {ACCOUNT_ADDRESSES.map(({ id, label }) => {
                      const address = addresses[id]
                      if (!address) return null
                      return (
                        <div key={id} className="address-item">
                          <label className="label">{label}</label>
                          <div className="address-display">
                            <div className="address-text">{address}</div>
                            <CopyButton
                              text={address}
                              id={id}
                              copied={copiedAddress}
                              onCopy={copyToClipboard}
                            />
                          </div>
                        </div>
                      )
                    })}
                    {addressResult && (
                      <details className="session-response">
                        <summary title="zcash.getAddresses()">View address response (JSON)</summary>
                        <pre className="result-code">{addressResult}</pre>
                      </details>
                    )}
                  </div>
                </div>

                <div className="card card-compact">
                  <div className="card-header">
                    <h2>Balance</h2>
                    <button
                      className="btn btn-secondary btn-xs"
                      onClick={refreshBalance}
                      disabled={balanceLoading}
                    >
                      <RefreshCw size={14} aria-hidden="true" /> Refresh
                    </button>
                  </div>
                  {balance ? (
                    <BalanceGrid balance={balance} />
                  ) : (
                    <p role="status" className="card-hint">
                      {balanceLoading ? 'Loading balance…' : 'Balance unavailable'}
                    </p>
                  )}
                  {balance && (
                    <div className="btn-row">
                      {(['transparent', 'bonsai'] as const).map(source => {
                        if (!addresses[source] || !(Number(balance[source]) > 0)) return null
                        return (
                          <button
                            key={source}
                            className="btn btn-primary btn-full"
                            onClick={() => handleShield(source)}
                            disabled={!!shielding}
                          >
                            {shielding === source
                              ? 'Shielding...'
                              : source === 'bonsai'
                                ? 'Shield all Bonsai funds'
                                : 'Shield all transparent funds'}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {shieldResult && (
                    <div className={`message ${shieldResult.success ? 'success' : 'error'}`}>
                      {shieldResult.message}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'send' && (
              <div className="tab-panel">
                <div className="card card-compact">
                  <h2>Send transaction</h2>
                  {balance?.[sendForm.fundingSource] != null && (
                    <p className="card-hint">
                      Source balance:{' '}
                      <strong>{formatBalance(balance[sendForm.fundingSource])} ZEC</strong>
                    </p>
                  )}
                  <form onSubmit={handleSend} className="form-stack">
                    <div className="form-group">
                      <label className="label">Funding Source</label>
                      <select
                        className="input input-sm"
                        value={sendForm.fundingSource}
                        disabled={transferBusy}
                        onChange={e => {
                          const source = ACCOUNT_ADDRESSES.find(({ id }) => id === e.target.value)
                          if (source) updateTransfer({ fundingSource: source.id })
                        }}
                      >
                        <option value="shielded">Shielded balance</option>
                        <option value="transparent">Transparent balance</option>
                        {addresses.bonsai && <option value="bonsai">Bonsai (Quantum-Safe)</option>}
                      </select>
                      {sendForm.fundingSource === 'transparent' && (
                        <span className="max-transfer-fee">
                          Transparent spending reveals and may link selected UTXOs on-chain.
                        </span>
                      )}
                    </div>
                    <div className="form-group">
                      <label className="label">Recipient Address</label>
                      <input
                        type="text"
                        className="input input-sm"
                        placeholder="Enter Zcash Address"
                        value={sendForm.to}
                        disabled={transferBusy}
                        aria-invalid={requiresTransparent}
                        onChange={e => updateTransfer({ to: e.target.value })}
                        required
                      />
                      {requiresTransparent && (
                        <span className="message error">
                          Select transparent funding for this TEX address.
                        </span>
                      )}
                    </div>
                    <div className="form-group">
                      <label className="label">Amount (ZEC)</label>
                      <input
                        type="number"
                        className="input input-sm"
                        placeholder="0.0"
                        step="0.00000001"
                        min="0"
                        value={sendForm.amount}
                        disabled={transferBusy}
                        onChange={e => updateTransfer({ amount: e.target.value })}
                        required
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs max-transfer-btn"
                        onClick={handleMaxTransfer}
                        disabled={!canTransfer}
                      >
                        {estimatingMax ? 'Calculating...' : 'Calculate Exact Max'}
                      </button>
                      {maxEstimate && (
                        <span className="max-transfer-fee">
                          Proposal fee: {maxEstimate.fee} ZEC
                        </span>
                      )}
                    </div>
                    {memoAllowed && (
                      <div className="form-group">
                        <label className="label">Memo (optional, max 512 bytes)</label>
                        <textarea
                          className="input input-sm"
                          placeholder="Add a private memo"
                          rows={2}
                          value={sendForm.memo}
                          disabled={transferBusy}
                          onChange={e => {
                            const encoded = new TextEncoder().encode(e.target.value)
                            if (encoded.length <= 512) updateTransfer({ memo: e.target.value })
                          }}
                          style={{ resize: 'none' }}
                        />
                      </div>
                    )}
                    <button
                      type="submit"
                      className="btn btn-primary btn-full"
                      disabled={!canTransfer || !sendForm.amount}
                    >
                      {sending ? (
                        <>
                          <span className="spinner"></span>
                          Sending...
                        </>
                      ) : (
                        'Send Transaction'
                      )}
                    </button>
                  </form>
                  {txResult && (
                    <div className={`message ${txResult.success ? 'success' : 'error'}`}>
                      {txResult.message}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'signing' && (
              <div className="tab-panel grid-2">
                <div className="card card-compact">
                  <h2>Sign message</h2>
                  <div className="form-group">
                    <label className="label">Signing Mode</label>
                    <SigningModeSelector
                      modes={MESSAGE_MODES}
                      value={signingMode}
                      disabled={signing}
                      onChange={mode => {
                        setSigningMode(mode)
                        setSignResult(null)
                      }}
                    />
                  </div>
                  <form onSubmit={handleSign} className="form-stack">
                    <div className="form-group">
                      <label className="label">Message</label>
                      <textarea
                        className="input textarea textarea-sm"
                        placeholder="Enter message..."
                        rows={3}
                        value={signForm.message}
                        disabled={signing}
                        onChange={event => {
                          setSignForm({ message: event.target.value })
                          setSignResult(null)
                        }}
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      className="btn btn-primary btn-full"
                      disabled={signing || !signForm.message}
                    >
                      {signing ? (
                        <>
                          <span className="spinner"></span>
                          Signing...
                        </>
                      ) : (
                        `Sign (${signingMode})`
                      )}
                    </button>
                  </form>
                  {signResult && (
                    <div className={`message ${signResult.success ? 'success' : 'error'}`}>
                      <div>{signResult.message}</div>
                      {signResult.data && (
                        <div className="signature-result">
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() =>
                              copyToClipboard(JSON.stringify(signResult.data), 'signed-json')
                            }
                          >
                            {copiedAddress === 'signed-json'
                              ? 'Copied'
                              : 'Copy signed message JSON'}
                          </button>
                          <ResultField
                            label={
                              signResult.data.signingMode === 'bonsai'
                                ? 'Signature (Base64)'
                                : 'Signature (hex)'
                            }
                            value={signResult.data.signature}
                            copyId="sig"
                            copied={copiedAddress}
                            onCopy={copyToClipboard}
                          />
                          <ResultField
                            label="Public Key"
                            value={signResult.data.pubkey}
                            copyId="sig-pubkey"
                            copied={copiedAddress}
                            onCopy={copyToClipboard}
                          />
                          <ResultField
                            label="Address"
                            value={signResult.data.address}
                            copyId="sig-addr"
                            copied={copiedAddress}
                            onCopy={copyToClipboard}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {verification}
              </div>
            )}

            {activeTab === 'tools' && (
              <div className="tab-panel grid-2">
                {noirWallet && <ViewingKeyExample zcash={noirWallet.zcash} />}
                <div className="card card-compact">
                  <h2>Public key</h2>
                  <div className="form-group">
                    <label className="label">Signing Mode</label>
                    <SigningModeSelector
                      modes={PUBLIC_KEY_MODES}
                      value={publicKeyMode}
                      disabled={loadingPublicKey}
                      onChange={mode => {
                        setPublicKeyMode(mode)
                        setPublicKeyInfo(null)
                      }}
                    />
                  </div>
                  <button
                    className="btn btn-primary btn-full"
                    onClick={handleGetPublicKey}
                    disabled={loadingPublicKey}
                  >
                    {loadingPublicKey ? (
                      <>
                        <span className="spinner"></span>
                        Loading...
                      </>
                    ) : (
                      `Get Public Key (${publicKeyMode})`
                    )}
                  </button>
                  {publicKeyInfo && (
                    <div className="signature-result">
                      <ResultField
                        label="Public Key"
                        value={publicKeyInfo.pubkey}
                        copyId="pubkey"
                        copied={copiedAddress}
                        onCopy={copyToClipboard}
                      />
                      <ResultField
                        label="Address"
                        value={publicKeyInfo.address}
                        copyId="pubkey-address"
                        copied={copiedAddress}
                        onCopy={copyToClipboard}
                      />
                      {publicKeyInfo.originAddress && (
                        <ResultField
                          label="Origin Address"
                          value={publicKeyInfo.originAddress}
                          copyId="origin-address"
                          copied={copiedAddress}
                          onCopy={copyToClipboard}
                        />
                      )}
                    </div>
                  )}
                </div>

                <div className="card card-compact">
                  <h2>Public key to address</h2>
                  <form onSubmit={handleConvertPubkey} className="form-stack">
                    <div className="form-group">
                      <label className="label">Public Key (hex)</label>
                      <input
                        type="text"
                        className="input input-sm"
                        placeholder="Enter public key..."
                        value={convertForm.pubkey}
                        onChange={e => setConvertForm({ pubkey: e.target.value })}
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      className="btn btn-primary btn-full"
                      disabled={!convertForm.pubkey}
                    >
                      Convert
                    </button>
                  </form>
                  {convertResult && (
                    <div className={`message ${convertResult.success ? 'success' : 'error'}`}>
                      {convertResult.success ? (
                        <ResultField
                          label="Address"
                          value={convertResult.address || ''}
                          copyId="converted-address"
                          copied={copiedAddress}
                          onCopy={copyToClipboard}
                        />
                      ) : (
                        convertResult.error
                      )}
                    </div>
                  )}
                </div>

                <div className="card card-compact grid-span-2">
                  <h2>Lending MCA</h2>
                  <button
                    className="btn btn-primary btn-full"
                    onClick={handleCheckMca}
                    disabled={loadingMca}
                  >
                    {loadingMca ? (
                      <>
                        <span className="spinner"></span>
                        Checking...
                      </>
                    ) : (
                      'Check Lending MCA'
                    )}
                  </button>
                  {mcaError && <div className="message error">{mcaError}</div>}
                  {mcaStatus && (
                    <div className="signature-result">
                      <ResultField
                        label="MCA ID"
                        value={mcaStatus.mcaId || 'None'}
                        copyId="mca-id"
                        copied={copiedAddress}
                        onCopy={copyToClipboard}
                      />
                      <ResultField
                        label="Public Key"
                        value={mcaStatus.publicKey || 'None'}
                        copyId="mca-pk"
                        copied={copiedAddress}
                        onCopy={copyToClipboard}
                      />
                      <div className="result-item">
                        <label className="label">Signing Mode</label>
                        <code className="result-code">{mcaStatus.signingMode}</code>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'batch' && (
              <div className="tab-panel">
                <div className="card card-compact">
                  <div className="card-header">
                    <h2>Multi-wallet access</h2>
                    <div className="provider-actions">
                      <button
                        className="btn btn-primary btn-xs"
                        onClick={connect}
                        disabled={loading}
                      >
                        {loading
                          ? 'Connecting...'
                          : batchAccounts.length
                            ? 'Re-authorize'
                            : 'Connect Multiple'}
                      </button>
                      {batchAccounts.length > 0 && (
                        <button className="btn btn-secondary btn-xs" onClick={refreshBalance}>
                          Refresh Balances
                        </button>
                      )}
                      <button
                        className="btn btn-secondary btn-xs"
                        title="zcash.disconnect()"
                        onClick={disconnect}
                        disabled={loading}
                      >
                        Disconnect site
                      </button>
                    </div>
                  </div>
                  {batchAccounts.length === 0 && !error && (
                    <div className="message">No additional wallets authorized.</div>
                  )}
                  {batchAccounts.length > 0 && (
                    <div className="batch-list">
                      {batchAccounts.map(acc => {
                        const bal = batchBalances.find(b => b.id === acc.id)
                        return (
                          <div key={acc.id} className="batch-item">
                            <div className="batch-item-header">
                              <span className="batch-label">{acc.label}</span>
                              {bal && (
                                <span
                                  className={`status-badge ${bal.synced ? 'connected' : 'disconnected'}`}
                                >
                                  {bal.synced ? 'synced' : 'not synced'}
                                </span>
                              )}
                            </div>
                            <ResultField
                              label="Shielded Address"
                              value={acc.addresses.shielded}
                              copyId={`batch-zs-${acc.id}`}
                              copied={copiedAddress}
                              onCopy={copyToClipboard}
                            />
                            <ResultField
                              label="Transparent Address"
                              value={acc.addresses.transparent}
                              copyId={`batch-t-${acc.id}`}
                              copied={copiedAddress}
                              onCopy={copyToClipboard}
                            />
                            {acc.addresses.bonsai && (
                              <ResultField
                                label="Quantum-Safe Address"
                                value={acc.addresses.bonsai}
                                copyId={`batch-bonsai-${acc.id}`}
                                copied={copiedAddress}
                                onCopy={copyToClipboard}
                              />
                            )}
                            {bal?.synced && <BalanceGrid balance={bal.balance} />}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </ExampleLayout>
  )
}

export default App
