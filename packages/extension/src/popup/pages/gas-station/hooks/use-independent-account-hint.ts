import { useEffect, useState } from 'react'
import { gasStationApi } from '../api/popup-client'
import { useGasStationAccountScope } from './use-gas-station-account-scope'

function importedEvmAddress(
  account: ReturnType<typeof useGasStationAccountScope>['activeAccount']
): string | null {
  if (
    account?.walletSource.kind !== 'private-key' ||
    account.walletSource.chainFamily !== 'eip155'
  ) {
    return null
  }
  for (const network of account.networks) {
    if (network.chain.family !== 'evm') continue
    const address = network.addresses.find(item => item.privacy === 'transparent')?.value
    if (address) return address.toLowerCase()
  }
  return null
}

/** Show the independent-account notice after an imported EVM address logs in unbound. */
export function useIndependentAccountHint(enabled: boolean): boolean {
  const { walletId, accountId, activeAccount, contextChanging } = useGasStationAccountScope()
  const address =
    !contextChanging &&
    activeAccount?.walletId === walletId &&
    activeAccount.accountId === accountId
      ? importedEvmAddress(activeAccount)
      : null
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!enabled || !address) {
      setVisible(false)
      return
    }
    const controller = new AbortController()
    void gasStationApi
      .bindings([`evm:${address}`], controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setVisible(
          !result.items.some(
            item => item.bound && item.chain_family === 'evm' && item.address === address
          )
        )
      })
      .catch(() => {
        if (!controller.signal.aborted) setVisible(false)
      })
    return () => controller.abort()
  }, [address, enabled])

  return visible
}
