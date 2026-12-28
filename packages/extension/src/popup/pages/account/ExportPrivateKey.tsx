import { useTranslation } from '@/i18n'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getResponseErrorMessage } from '@/lib/errors'
import { useNavigate } from '../../provider/Router'
import { PageHeader } from '../../components/common/PageHeader'
import { InlineError } from '../../components/common/InlineError'
import { Button } from '../../components/ui/button'
import { WarningBox } from '../../components/ui/WarningBox'
import { WalletPasswordField } from '../../components/auth/WalletPasswordField'
import { SecretTextBlock } from '../../components/secret/SecretTextBlock'
import { CopyFeedbackIcon, CopyToast, useCopyToClipboard } from '../../components/common/CopyToast'
import { ChainIcon } from '../../components/common/ChainIcon'
import {
  accountNetworkIconChain,
  groupAccountNetworksForDisplay,
  type AccountNetworkDisplayGroup
} from '@/popup/services/account-network-presentation'
import {
  accountNetworksClient,
  type AccountNetworkView
} from '../../services/account-networks-client'
import {
  defaultPrivateKeyExportChainId,
  getPrivateKeyExportErrorMessage,
  isValidPrivateKeyExport,
  privateKeyFooterAction,
  privateKeyManageErrorMessage,
  type PrivateKeyExportFormat
} from '@/popup/services/private-key-export'
import { requestNearAccessKeyVerifyPassword } from '../near/access-keys/access-key-client'
import { nearAccessKeysPath } from '../near/access-keys/access-key-screen'

type BitcoinAddressType = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr'

const BITCOIN_TYPES = Object.freeze([
  ['p2wpkh', 'Native SegWit'],
  ['p2pkh', 'Legacy'],
  ['p2sh-p2wpkh', 'Nested SegWit'],
  ['p2tr', 'Taproot']
] as const)

function ExportNetworkIcon({ group }: { readonly group: AccountNetworkDisplayGroup }) {
  if (group.family === 'evm') {
    return (
      <span
        data-slot="chain-icon-group"
        aria-hidden="true"
        className="flex h-8 shrink-0 items-center -space-x-1"
      >
        {group.networks.slice(0, 4).map(network => (
          <ChainIcon
            key={network.chain.id}
            chain={accountNetworkIconChain(network)}
            width={16}
            height={16}
            className="rounded-[4px] ring-1 ring-card"
            showTooltip={false}
          />
        ))}
      </span>
    )
  }

  const network = group.networks[0]
  return (
    <span
      data-slot="chain-icon-group"
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white"
    >
      <ChainIcon
        chain={accountNetworkIconChain(network)}
        className="size-8 rounded-full"
        showTooltip={false}
      />
    </span>
  )
}

