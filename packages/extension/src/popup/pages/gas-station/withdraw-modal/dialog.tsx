import { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { useWalletStore } from '@/store/wallet-store'
import { gasStationBalanceScope } from '@/store/gas-station-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import type { Binding, GasStationChain } from '../api/endpoints'
import { gasStationApi } from '../api/endpoints'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { useWithdraw } from '../hooks/use-withdraw'
import { GasStationWithdrawAmount } from './amount'
import { GasStationWithdrawDestination } from './destination'
import { GasStationWithdrawReview } from './review'

const units = (value: string): bigint => {
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 1_000_000n +
    BigInt((fraction + '000000').slice(0, 6))
  return negative ? -magnitude : magnitude
}
const normalize = (family: string, address: string) =>
  family === 'evm' || family === 'near' ? address.toLowerCase() : address

export function GasStationWithdrawDialog({
  open,
  onOpenChange,
  onUpdate
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}) {
  const { activeAccount, contextChanging } = useActiveAccountNetworks()
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const scope =
    !contextChanging &&
    activeAccount?.walletId === walletId &&
    activeAccount.accountId === accountId &&
    walletId &&
    accountId
      ? gasStationBalanceScope(network, walletId, accountId)
      : null
  const { chains } = useChains(gasStationApi)
  const { balance, refresh: refreshBalance } = useBalance(open ? gasStationApi : null, scope)
  const withdrawal = useWithdraw(scope, open, () => {
    void refreshBalance()
    onUpdate?.()
  })
  const [amount, setAmount] = useState('')
  const [chainName, setChainName] = useState('')
  const [asset, setAsset] = useState<'USDT' | 'USDC'>('USDT')
  const [recipient, setRecipient] = useState('')
  const [bindings, setBindings] = useState<Binding[] | null>(null)
  const [error, setError] = useState('')
  const eligible = useMemo(
    () =>
      (chains ?? []).filter(
        chain =>
          chain.withdraw_enabled &&
          ['evm', 'solana', 'near'].includes(chain.chain_family) &&
          chain.tokens.some(
            token => token.withdraw_enabled && (token.symbol === 'USDC' || token.symbol === 'USDT')
          )
      ),
    [chains]
  )
  const chain: GasStationChain | undefined =
    eligible.find(item => item.chain === chainName) ?? (!chainName ? eligible[0] : undefined)
  const assets =
    chain?.tokens.filter(
      token => token.withdraw_enabled && (token.symbol === 'USDC' || token.symbol === 'USDT')
    ) ?? []
  const selectedAsset = assets.some(item => item.symbol === asset)
    ? asset
    : assets.find(item => item.symbol === 'USDT' || item.symbol === 'USDC')?.symbol
  const selectedToken = selectedAsset === 'USDT' || selectedAsset === 'USDC' ? selectedAsset : null
  const addresses = useMemo(
    () =>
      !activeAccount || !chain
        ? []
        : [
            ...new Set(
              activeAccount.networks
                .filter(item => item.chain.family === chain.chain_family)
                .flatMap(item =>
                  item.addresses
                    .filter(address => address.privacy === 'transparent')
                    .map(address => normalize(chain.chain_family, address.value))
                )
            )
          ],
    [activeAccount, chain]
  )
  useEffect(() => {
    if (!open || !scope || !chain || addresses.length === 0) {
      setBindings(null)
      return
    }
    const controller = new AbortController()
    setBindings(null)
    void gasStationApi
      .bindings(
        addresses.map(value => `${chain.chain_family}:${value}`),
        controller.signal
      )
      .then(result => {
        if (!controller.signal.aborted) setBindings(result.items)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Unable to verify bound addresses')
      })
    return () => controller.abort()
  }, [open, scope, chain, addresses])
  const bound = addresses.filter(address =>
    bindings?.some(
      item => item.bound && item.chain_family === chain?.chain_family && item.address === address
    )
  )
  const destination = bound.includes(recipient) ? recipient : (bound[0] ?? '')
  const validAmount = /^\d+(?:\.\d{1,6})?$/.test(amount) && /[1-9]/.test(amount)
  const canContinue =
    !!scope &&
    !!chain &&
    !!destination &&
    !!balance &&
    validAmount &&
    units(balance.debt) === 0n &&
    units(amount) <= units(balance.available) &&
    !!selectedToken
  const close = () => {
    if (withdrawal.busy || withdrawal.retryPending) return
    if (withdrawal.review) withdrawal.cancel()
    onOpenChange(false)
  }
  const confirmWithdrawal = () => {
    void withdrawal.confirm().then(submitted => {
      if (!submitted) return
      withdrawal.reset()
      onOpenChange(false)
    })
  }
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) close()
        else onOpenChange(true)
      }}
    >
      <DialogContent
        position="bottom"
        scroll="body"
        showCloseButton={false}
        className="gap-0 rounded-none border-0 bg-[#1E1E27] px-4 pb-[19px] pt-[18px] text-white shadow-none"
      >
        <div className="flex h-[34px] items-start justify-between px-1">
          <DialogTitle className="text-lg font-medium leading-[23px]">
            {withdrawal.review ? 'Confirm Withdrawal' : 'Withdraw'}
          </DialogTitle>
          <button
            type="button"
            onClick={close}
            className="flex size-6 items-center justify-center text-white"
            aria-label="Close gas withdrawal"
          >
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path
                d="M1 1 11 11M11 1 1 11"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        {!withdrawal.review ? (
          <>
            <div className="mt-[18px]">
              <GasStationWithdrawAmount
                amount={amount}
                available={balance?.available ?? null}
                onAmountChange={setAmount}
                asset={selectedToken ?? asset}
                assets={assets.map(item => item.symbol)}
                onAssetChange={setAsset}
              />
            </div>
            <GasStationWithdrawDestination
              chains={eligible}
              chain={chain}
              onChainChange={value => {
                setChainName(value)
                setRecipient('')
              }}
              destinations={bound}
              destination={destination}
              onDestinationChange={setRecipient}
            />
            <div className="mt-[13px] flex items-center justify-between text-sm leading-[18px]">
              <span className="text-[#A7A9AF]">Est. Receive</span>
              <span className="font-medium">— {selectedToken ?? 'USDT'}</span>
            </div>
            {chain && validAmount && units(amount) > units(chain.withdraw_max_usd) && (
              <p role="status">
                This withdrawal requires manual review; balance is not frozen during review.
              </p>
            )}
            <p>
              Network fees are deducted from the amount. Receive amount is available after
              submission.
            </p>
            {error && <p role="alert">{error}</p>}
            {withdrawal.error && <p role="alert">{withdrawal.error}</p>}
            <button
              type="button"
              onClick={() => {
                if (chain && selectedToken && canContinue)
                  void withdrawal.prepare({
                    chain: chain.chain,
                    token: selectedToken,
                    recipient: destination,
                    amount
                  })
              }}
              disabled={!canContinue || withdrawal.busy}
              className="mt-[28px] flex h-[45px] w-full items-center justify-center rounded-lg bg-[#00D18A] text-base font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
            >
              {withdrawal.busy ? 'Preparing…' : 'Withdraw'}
            </button>
          </>
        ) : (
          <GasStationWithdrawReview
            intent={withdrawal.review.intent}
            busy={withdrawal.busy}
            retryPending={withdrawal.retryPending}
            error={withdrawal.error}
            onBack={withdrawal.cancel}
            onConfirm={confirmWithdrawal}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
