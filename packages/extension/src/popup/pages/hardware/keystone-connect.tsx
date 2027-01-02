import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation } from '@/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { PasswordInput } from '../../components/auth/PasswordInput'
import { PasswordStrength } from '../../components/auth/PasswordStrength'
import { QRScanner } from '../../components/hardware/QRScanner'
import { SyncOptionsModal, type SyncStart } from '../../components/zcash/SyncOptionsModal'
import { ChainIcon } from '../../components/common/ChainIcon'
import { openModal } from '../../provider/ModalManager'
import {
  parseKeystoneConnectionAccount,
  projectKeystoneBitcoinAccounts,
  projectKeystoneMultiCoinAccounts,
  resolveKeystoneSetupPlan,
  type KeystoneConnectionAccount,
  type KeystoneChainSelection,
  type UR
} from '@/lib/keystone'
import {
  createBitcoinHardwareCredential,
  createMultiAccountsHardwareCredential,
  createZcashHardwareCredential
} from '@/core/wallet/hardware-wallet-data'
import { useWalletStore } from '@/store/wallet-store'
import { nextHardwareWalletName } from '@/lib/hardware-connect-options'
import { PASSWORD_POLICY } from '@/config/wallet'
import { getNewPasswordIssue, isNewPasswordValid } from '@/core/wallet/password-policy'
import { formatSortAddress } from '@/lib/format'
import keystoneLogo from '@/images/keystone-logo.webp'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import { logger } from '@/lib/logger'
import { MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION } from '@/lib/zcash-hardware-compatibility'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import { keystoneHardwareProvisioningClient } from '@/services/hardware/hardware-provisioning-client'
import {
  buildKeystoneNetworkBundles,
  filterKeystoneMultiAccountsPayload,
  type KeystoneNetworkBundle
} from '@/services/hardware/keystone-chain-selection'

type Step = 'networks' | 'guide' | 'scan' | 'configure' | 'success'
type ProjectedAccount =
  | ReturnType<typeof projectKeystoneMultiCoinAccounts>[number]
  | ReturnType<typeof projectKeystoneBitcoinAccounts>[number]

const chainLabels = Object.freeze({
  zcash: 'ZEC',
  bitcoin: 'BTC',
  evm: 'EVM',
  solana: 'SOL',
  tron: 'TRON',
  near: 'NEAR'
}) satisfies Readonly<Record<KeystoneChainSelection, string>>

const chainIconAliases = Object.freeze({
  zcash: 'zcash',
  bitcoin: 'bitcoin',
  evm: 'evm',
  solana: 'solana',
  tron: 'tron',
  near: 'near'
}) satisfies Readonly<Record<KeystoneChainSelection, string>>

const networkBundles = buildKeystoneNetworkBundles(__ENABLED_CHAIN_FEATURE_FLAGS__)