export function ExportPrivateKey() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const [searchParams] = useSearchParams()
  const walletId = searchParams.get('walletId') ?? ''
  const accountId = searchParams.get('accountId') ?? ''
  const requestedChain = searchParams.get('chain')
  const [networks, setNetworks] = useState<readonly AccountNetworkView[]>([])
  const [hardware, setHardware] = useState(false)
  const [chainId, setChainId] = useState('')
  const [bitcoinAddressType, setBitcoinAddressType] = useState<BitcoinAddressType>('p2wpkh')
  const [password, setPassword] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [format, setFormat] = useState<PrivateKeyExportFormat | null>(null)
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(true)
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [errorMessage, setError] = useState<string | null>(null)
  const error = errorMessage ?? (catalogLoadFailed ? t('account.unavailable') : null)
  const { copyToClipboard, showToast, copiedKey } = useCopyToClipboard()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setCatalogLoadFailed(false)
    setError(null)
    setNetworks([])
    setHardware(false)
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const account = catalog?.accounts.find(
          item => item.walletId === walletId && item.accountId === accountId
        )
        const hardwareAccount = account?.walletSource.kind === 'hardware'
        const supported =
          account?.networks.filter(
            network =>
              network.chain.family === 'evm' ||
              network.chain.family === 'bitcoin' ||
              network.chain.family === 'solana' ||
              network.chain.family === 'near'
          ) ?? []
        const visible = hardwareAccount
          ? supported.filter(network => network.chain.family === 'near')
          : supported
        setHardware(hardwareAccount)
        setNetworks(visible)
        setChainId(current =>
          visible.some(network => network.chain.id === current)
            ? current
            : defaultPrivateKeyExportChainId(visible, requestedChain)
        )
      })
      .catch(reason => {
        if (!cancelled) {
          setCatalogLoadFailed(true)
          setError(reason instanceof Error ? reason.message : null)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, walletId, loadAttempt, requestedChain])

  const networkGroups = useMemo(() => groupAccountNetworksForDisplay(networks), [networks])
  const selectedGroup = useMemo(
    () => networkGroups.find(group => group.networks.some(network => network.chain.id === chainId)),
    [chainId, networkGroups]
  )
  const selected = selectedGroup?.networks[0]
  const selectedLabel =
    selectedGroup?.family === 'evm' ? 'EVM' : selectedGroup?.networks[0]?.chain.displayName
  const hasNear = networks.some(network => network.chain.family === 'near')
  const footerAction = privateKeyFooterAction({
    hardware,
    family: selected?.chain.family
  })

  const exportKey = async () => {
    if (!selected) return
    setExporting(true)
    setError(null)
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: 'EXPORT_PRIVATE_KEY',
        walletId,
        accountId,
        chainId: selected.chain.id,
        password,
        ...(selected.chain.family === 'bitcoin' ? { bitcoinAddressType } : {})
      })
      if (
        typeof response !== 'object' ||
        response === null ||
        Array.isArray(response) ||
        (response as { success?: unknown }).success !== true
      ) {
        throw new Error(getResponseErrorMessage(response) ?? t('account.exportFailed'))
      }
      const result = (response as { result?: unknown }).result
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        throw new Error(t('account.invalidExport'))
      }
      const value = result as { privateKey?: unknown; format?: unknown }
      if (!isValidPrivateKeyExport(selected.chain.family, value)) {
        throw new Error(t('account.invalidExport'))
      }
      setPrivateKey(value.privateKey)
      setFormat(value.format)
      setPassword('')
      setVisible(false)
    } catch (reason) {
      setError(getPrivateKeyExportErrorMessage(reason))
    } finally {
      setExporting(false)
    }
  }

  const manageNearKeys = async () => {
    if (
      selected?.chain.family !== 'near' ||
      !password ||
      walletId.length === 0 ||
      accountId.length === 0
    ) {
      return
    }
    setExporting(true)
    setError(null)
    try {
      const verified = await requestNearAccessKeyVerifyPassword({
        scope: { walletId, accountId },
        password
      })
      if (!verified.ok) {
        setError(privateKeyManageErrorMessage(verified.messageKey))
        return
      }
      setPassword('')
      replace(nearAccessKeysPath({ walletId, accountId }))
    } finally {
      setExporting(false)
    }
  }

  const submitFooter = () => void (footerAction === 'manage' ? manageNearKeys() : exportKey())

  if (privateKey) {
    return (
      <div className="page-container">
        <CopyToast show={showToast} />
        <PageHeader title={t('account.privateKey')} showBack />
        <div className="page-content space-y-5">
          <WarningBox>{t('account.privateKeyWarning')}</WarningBox>
          <SecretTextBlock
            value={privateKey}
            visible={visible}
            onVisibleChange={setVisible}
            formatLabel={format ?? undefined}
            leading={selectedGroup ? <ExportNetworkIcon group={selectedGroup} /> : undefined}
            title={
              selected ? <p className="truncate text-sm font-medium">{selectedLabel}</p> : undefined
            }
          />
        </div>
        <div className="page-footer">
          <Button className="h-[45px] w-full" onClick={() => void copyToClipboard(privateKey)}>
            <CopyFeedbackIcon copied={copiedKey === 'default'} width={16} height={16} />
            {copiedKey === 'default' ? t('common.copied') : t('account.copyPrivateKey')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t(hasNear ? 'nearAccessKey.privateKeyManagement' : 'account.exportPrivateKey')}
        showBack
      />
      <div className="page-content space-y-5">
        <div>
          <p className="mb-2 text-sm text-muted">{t('portfolio.network')}</p>
          {loading ? (
            <div className="h-[46px] animate-pulse rounded-xl bg-card" />
          ) : (
            <div className="space-y-2">
              {networkGroups.map(group => {
                const network = group.networks[0]
                const isSelected = selectedGroup?.id === group.id
                const label = group.family === 'evm' ? 'EVM' : network.chain.displayName
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => setChainId(network.chain.id)}
                    className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
                      isSelected ? 'border-primary bg-card' : 'border-border bg-card'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <ExportNetworkIcon group={group} />
                      <span className="min-w-0">
                        <span className="block truncate">{label}</span>
                        {isSelected && group.family === 'near' ? (
                          <span className="mt-1 block text-xs leading-snug text-muted">
                            {t('nearAccessKey.addNewAccessKeyBody')}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span
                      className={`h-4 w-4 shrink-0 rounded-full border ${
                        isSelected ? 'border-4 border-primary' : 'border-muted'
                      }`}
                    />
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {selected?.chain.family === 'bitcoin' && (
          <div>
            <p className="mb-2 text-sm text-muted">{t('account.addressType')}</p>
            <div className="grid grid-cols-2 gap-2">
              {BITCOIN_TYPES.map(([type, label]) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setBitcoinAddressType(type)}
                  className={`rounded-xl border px-3 py-2.5 text-sm ${
                    bitcoinAddressType === type
                      ? 'border-primary/70 bg-primary/10'
                      : 'border-border bg-card'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        <WalletPasswordField
          id="private-key-export-password"
          label={t('account.enterPassword')}
          value={password}
          placeholder={t('account.walletPassword')}
          onChange={next => {
            setPassword(next)
            setError(null)
          }}
          onEnter={submitFooter}
        />
        {networks.length === 0 && !loading && !error && (
          <p className="text-sm text-muted">{t('account.noExportableAccount')}</p>
        )}
        {error && (
          <InlineError
            message={error}
            onRetry={
              catalogLoadFailed && !loading ? () => setLoadAttempt(value => value + 1) : undefined
            }
          />
        )}
      </div>
      <div className="page-footer">
        <Button
          className="h-[45px] w-full"
          disabled={
            !selected ||
            !password ||
            exporting ||
            (footerAction === 'manage' && selected.chain.family !== 'near')
          }
          isLoading={exporting}
          onClick={submitFooter}
        >
          {footerAction === 'manage' ? 'Manage Private Key' : t('account.revealPrivateKey')}
        </Button>
      </div>
    </div>
  )
}
