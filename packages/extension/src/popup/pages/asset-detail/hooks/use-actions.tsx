import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import type { ActivityItem } from '@/core/activity'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { useNavigate } from '@/popup/provider/Router'
import { openModal } from '@/popup/provider/ModalManager'
import { MultichainActivityDetail } from '@/popup/components/transaction/MultichainActivityDetail'
import {
  migrationAddresses,
  migrationEntryState,
  migrationPath,
  type MigrationSource
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import type { BalanceTransferIntent } from '@/services/confidential/private-balance-transfer'
import {
  buildShieldActionPath,
  SHIELD_ACTIONS
} from '@/services/confidential/shield-action-selection'
import {
  shieldFundsPath,
  type ShieldFundsDirection
} from '@/services/confidential/shield-funds-route'
import type { AssetDomain, ShieldProvider } from '@/services/portfolio/asset-domains'
import type { FundingSource } from '@/types/wallet'
import type { AssetDetailBalances } from './use-balances'
import type { AssetDetailScope } from './use-scope'
import {
  buildAddressListPath,
  buildAssetDetailDomainPath,
  buildAssetDetailInfoPath,
  buildPrivateTransferPath,
  buildReceivePath,
  buildSendPath,
  buildSwapPath,
  buildZcashSendPath
} from '../utils/actions'
import type { PublicZcashSource } from '../utils/display'

export function useActions(scope: AssetDetailScope, balances: AssetDetailBalances) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const { copyToClipboard, showToast, isCopied, copyFailed } = useCopyToClipboard()
  const [bitcoinAccountAction, setBitcoinAccountAction] = useState<{
    scope: string
    error: string | null
  } | null>(null)
  const [privateCopy, setPrivateCopy] = useState<{ scope: string; address: string } | null>(null)
  const bitcoinAccountSwitching =
    bitcoinAccountAction?.scope === scope.detailScopeKey && bitcoinAccountAction.error === null
  const bitcoinAccountError =
    bitcoinAccountAction?.scope === scope.detailScopeKey ? bitcoinAccountAction.error : null
  const privateCopyAddress =
    privateCopy?.scope === scope.detailScopeKey ? privateCopy.address : null

  useEffect(() => {
    setPrivateCopy(null)
  }, [scope.detailScopeKey])

  const selectDetailMode = (domain: AssetDomain) => {
    navigate(buildAssetDetailDomainPath(scope.searchParams, domain), { replace: true })
  }

  const handlePrivateTransfer = (intent: BalanceTransferIntent) => {
    if (!scope.asset || !scope.canMovePrivate) return
    const moveAssetHint = {
      scope: `${scope.currentNetwork}:${scope.effectiveWalletId ?? ''}:${scope.effectiveAccountId ?? ''}:${scope.chainEndpointRuntimeKey}`,
      assetId: scope.asset.asset.id,
      symbol: scope.asset.metadata.symbol,
      iconUrl: scope.asset.metadata.iconUrl
    }
    navigate(buildPrivateTransferPath(scope.asset.asset.id, intent), {
      state: { moveAssetHint }
    })
  }

  const handleSend = (
    domain: 'public' | 'private' = balances.actionDomain,
    source: PublicZcashSource = 'transparent'
  ) => {
    if (!scope.asset || !scope.chain || !balances.canSend) return
    if (domain === 'private' && scope.privateTransferEligible) {
      handlePrivateTransfer('withdraw')
      return
    }
    if (scope.chain.chain.family === 'zcash') {
      navigate(
        buildZcashSendPath({
          source,
          originPath: scope.sendOriginPath,
          walletId: scope.effectiveWalletId,
          accountId: scope.effectiveAccountId
        }),
        { state: { sendOriginHistory: scope.sendOriginHistory } }
      )
      return
    }
    navigate(
      buildSendPath({
        assetId: scope.asset.asset.id,
        originPath: scope.sendOriginPath,
        walletId: scope.effectiveWalletId,
        accountId: scope.effectiveAccountId,
        domain,
        chainFamily: scope.chain.chain.family
      }),
      {
        state: {
          walletId: scope.effectiveWalletId,
          accountId: scope.effectiveAccountId,
          sendOriginHistory: scope.sendOriginHistory
        }
      }
    )
  }

  const handleReceive = (modeOrSource: 'public' | 'incognito' | PublicZcashSource = 'public') => {
    const mode = modeOrSource === 'incognito' ? 'incognito' : 'public'
    const source =
      modeOrSource === 'public' || modeOrSource === 'incognito' ? undefined : modeOrSource
    if (
      !scope.chain ||
      !scope.asset ||
      !balances.canReceive ||
      !scope.effectiveWalletId ||
      !scope.effectiveAccountId
    )
      return
    navigate(
      buildReceivePath({
        walletId: scope.effectiveWalletId,
        accountId: scope.effectiveAccountId,
        chainId: scope.chain.chain.id,
        assetId: scope.asset.asset.id,
        mode,
        fundingSource: source
      })
    )
  }

  const handleBitcoinAccountChange = async (addressType: BitcoinSupportedAddressType) => {
    if (
      !scope.effectiveWalletId ||
      !scope.effectiveAccountId ||
      scope.accountContextChanging ||
      bitcoinAccountSwitching
    )
      return
    const action = { scope: scope.detailScopeKey, error: null }
    setBitcoinAccountAction(action)
    try {
      await balances.setActiveAddressType(addressType)
      setBitcoinAccountAction(current => (current === action ? null : current))
    } catch {
      setBitcoinAccountAction(current =>
        current === action ? { ...action, error: t('portfolio.bitcoinSwitchFailed') } : current
      )
    }
  }

  const handleSwap = (
    domain: 'public' | 'private' = balances.actionDomain,
    fundingSource: FundingSource = balances.zcashFundingSource
  ) => {
    if (!scope.asset || !balances.canSwap || (domain === 'private' && !balances.canSwapPrivate))
      return
    navigate(
      buildSwapPath({
        assetId: scope.asset.asset.id,
        walletId: scope.effectiveWalletId,
        accountId: scope.effectiveAccountId,
        domain,
        chainFamily: scope.chain?.chain.family,
        fundingSource
      })
    )
  }

  const handleShieldAction = (action: 'send' | 'receive' | 'swap', provider?: ShieldProvider) => {
    if (!scope.asset || !scope.chain) return
    if (scope.confidentialOnlyDetail && !scope.canUseNearConfidential) return
    const preferNativeSwap =
      action === 'swap' &&
      balances.canSwapNativeZec &&
      (!scope.canUseNearConfidential ||
        !scope.nearConfidentialZec ||
        BigInt(scope.nearConfidentialZec.availableRaw) === 0n)
    const useNative =
      preferNativeSwap ||
      (action !== 'swap' && scope.chain.chain.family === 'zcash' && !scope.canUseNearConfidential)
    const defaultProvider = scope.confidentialOnlyDetail
      ? 'near-confidential'
      : useNative
        ? 'zcash-shield'
        : undefined
    navigate(
      buildShieldActionPath(action, {
        provider: provider ?? defaultProvider,
        assetId: scope.asset.asset.id,
        account: scope.effectiveAccount,
        originPath: scope.sendOriginPath
      }),
      action === 'send' ? { state: { sendOriginHistory: scope.sendOriginHistory } } : undefined
    )
  }

  const handleShieldFunds = (direction: ShieldFundsDirection) => {
    if (!scope.asset || !scope.chain) return
    const useNative =
      scope.chain.chain.family === 'zcash' &&
      !scope.confidentialOnlyDetail &&
      (direction === 'shield'
        ? balances.nativeZcash.canShield
        : balances.nativeZcash.canSendShield &&
          (BigInt(balances.categories?.raw.shield ?? '0') > 0n ||
            !scope.nearConfidentialZec ||
            BigInt(scope.nearConfidentialZec.availableRaw) === 0n))
    const provider = useNative ? 'zcash-shield' : 'near-confidential'
    const nearConfidentialFunds =
      provider === 'near-confidential' &&
      scope.nearConfidentialAuthorized &&
      (Boolean(scope.confidentialOnlyDetail) ||
        scope.chain.chain.family === 'near' ||
        (balances.detailMode === 'shield' && direction === 'unshield'))
    if (useNative || scope.hasConfidentialCapability || nearConfidentialFunds)
      navigate(shieldFundsPath(direction, scope.asset.asset.id, provider))
  }

  const handleActivityClick = useCallback(
    async (item: ActivityItem) => {
      await openModal({
        showCloseButton: true,
        body: (resolve: (value: unknown) => void, close: () => void) => (
          <MultichainActivityDetail
            item={item}
            network={scope.currentNetwork}
            portfolio={scope.visibleModel}
            accountNetworks={scope.storageV2Account?.networks}
            perspective={{ viewedDomain: balances.activityFilterDomain }}
            onClose={() => {
              close()
              resolve(undefined)
            }}
            onContinueSwap={transactionId =>
              navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
            }
          />
        )
      })
    },
    [
      scope.currentNetwork,
      scope.visibleModel,
      navigate,
      scope.storageV2Account?.networks,
      balances.activityFilterDomain
    ]
  )

  const migrationAccount = scope.currentWallet?.accounts.find(
    account => account.id === scope.currentAccountId
  )
  const migrationActions = (source: MigrationSource) => {
    if (
      !scope.requestedChainEnabled ||
      scope.accountContextChanging ||
      scope.effectiveWalletId !== scope.currentWalletId ||
      scope.effectiveAccountId !== scope.currentAccountId ||
      !migrationAddresses(scope.currentNetwork, scope.currentWallet, migrationAccount, source) ||
      Number(getFundingBalance(scope.cachedZcashBalance, source).available) <= 0
    )
      return []
    return [
      {
        action: 'quantum-safe' as const,
        label: t('portfolio.moveToQuantumSafe'),
        onClick: () =>
          navigate(migrationPath(source), { state: migrationEntryState(scope.location) })
      }
    ]
  }

  const confidentialActions = () => {
    if (!scope.asset || !scope.canUseNearConfidential) return []
    return SHIELD_ACTIONS.map(({ action, labelKey }) => ({
      action,
      label: t(labelKey),
      onClick: () => handleShieldAction(action, 'near-confidential')
    }))
  }

  const accountActions = (domain: 'public' | 'private') => [
    ...(domain === 'public'
      ? [
          {
            action: 'send' as const,
            label: t('common.send'),
            disabled: !balances.canSend,
            onClick: () => handleSend(domain)
          },
          {
            action: 'receive' as const,
            label: t('portfolio.receive'),
            disabled: !balances.canReceive,
            onClick: () => handleReceive()
          }
        ]
      : []),
    ...(domain === 'private'
      ? [
          {
            action: 'deposit' as const,
            label: t('portfolio.deposit'),
            disabled: !scope.canMovePrivate,
            onClick: () => handlePrivateTransfer('deposit')
          },
          {
            action: 'withdraw' as const,
            label: t('portfolio.withdraw'),
            disabled: !scope.canMovePrivate,
            onClick: () => handlePrivateTransfer('withdraw')
          }
        ]
      : []),
    {
      action: 'swap' as const,
      label: t('portfolio.swap'),
      disabled: domain === 'private' ? !balances.canSwapPrivate : !balances.canSwap,
      onClick: () => handleSwap(domain)
    }
  ]

  const nativeShieldActions = () =>
    SHIELD_ACTIONS.map(({ action, labelKey }) => ({
      action,
      label: t(labelKey),
      disabled:
        action === 'receive'
          ? !balances.canReceive
          : action === 'swap'
            ? !balances.canSwapNativeZec
            : !balances.nativeZcash.canSendShield,
      onClick: () => handleShieldAction(action, 'zcash-shield')
    }))

  const publicZcashActions = (source: PublicZcashSource, address: string | undefined) => {
    const receive = {
      action: 'receive' as const,
      label: t('portfolio.receiveAtFunding', { source: balances.zcashFundingLabels[source] }),
      disabled: !balances.canReceive || !address,
      onClick: () => handleReceive(source)
    }
    if (!address || getFundingSourceUnavailableReason(balances.zcashKeySource, source))
      return [receive]
    return [
      {
        action: 'send' as const,
        label: t('portfolio.sendFromFunding', { source: balances.zcashFundingLabels[source] }),
        disabled: !balances.canSend,
        onClick: () => handleSend('public', source)
      },
      receive,
      ...(source === 'transparent'
        ? [
            {
              action: 'shield' as const,
              label: t('portfolio.shieldFromFunding', {
                source: balances.zcashFundingLabels.transparent
              }),
              disabled: !balances.canSend,
              onClick: () => handleShieldFunds('shield')
            },
            ...migrationActions(source)
          ]
        : []),
      {
        action: 'swap' as const,
        label: t('portfolio.swapFromFunding', { source: balances.zcashFundingLabels[source] }),
        disabled: !balances.canSwap,
        onClick: () => handleSwap('public', source)
      }
    ]
  }

  const copyAddress = (address: string, label: string, privateAddress = false) => {
    if (privateAddress) setPrivateCopy({ scope: scope.detailScopeKey, address })
    else void copyToClipboard(address, label)
  }

  const confirmPrivateCopy = () => {
    if (!privateCopyAddress) return
    void copyToClipboard(privateCopyAddress, 'Incognito', { toastOnSuccess: true }).then(copied => {
      if (copied) setPrivateCopy(current => (current === privateCopy ? null : current))
    })
  }

  const openTokenInfo = () => {
    navigate(buildAssetDetailInfoPath(scope.searchParams))
  }

  const openAddressList = () => {
    if (!scope.effectiveWalletId || !scope.effectiveAccountId) return
    navigate(buildAddressListPath(scope.effectiveWalletId, scope.effectiveAccountId))
  }

  return {
    goBack,
    showToast,
    copyFailed,
    isCopied,
    bitcoinAccountSwitching,
    bitcoinAccountError,
    privateCopyAddress,
    selectDetailMode,
    handlePrivateTransfer,
    handleSend,
    handleReceive,
    handleBitcoinAccountChange,
    handleSwap,
    handleShieldAction,
    handleShieldFunds,
    handleActivityClick,
    migrationActions,
    confidentialActions,
    accountActions,
    nativeShieldActions,
    publicZcashActions,
    copyAddress,
    copyToClipboard,
    confirmPrivateCopy,
    closePrivateCopy: () => setPrivateCopy(null),
    openTokenInfo,
    openAddressList
  }
}

export type AssetDetailActions = ReturnType<typeof useActions>
