import { SendFormLayout } from '@/popup/components/transaction/SendFormLayout'
import { SendAssetFlow } from './views/send-asset-flow'
import { ZcashSendForm } from './views/zcash-send-form'

export function Send({ multiChainEnabled }: { readonly multiChainEnabled: boolean }) {
  return (
    <SendFormLayout>
      {multiChainEnabled ? <SendAssetFlow /> : <ZcashSendForm standalone />}
    </SendFormLayout>
  )
}
