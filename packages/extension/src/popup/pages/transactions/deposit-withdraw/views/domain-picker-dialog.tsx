import type { DepositWithdrawModel } from '../deposit-withdraw-model'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { ExecutionAccountIcon } from '@/popup/components/account/ExecutionAccountSelector'
import { Icon } from '@iconify/react'
import { SHIELD_PROVIDERS } from '@/popup/pages/shield/model/provider-presentation'
import { ShieldProviderLogo } from '@/popup/components/portfolio/shield-providers'
import { ShieldProviderDialog } from '@/popup/components/portfolio/ShieldProviderPicker'
import { TransferBalanceOption } from '../components/transfer-balance-option'
import {
  balanceTransferDomainLabel as domainLabel,
  getTransferDomainBalanceRaw
} from '@/popup/services/private-balance-transfer'
import { formatTokenQuantity } from '@/lib/number-format'
import { getFundingBalance } from '@/core/wallet/funding-balance'

export function DomainPickerDialog({
  model,
  canChooseFixedProvider
}: {
  readonly model: DepositWithdrawModel
  readonly canChooseFixedProvider: boolean
}) {
  const {
    domainPicker,
    setDomainPicker,
    walletMode,
    walletDisplayName,
    pickerAccountName,
    oppositeDomain,
    pickerNetwork,
    receiveZec,
    zcashPublicAddress,
    zcashBalance,
    fromAddressFamily,
    pickerBalance,
    pickerAsset,
    pickerIsActive,
    canSpendPublicZec,
    pickerValue,
    selectDomain,
    receiveEntry,
    canSpendShieldedZec,
    zcashReceiveAddress,
    shieldedZecReceive,
    setSelectedAssetId,
    zcashAssetId,
    setReceiveExternal,
    setReceiveFundingSource,
    setPreferredReceiveProvider,
    externalReceive,
    canLoadShield,
    receiveAssetId,
    fixedDirection,
    nearPickerAvailable,
    shieldPickerRaw,
    loadingShieldBalances,
    providerPickerOpen,
    setProviderPickerOpen,
    fixedProvider,
    receiveProvider,
    fixedAvailableProviders,
    receiveProviders,
    setAmount,
    setMaxSelected,
    setShieldError,
    portfolio,
    catalogTokens
  } = model
  return (
    <>
      <Dialog
        open={domainPicker !== null}
        onOpenChange={open => {
          if (!open) setDomainPicker(null)
        }}
      >
        <DialogContent
          position="bottom"
          data-wallet-mode={walletMode}
          className="bg-wallet-surface p-4"
        >
          <DialogHeader className="text-left">
            <DialogTitle className="text-sm font-medium leading-[18px]">
              {domainPicker === 'from' ? 'From' : 'To'} · {walletDisplayName} · {pickerAccountName}
            </DialogTitle>
            <DialogDescription className="sr-only">Select a balance.</DialogDescription>
          </DialogHeader>
          <div aria-label={`${pickerAccountName} balances`} className="space-y-2 pb-2">
            {(['public', 'private'] as const)
              .filter(domain => domain !== oppositeDomain)
              .map(domain => {
                const address =
                  domain === 'private'
                    ? pickerNetwork?.privateExecutionAddress
                    : receiveZec
                      ? zcashPublicAddress
                      : pickerNetwork?.addresses.find(item => item.preferredForReceive)?.value
                const nativeRaw =
                  receiveZec && domain === 'public'
                    ? getFundingBalance(zcashBalance, 'transparent').available
                    : null
                return (
                  <TransferBalanceOption
                    key={domain}
                    label={`${domainLabel(domain)} account`}
                    ariaLabel={`Select ${domainLabel(domain)} account`}
                    icon={<ExecutionAccountIcon mode={domain === 'private' ? 'private' : 'main'} />}
                    address={address ?? ''}
                    addressFamily={address ? fromAddressFamily : undefined}
                    balance={
                      nativeRaw !== null
                        ? `${formatTokenQuantity(nativeRaw)} ZEC`
                        : pickerBalance(
                            pickerAsset
                              ? getTransferDomainBalanceRaw(pickerAsset.asset, domain)
                              : null
                          )
                    }
                    disabled={
                      !pickerIsActive ||
                      !address ||
                      (receiveZec && (domain === 'private' || !canSpendPublicZec))
                    }
                    selected={pickerIsActive && pickerValue === domain}
                    onSelect={() => domainPicker && selectDomain(domain, domainPicker)}
                  />
                )
              })}
            {receiveEntry && domainPicker === 'from' && receiveZec && canSpendShieldedZec && (
              <TransferBalanceOption
                label={SHIELD_PROVIDERS['zcash-shield'].detailName}
                icon={<ShieldProviderLogo provider="zcash-shield" size={18} />}
                address={zcashReceiveAddress ?? ''}
                addressFamily={zcashReceiveAddress ? fromAddressFamily : undefined}
                balance={`${formatTokenQuantity(getFundingBalance(zcashBalance, 'shielded').available)} ZEC`}
                selected={pickerIsActive && shieldedZecReceive}
                disabled={!pickerIsActive}
                onSelect={() => {
                  if (!pickerIsActive) return
                  setSelectedAssetId(zcashAssetId)
                  setReceiveExternal(false)
                  setReceiveFundingSource('shielded')
                  setPreferredReceiveProvider('near-confidential')
                  setDomainPicker(null)
                }}
              />
            )}
            {receiveEntry && domainPicker === 'from' && (
              <TransferBalanceOption
                label="External transfer"
                icon={<Icon icon="lucide:qr-code" width={20} height={20} />}
                selected={externalReceive}
                disabled={!pickerIsActive || (!canLoadShield && !zcashReceiveAddress)}
                onSelect={() => {
                  if (receiveAssetId) setSelectedAssetId(receiveAssetId)
                  setReceiveExternal(true)
                  setReceiveFundingSource('transparent')
                  setDomainPicker(null)
                }}
              />
            )}
            {!receiveEntry && !fixedDirection && (
              <div
                role="group"
                aria-labelledby="transfer-shield-providers"
                className="space-y-2 pt-2"
              >
                <p id="transfer-shield-providers" className="px-1 text-xs font-medium text-muted">
                  Shield providers
                </p>
                <TransferBalanceOption
                  label={SHIELD_PROVIDERS['near-confidential'].name}
                  icon={<ShieldProviderLogo provider="near-confidential" size={18} />}
                  selected={pickerIsActive && pickerValue === 'shield'}
                  disabled={!nearPickerAvailable}
                  balance={
                    pickerBalance(shieldPickerRaw) ?? (loadingShieldBalances ? 'Updating…' : null)
                  }
                  onSelect={() => {
                    if (nearPickerAvailable && domainPicker) selectDomain('shield', domainPicker)
                  }}
                />
                <TransferBalanceOption
                  label={SHIELD_PROVIDERS['zcash-shield'].detailName}
                  icon={<ShieldProviderLogo provider="zcash-shield" size={18} />}
                  disabled
                />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {(receiveEntry || canChooseFixedProvider) && (
        <ShieldProviderDialog
          open={providerPickerOpen}
          onClose={() => setProviderPickerOpen(false)}
          selected={fixedDirection ? fixedProvider : receiveProvider}
          available={fixedDirection ? fixedAvailableProviders : receiveProviders}
          onSelect={provider => {
            if (fixedDirection) {
              if (!fixedAvailableProviders[provider]) return
              setSelectedAssetId(zcashAssetId)
              setPreferredReceiveProvider(provider)
              setAmount('')
              setMaxSelected(false)
              setShieldError(null)
              setProviderPickerOpen(false)
              return
            }
            if (!receiveProviders[provider]) return
            if (receiveAssetId) setSelectedAssetId(receiveAssetId)
            setPreferredReceiveProvider(provider)
            setProviderPickerOpen(false)
          }}
          networks={portfolio?.chains.map(item => item.chain) ?? []}
          tokens={catalogTokens}
        />
      )}
    </>
  )
}
