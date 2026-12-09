import { ChainSelector } from '@/popup/components/common/ChainSelector'
import type { DepositWithdrawModel } from '../deposit-withdraw-model'
import { ShieldTokenPicker } from '@/popup/components/tokens/token-picker/shield'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenSelectorDialog } from '@/popup/components/tokens/token-picker/token-selector-dialog'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import type { TransferPickerRow } from '../types'
import { formatBaseUnitAmount, formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { transferAssetSearch } from '../types'

export function AssetSelectorDialogs({ model }: { readonly model: DepositWithdrawModel }) {
  const {
    shieldAssetPicker,
    assetPickerOpen,
    startsWithPicker,
    explicitAssetSelection,
    exitForm,
    setAssetPickerOpen,
    connectShieldRequired,
    shieldBalanceError,
    shieldConnecting,
    connectShield,
    fixedDirection,
    fixedNearZecWithdraw,
    zcashAssetId,
    fixedAssetId,
    receiveEntry,
    receiveAssetId,
    selected,
    symbol,
    intent,
    externalReceive,
    shieldEntry,
    from,
    to,
    receiveFundingSource,
    withdrawalReady,
    routerNavigate,
    userEditedMove,
    setSelectedAssetId,
    setFrom,
    setTo,
    setPreferredReceiveProvider,
    setReceiveFundingSource,
    setDestinationAssetId,
    setAmount,
    setMaxSelected,
    setShieldError,
    pickerRows,
    loadState,
    groupedAssetPicker,
    withdrawalPicker,
    getTokenPickerBalance,
    balancesHidden,
    canSelectTargetNetwork,
    networkPickerOpen,
    setNetworkPickerOpen,
    destinationNetworkOptions,
    targetAsset,
    networkAssets,
    supportedPair
  } = model
  return (
    <>
      {shieldAssetPicker ? (
        <TokenSelectorDialog
          open={assetPickerOpen}
          onOpenChange={open => {
            if (!open && startsWithPicker && !explicitAssetSelection.current) exitForm()
            else setAssetPickerOpen(open)
          }}
          title="Select asset"
        >
          {connectShieldRequired ? (
            <TransactionNotice
              className="mb-2"
              message={shieldBalanceError}
              retryLabel="Connect"
              retrying={shieldConnecting}
              onRetry={() => void connectShield()}
            />
          ) : null}
          <ShieldTokenPicker
            purpose="transfer"
            selectedKey={
              fixedDirection
                ? fixedNearZecWithdraw
                  ? `near-confidential:${zcashAssetId}`
                  : (fixedAssetId ?? undefined)
                : receiveEntry
                  ? (receiveAssetId ?? undefined)
                  : selected?.asset.asset.id
            }
            transfer={{
              direction: fixedDirection ?? undefined,
              intent,
              receive: receiveEntry,
              externalReceive,
              shieldEntry,
              from,
              to,
              receiveFundingSource
            }}
            emptyAction={
              withdrawalReady
                ? {
                    label: fixedDirection ? 'Shield First' : 'Deposit First',
                    onClick: () =>
                      routerNavigate(
                        fixedDirection
                          ? '/shield'
                          : '/transfer?intent=deposit&mode=private&from=public&to=private',
                        { replace: true }
                      )
                  }
                : undefined
            }
            emptyMessage="No assets available"
            onSelect={selection => {
              userEditedMove.current = true
              explicitAssetSelection.current = true
              setSelectedAssetId(selection.assetId)
              if (fixedDirection) {
                if (selection.assetId === zcashAssetId) {
                  if (fixedDirection === 'shield') setFrom('public')
                  else setTo('public')
                }
                if (selection.provider) setPreferredReceiveProvider(selection.provider)
              }
              if (receiveEntry && selection.assetId !== zcashAssetId) {
                setReceiveFundingSource('transparent')
              }
              setDestinationAssetId(null)
              setAmount('')
              setMaxSelected(false)
              setShieldError(null)
              setAssetPickerOpen(false)
            }}
          />
        </TokenSelectorDialog>
      ) : (
        <TokenSelectorDialog<TransferPickerRow>
          open={assetPickerOpen}
          onOpenChange={open => {
            if (!open && startsWithPicker && !explicitAssetSelection.current) exitForm()
            else setAssetPickerOpen(open)
          }}
          title="Select asset"
          networks={Array.from(
            new Map(pickerRows.map(item => [item.chain.chain.id, item.chain])).values()
          ).map(chain => ({
            id: chain.chain.id,
            label: chain.chain.displayName,
            iconChain: resolveChainIconAlias(
              chain.chain.family,
              chain.chain.displayName,
              chain.chain.id
            )
          }))}
          selectedKey={selected?.asset.asset.id}
          rows={pickerRows}
          adapter={transferAssetSearch}
          loading={loadState === 'loading'}
          visibility={
            groupedAssetPicker
              ? {
                  policy: withdrawalPicker ? 'withdrawal' : 'grouped',
                  balance: getTokenPickerBalance
                }
              : undefined
          }
          isDisabled={item => withdrawalPicker && BigInt(item.sourceRaw) === 0n}
          emptyAction={
            withdrawalReady
              ? {
                  label: 'Deposit First',
                  onClick: () =>
                    routerNavigate('/transfer?intent=deposit&mode=private&from=public&to=private', {
                      replace: true
                    })
                }
              : undefined
          }
          toItem={item => ({
            key: item.asset.asset.id,
            symbol: formatSymbol(item.asset.metadata.symbol),
            icon: (
              <TokenIcon
                assetId={item.asset.asset.id}
                symbol={formatSymbol(item.asset.metadata.symbol)}
                icon={item.asset.metadata.iconUrl}
                blockchain={resolveChainIconAlias(
                  item.chain.chain.family,
                  item.chain.chain.displayName,
                  item.chain.chain.id
                )}
                size={32}
              />
            ),
            subtitle: item.chain.chain.displayName,
            disabledReason:
              withdrawalPicker && BigInt(item.sourceRaw) === 0n
                ? 'No available balance'
                : undefined,
            balance: (
              <span className="block truncate text-base tabular-nums">
                {balancesHidden
                  ? '••••'
                  : `${formatTokenQuantity(
                      formatBaseUnitAmount(item.sourceRaw, item.asset.metadata.decimals)
                    )} ${formatSymbol(item.asset.metadata.symbol)}`}
                <span className="block truncate text-xs text-muted">
                  {balancesHidden
                    ? '••••'
                    : item.valueUsd !== null
                      ? formatFiatAmount(item.valueUsd)
                      : '—'}
                </span>
              </span>
            )
          })}
          onSelect={item => {
            const key = item.asset.asset.id
            if (!pickerRows.some(row => row.asset.asset.id === key)) return
            userEditedMove.current = true
            explicitAssetSelection.current = true
            setSelectedAssetId(key)
            setDestinationAssetId(null)
            setAmount('')
            setMaxSelected(false)
            setAssetPickerOpen(false)
          }}
          emptyMessage={pickerRows.length === 0 ? 'No assets available' : 'No assets found'}
        />
      )}
      <ChainSelector
        open={canSelectTargetNetwork && networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        options={destinationNetworkOptions}
        selectedId={targetAsset?.chain.chain.id ?? null}
        label={`Networks for ${symbol}`}
        onSelect={id => {
          const item = networkAssets.find(option => option.chain.chain.id === id)
          if (!item) return
          userEditedMove.current = true
          if (from === 'shield') {
            setDestinationAssetId(item.asset.asset.id)
          } else if (supportedPair) {
            const differentChain = item.chain.chain.id !== selected?.chain.chain.id
            setDestinationAssetId(differentChain ? item.asset.asset.id : null)
          }
          setShieldError(null)
        }}
      />
    </>
  )
}
