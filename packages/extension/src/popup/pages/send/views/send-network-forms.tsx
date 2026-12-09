import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { NetworkSendForm } from '@/popup/components/transaction/NetworkSendForm'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { parsePublicPrivateEvmSendDraft } from '@/popup/services/evm-send-validation'
import { readEvmSendDestinationSupport } from '@/popup/services/evm-send-catalog'
import type { SendAsset } from '@/popup/services/send-asset-order'
import { availableUsdPrice } from '../utils/send-assets'
import { crossChainCapabilities } from '../utils/send-capabilities'
import type { SendDomainSessionState } from '../hooks/use-send-domain-session'
import type { useSendDestinations } from '../hooks/use-send-destinations'
import type { SendEntry } from '../hooks/use-send-entry'

export function SendNetworkForms({
  entry,
  domain,
  selection,
  destinations
}: {
  readonly entry: SendEntry
  readonly domain: SendDomainSessionState
  readonly selection: SendAsset | null
  readonly destinations: ReturnType<typeof useSendDestinations>
}) {
  if (!domain.currentSession.publicVisited || !selection || domain.currentSession.publicZcash) {
    return null
  }
  const visibleModel = entry.model
  const walletMode = 'public'
  const publicPrivateDraft =
    !destinations.currentReturnedDraft && entry.effectiveWalletId && entry.effectiveAccountId
      ? parsePublicPrivateEvmSendDraft(entry.searchParams, {
          walletId: entry.effectiveWalletId,
          accountId: entry.effectiveAccountId,
          network: entry.currentNetwork,
          assetId: selection.asset.asset.id
        })
      : null
  const returnDraft = destinations.returnDraft
  return (
    <div className={domain.shieldActive || domain.assetPickerOpen ? 'hidden' : 'contents'}>
      {selection.chain.chain.family === 'evm' && visibleModel ? (
        entry.requestedSourceMode === 'private' ? null : entry.activeAccount ? (
          <NetworkSendForm
            family="evm"
            key={destinations.onchainFormKey}
            active={!domain.shieldActive && !domain.assetPickerOpen}
            walletMode={walletMode}
            catalogAccount={entry.activeAccount}
            catalog={entry.accountCatalog}
            onSelectAsset={draft =>
              domain.setAssetPickerState({
                key: entry.sendEntryKey,
                open: true,
                draft: {
                  ...draft,
                  destinationAssetId: selection.asset.asset.id,
                  destinationChainId: selection.chain.chain.id
                }
              })
            }
            onSelectShield={(recipient, amount) =>
              domain.switchSource(
                'shield',
                selection.asset.asset.id,
                recipient,
                selection.chain.chain.id,
                amount
              )
            }
            shieldModeRequest={domain.shieldModeRequest}
            onOpenDestinationNetworks={() =>
              destinations.requestDestinationCache(attempt => attempt + 1)
            }
            destinationNetworks={destinations.destinationNetworks}
            onSelectDestinationNetwork={destinations.selectDestinationNetwork}
            selection={selection}
            portfolio={visibleModel}
            priceUsd={availableUsdPrice(selection.asset, entry.assetPrices)}
            sourceMode="main"
            onFundPrivate={
              entry.currentNetwork === 'mainnet'
                ? () =>
                    entry.navigate(
                      `/transfer?${new URLSearchParams({
                        assetId: selection.asset.asset.id,
                        from: 'public',
                        to: 'private',
                        intent: 'deposit',
                        mode: walletMode
                      })}`
                    )
                : undefined
            }
            initialRecipient={
              returnDraft?.recipient ??
              (/^0x[0-9a-fA-F]{40}$/.test(domain.currentSession.publicRecipient)
                ? domain.currentSession.publicRecipient
                : undefined)
            }
            initialAmount={returnDraft?.amount ?? domain.currentSession.publicAmount}
            initialDraft={publicPrivateDraft ?? undefined}
            onSubmitted={value => destinations.setSubmission({ family: 'evm', value })}
          />
        ) : (
          <div className="px-4 py-6">
            {entry.accountCatalogLoading ? (
              <ListSkeleton rows={1} label="Loading account" />
            ) : (
              <TransactionNotice
                message="Unable to load account."
                onRetry={() => void entry.refreshAccountCatalog()}
              />
            )}
          </div>
        )
      ) : selection.chain.chain.family === 'bitcoin' ||
        selection.chain.chain.family === 'solana' ||
        selection.chain.chain.family === 'near' ? (
        <NetworkSendForm
          key={destinations.onchainFormKey}
          family={selection.chain.chain.family}
          active={!domain.shieldActive && !domain.assetPickerOpen}
          selection={selection}
          initialRecipient={returnDraft?.recipient}
          initialAmount={returnDraft?.amount}
          destinationNetworks={destinations.destinationNetworks.map(
            ({ chainId, switchesAsset, ...option }) => {
              if (switchesAsset) return { ...option, id: chainId }
              const support = readEvmSendDestinationSupport({
                sourceAssetId: selection.asset.asset.id,
                destinationChainId: chainId,
                capabilities: crossChainCapabilities
              })
              return {
                ...option,
                id: chainId,
                disabled: chainId !== selection.chain.chain.id && support.status === 'unavailable',
                note: chainId === selection.chain.chain.id ? undefined : support.disabledReason
              }
            }
          )}
          onSelectDestinationNetwork={destinations.selectDestinationNetwork}
          onSelectAsset={
            selection.chain.chain.family === 'near'
              ? draft =>
                  domain.setAssetPickerState({
                    key: entry.sendEntryKey,
                    open: true,
                    draft: {
                      ...draft,
                      destinationAssetId: selection.asset.asset.id,
                      destinationChainId: selection.chain.chain.id
                    }
                  })
              : undefined
          }
          onSubmitted={destinations.setSubmission}
        />
      ) : null}
    </div>
  )
}