/** Full-tab Keystone firmware selection and account connection flow. */
export function KeystoneConnect() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const [step, setStep] = useState<Step>('networks')
  const [selectedBundleId, setSelectedBundleId] = useState<KeystoneNetworkBundle['id'] | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scannerKey, setScannerKey] = useState(0)
  const [connection, setConnection] = useState<KeystoneConnectionAccount | null>(null)
  const [projectedAccounts, setProjectedAccounts] = useState<readonly ProjectedAccount[]>([])
  const [accountIndex, setAccountIndex] = useState(0)

  const [walletName, setWalletName] = useState('Keystone Wallet 1')
  const walletNameEdited = useRef(false)
  const [syncStart, setSyncStart] = useState<SyncStart>()
  const birthdayHeight = syncStart?.height
  const [isExistingWallet, setIsExistingWallet] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const retainedV1WalletCount = useWalletStore(state => state.wallets.length)
  const [hasStorageV2Wallet, setHasStorageV2Wallet] = useState(false)
  const [walletInventoryLoading, setWalletInventoryLoading] = useState(true)
  const [walletInventoryError, setWalletInventoryError] = useState(false)
  const walletInventoryRequest = useRef(0)
  const isFirstWallet =
    !walletInventoryLoading &&
    !walletInventoryError &&
    retainedV1WalletCount === 0 &&
    !hasStorageV2Wallet
  const selectedBundle = networkBundles.find(bundle => bundle.id === selectedBundleId)
  const setupPlan = resolveKeystoneSetupPlan(
    selectedBundle && !selectedBundle.disabled ? selectedBundle.requestedNetworks : []
  )
  const selectedFirmwareProfile =
    setupPlan.status === 'compatible' ? setupPlan.firmwareProfile : null
  const guideDescription =
    selectedFirmwareProfile === 'multi-coin'
      ? t('hardware.multiCoinGuide')
      : selectedFirmwareProfile === 'bitcoin-only'
        ? t('hardware.bitcoinGuide')
        : t('hardware.zcashGuide', { version: MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION })
  const firmwareName =
    selectedFirmwareProfile === 'multi-coin'
      ? 'Multi-Coin'
      : selectedFirmwareProfile === 'bitcoin-only'
        ? 'Bitcoin-Only'
        : 'Cypherpunk'
  const finalGuideStep =
    selectedFirmwareProfile === 'multi-coin'
      ? t('hardware.showConnectionQr')
      : selectedFirmwareProfile === 'bitcoin-only'
        ? t('hardware.selectBitcoin')
        : t('hardware.selectZcash')
  const scanDescription =
    selectedFirmwareProfile === 'cypherpunk' ? t('hardware.scanZcash') : t('hardware.scanAccount')

  const loadWalletInventory = useCallback(async () => {
    const request = ++walletInventoryRequest.current
    setWalletInventoryLoading(true)
    setWalletInventoryError(false)
    try {
      const catalog = await accountNetworksClient.getCatalog()
      if (request !== walletInventoryRequest.current) return
      setHasStorageV2Wallet((catalog?.accounts.length ?? 0) > 0)
      if (catalog && !walletNameEdited.current)
        setWalletName(nextHardwareWalletName('keystone', catalog.accounts))
    } catch {
      if (request !== walletInventoryRequest.current) return
      setWalletInventoryError(true)
    } finally {
      if (request === walletInventoryRequest.current) setWalletInventoryLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadWalletInventory()
    return () => {
      walletInventoryRequest.current += 1
    }
  }, [loadWalletInventory])

  const projectedAccountIndexes = useMemo(
    () =>
      [...new Set(projectedAccounts.map(account => account.accountIndex))].sort((a, b) => a - b),
    [projectedAccounts]
  )

  const handleBack = () => {
    if (step === 'configure') setStep('scan')
    else if (step === 'scan') setStep('guide')
    else if (step === 'guide') setStep('networks')
    else if (step === 'networks') replace('/hardware/connect')
  }

  const handleScan = (ur: UR) => {
    try {
      if (!selectedFirmwareProfile) throw new Error('Select a Keystone setup first')
      const parsed = parseKeystoneConnectionAccount(selectedFirmwareProfile, ur)
      const accounts =
        parsed.firmwareProfile === 'multi-coin'
          ? projectKeystoneMultiCoinAccounts(
              filterKeystoneMultiAccountsPayload(
                parsed.accountExport,
                selectedBundle?.requestedNetworks ?? []
              ),
              DEFAULT_NETWORK
            )
          : parsed.firmwareProfile === 'bitcoin-only'
            ? projectKeystoneBitcoinAccounts(parsed.accountExport, DEFAULT_NETWORK)
            : []
      setConnection(parsed)
      setProjectedAccounts(accounts)
      setAccountIndex(0)
      setScanError(null)
      setStep('configure')
    } catch {
      setConnection(null)
      setProjectedAccounts([])
      setScanError(t('hardware.incompatibleQr'))
      setScannerKey(k => k + 1)
    }
  }

  const handlePickBirthday = async () => {
    const result = await openModal<SyncStart | undefined>({
      title: t('hardware.syncOptions'),
      body: (resolve, close) => (
        <SyncOptionsModal
          initialSelection={syncStart}
          onConfirm={selection => {
            resolve(selection)
            close()
          }}
        />
      )
    })
    if (result) {
      setIsExistingWallet(true)
      setSyncStart(result)
    }
  }

  const passwordIssue = password ? getNewPasswordIssue(password) : null
  const passwordLength = { min: PASSWORD_POLICY.MIN_LENGTH, max: PASSWORD_POLICY.MAX_LENGTH }
  const passwordValid =
    !isFirstWallet || (isNewPasswordValid(password) && password === confirmPassword)
  const canCreate =
    !!connection &&
    (connection.firmwareProfile === 'cypherpunk' || projectedAccounts.length > 0) &&
    !walletInventoryLoading &&
    !walletInventoryError &&
    walletName.trim().length > 0 &&
    passwordValid &&
    !isCreating

  const handleCreate = async () => {
    if (!connection || !canCreate) return

    setIsCreating(true)
    setCreateError(null)
    try {
      if (connection.firmwareProfile === 'cypherpunk') {
        const account = connection.accountExport.accounts[accountIndex]
        await keystoneHardwareProvisioningClient.provision({
          credential: createZcashHardwareCredential({
            ufvk: account.ufvk,
            seedFingerprintHex: connection.accountExport.seedFingerprintHex,
            accountHdIndex: account.index
          }),
          displayName: walletName.trim(),
          ...(birthdayHeight === undefined ? {} : { birthdayHeight }),
          ...(isFirstWallet ? { password } : {})
        })
      } else {
        const credential =
          connection.firmwareProfile === 'multi-coin'
            ? createMultiAccountsHardwareCredential(
                filterKeystoneMultiAccountsPayload(
                  connection.accountExport,
                  selectedBundle?.requestedNetworks ?? []
                )
              )
            : createBitcoinHardwareCredential(connection.accountExport, connection.firmwareProfile)
        await keystoneHardwareProvisioningClient.provision({
          credential,
          displayName: walletName.trim(),
          ...(isFirstWallet ? { password } : {})
        })
      }
      setStep('success')
    } catch (e) {
      const message = formatHardwareSigningError(e)
      logger.error(`[Hardware connection] Keystone provisioning failed: ${message}`)
      setCreateError(t('hardware.keystoneImportFailed'))
    } finally {
      setIsCreating(false)
    }
  }

  return (
    <div className="page-container page-container--tab">
      <PageHeader
        title={
          step === 'networks'
            ? t('hardware.chooseNetworks')
            : step === 'guide'
              ? t('onboarding.connectHardwareWallet')
              : t('hardware.connectKeystone')
        }
        showBack={step !== 'success'}
        onBack={handleBack}
      />

      {step === 'networks' && (
        <>
          <div className="page-content">
            <img src={keystoneLogo} alt="Keystone" className="h-7 w-auto mt-1 mb-5" />

            <div
              className="space-y-2"
              role="radiogroup"
              aria-label={t('hardware.keystoneNetworks')}
            >
              {networkBundles.map(bundle => (
                <KeystoneNetworkBundleCard
                  key={bundle.id}
                  bundle={bundle}
                  selected={selectedBundleId === bundle.id}
                  onSelect={() => setSelectedBundleId(bundle.id)}
                />
              ))}
            </div>
          </div>

          <div className="page-footer">
            <Button
              onClick={() => setStep('guide')}
              disabled={setupPlan.status !== 'compatible'}
              className="w-full h-[45px]"
            >
              {t('common.continue')}
            </Button>
          </div>
        </>
      )}

      {step === 'guide' && (
        <>
          <div className="page-content">
            <img src={keystoneLogo} alt="Keystone" className="h-7 w-auto mt-2 mb-8" />

            <p className="text-sm text-muted mb-8">{guideDescription}</p>

            <p className="text-sm font-semibold mb-4">{t('hardware.instructions')}</p>
            <div className="space-y-3">
              <GuideStep
                icon="lucide:lock"
                text={t('hardware.unlockKeystone', { name: firmwareName })}
              />
              <GuideStep icon="lucide:menu" text={t('hardware.tapMenu')} />
              <GuideStep icon="lucide:link-2" text={t('hardware.tapConnect')} />
              <GuideStep icon="lucide:scan-line" text={finalGuideStep} />
            </div>
          </div>
          <div className="page-footer">
            <Button onClick={() => setStep('scan')} className="w-full h-[45px]">
              <Icon icon="lucide:camera" width={16} height={16} className="mr-2" />
              {t('hardware.readyToScan')}
            </Button>
          </div>
        </>
      )}

      {step === 'scan' && (
        <div className="page-content">
          <p className="text-sm text-muted text-center mb-4">{scanDescription}</p>
          <QRScanner key={scannerKey} onScan={handleScan} />
          {scanError && <p className="text-xs text-danger text-center mt-3">{scanError}</p>}
        </div>
      )}

      {step === 'configure' && connection && (
        <>
          <div className="page-content">
            <div className="flex items-center gap-3 p-4 bg-card rounded-xl mb-5">
              <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                <Icon icon="lucide:check-circle" width={20} height={20} className="text-primary" />
              </div>
              <div className="min-w-0">
                <p className="font-medium text-sm">{t('hardware.keystoneDetected')}</p>
                <p className="text-xs text-muted truncate">
                  {t('hardware.fingerprint', {
                    fingerprint: formatSortAddress(
                      connection.firmwareProfile === 'cypherpunk'
                        ? connection.accountExport.seedFingerprintHex
                        : connection.accountExport.masterFingerprintHex
                    )
                  })}
                </p>
              </div>
            </div>

            {connection.firmwareProfile === 'cypherpunk' &&
              connection.accountExport.accounts.length > 1 && (
                <div className="mb-5">
                  <label className="block text-sm text-muted mb-2">{t('portfolio.account')}</label>
                  <div className="space-y-2">
                    {connection.accountExport.accounts.map((account, i) => (
                      <button
                        key={account.index}
                        onClick={() => setAccountIndex(i)}
                        className={`w-full flex items-center justify-between p-3 rounded-xl border text-left transition-colors ${
                          i === accountIndex
                            ? 'border-primary bg-primary/5'
                            : 'border-border bg-card hover:border-muted'
                        }`}
                      >
                        <span className="text-sm">
                          {account.name || t('hardware.accountNumber', { index: account.index })}
                        </span>
                        <span className="text-xs text-muted font-mono">
                          {formatSortAddress(account.ufvk)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {connection.firmwareProfile !== 'cypherpunk' && (
              <div className="mb-5 rounded-xl border border-border bg-card/40 p-3">
                <p className="text-sm font-medium">
                  {projectedAccountIndexes.length === 1
                    ? t('hardware.accountDetected')
                    : t('hardware.accountsDetected', { count: projectedAccountIndexes.length })}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {Array.from(
                    new Set(projectedAccounts.map(account => chainLabels[account.family]))
                  ).join(', ')}
                </p>
              </div>
            )}

            <div className="mb-5">
              <label className="block text-sm text-muted mb-2">{t('account.walletName')}</label>
              <Input
                value={walletName}
                onChange={e => {
                  walletNameEdited.current = true
                  setWalletName(e.target.value)
                }}
                placeholder={t('account.enterWalletName')}
                className="h-[45px]"
              />
            </div>

            {connection.firmwareProfile === 'cypherpunk' && (
              <div className="mb-5">
                <label className="block text-sm text-muted mb-2">
                  {t('hardware.walletHistory')}
                </label>
                <div className="space-y-2">
                  <OptionCard
                    selected={!isExistingWallet}
                    title={t('hardware.newWallet')}
                    description={t('hardware.noTransactions')}
                    onClick={() => {
                      setIsExistingWallet(false)
                      setSyncStart(undefined)
                    }}
                  />
                  <OptionCard
                    selected={isExistingWallet}
                    title={t('hardware.existingWallet')}
                    description={
                      isExistingWallet && birthdayHeight
                        ? t('hardware.syncFromBlock', { height: birthdayHeight.toLocaleString() })
                        : t('hardware.pickCreationDate')
                    }
                    onClick={handlePickBirthday}
                  />
                </div>
              </div>
            )}

            {isFirstWallet && (
              <div className="space-y-4 mb-5">
                <p className="text-sm text-muted">{t('onboarding.importPasswordDescription')}</p>
                <PasswordInput
                  value={password}
                  onChange={setPassword}
                  placeholder={t('onboarding.passwordLength', passwordLength)}
                  error={
                    passwordIssue ? t(`onboarding.${passwordIssue}`, passwordLength) : undefined
                  }
                />
                <PasswordStrength password={password} />
                <PasswordInput
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  placeholder={t('onboarding.confirmPasswordPlaceholder')}
                  error={
                    confirmPassword && password !== confirmPassword
                      ? t('onboarding.passwordsMismatch')
                      : undefined
                  }
                />
              </div>
            )}

            {walletInventoryError && (
              <InlineError
                className="mb-5"
                message={t('hardware.verifyWalletsFailed')}
                onRetry={() => void loadWalletInventory()}
              />
            )}

            {createError && (
              <div className="p-3 rounded-lg bg-danger/10 text-danger text-sm">{createError}</div>
            )}
          </div>

          <div className="page-footer">
            <Button
              onClick={handleCreate}
              disabled={!canCreate}
              isLoading={isCreating}
              className="w-full h-[45px]"
            >
              {isCreating ? t('onboarding.creatingWallet') : t('hardware.connectWallet')}
            </Button>
          </div>
        </>
      )}

      {step === 'success' && (
        <>
          <div className="page-content flex flex-col items-center justify-center">
            <div className="w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center mb-6">
              <Icon icon="lucide:check" width={40} height={40} className="text-primary" />
            </div>
            <h2 className="text-base font-semibold mb-2">{t('hardware.keystoneConnected')}</h2>
            <p className="text-sm text-muted text-center">{t('hardware.walletReady')}</p>
          </div>
          <div className="page-footer">
            <Button className="h-[45px] w-full" onClick={() => window.close()}>
              {t('common.done')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function KeystoneNetworkBundleCard({
  bundle,
  selected,
  onSelect
}: {
  bundle: KeystoneNetworkBundle
  selected: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const name =
    bundle.id === 'multi-chain'
      ? bundle.requestedNetworks.length === 1 && bundle.requestedNetworks[0] === 'evm'
        ? t('hardware.evmNetworks')
        : t('hardware.multiChain')
      : bundle.id === 'bitcoin-only'
        ? t('hardware.bitcoinOnly')
        : bundle.name
  const firmware =
    bundle.id === 'zcash'
      ? `${t('hardware.firmware', { name: 'Cypherpunk' })} ${MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION}+`
      : t('hardware.firmware', {
          name: bundle.id === 'multi-chain' ? 'Multi-Coin' : 'Bitcoin-Only'
        })
  return (
    <button
      type="button"
      role="radio"
      onClick={onSelect}
      disabled={bundle.disabled}
      aria-label={bundle.disabled ? `${name}, ${t('common.comingSoon')}` : name}
      aria-checked={selected}
      className={`flex min-h-[86px] w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-default disabled:opacity-100 disabled:text-muted disabled:hover:border-border ${
        selected ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-white/20'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{name}</p>
        <p className="mt-0.5 text-xs text-muted">{firmware}</p>
        {bundle.disabled ? (
          <p className="mt-1 text-xs text-muted">{t('common.comingSoon')}</p>
        ) : (
          <>
            <p className="mt-0.5 text-[11px] text-muted/80">
              {bundle.requestedNetworks.map(chain => chainLabels[chain]).join(', ')}
            </p>
            <div className="mt-2 flex items-center gap-3">
              <ChainIconStack chains={bundle.requestedNetworks} />
            </div>
            {bundle.comingSoonNetworks.length > 0 && (
              <p className="mt-2 text-[11px] text-muted/70">
                {bundle.comingSoonNetworks.map(chain => chainLabels[chain]).join(', ')} ·{' '}
                {t('common.comingSoon')}
              </p>
            )}
          </>
        )}
      </div>
      <div
        className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${
          selected ? 'border-primary bg-primary text-background' : 'border-white/20'
        }`}
        aria-hidden="true"
      >
        {selected && <Icon icon="lucide:check" width={13} height={13} />}
      </div>
    </button>
  )
}

function ChainIconStack({ chains }: { chains: readonly KeystoneChainSelection[] }) {
  const { t } = useTranslation()
  const visibleChains = chains.slice(0, 4)
  const remaining = Math.max(0, chains.length - visibleChains.length)

  return (
    <div
      className="flex items-center -space-x-2"
      aria-label={t('hardware.supportedNetworks', { count: chains.length })}
    >
      {visibleChains.map(chain => (
        <ChainIcon
          key={chain}
          chain={chainIconAliases[chain]}
          showTooltip={false}
          className="size-7 rounded-full border-2 border-card bg-card"
        />
      ))}
      {remaining > 0 && (
        <span
          className="flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-card bg-accent px-1.5 text-[9px] font-medium text-foreground"
          aria-label={
            remaining === 1
              ? t('hardware.oneMoreNetwork')
              : t('hardware.moreNetworks', { count: remaining })
          }
        >
          +{remaining}
        </span>
      )}
    </div>
  )
}

function GuideStep({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
        <Icon icon={icon} width={18} height={18} className="text-foreground" />
      </div>
      <p className="text-sm font-medium">{text}</p>
    </div>
  )
}

function OptionCard({
  selected,
  title,
  description,
  onClick
}: {
  selected: boolean
  title: string
  description: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-start gap-3 p-3 rounded-xl border text-left transition-colors ${
        selected ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-muted'
      }`}
    >
      <div
        className={`w-4 h-4 mt-0.5 rounded-full border-2 shrink-0 flex items-center justify-center ${
          selected ? 'border-primary' : 'border-muted'
        }`}
      >
        {selected && <div className="w-2 h-2 rounded-full bg-primary" />}
      </div>
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted mt-0.5">{description}</p>
      </div>
    </button>
  )
}
