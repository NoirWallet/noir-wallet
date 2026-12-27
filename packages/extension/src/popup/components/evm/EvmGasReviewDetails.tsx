import { formatEvmWeiAsGwei } from '@/core/chains/evm/fee-selection'
import { useTranslation } from '@/i18n'
import { AmountDisplay } from '../common/AmountDisplay'
import {
  TransactionActionDetails,
  TransactionActionRow,
  TransactionActionRows
} from '../transaction/TransactionActionReview'

export function EvmGasReviewDetails({
  nonce,
  gasLimit,
  gasPriceWei,
  maxFeePerGasWei,
  maxPriorityFeePerGasWei
}: {
  readonly nonce: string
  readonly gasLimit: string
  readonly gasPriceWei: string | null
  readonly maxFeePerGasWei: string | null
  readonly maxPriorityFeePerGasWei: string | null
}) {
  const { t } = useTranslation()
  const fees = gasPriceWei
    ? [{ label: t('send.gasPrice'), value: gasPriceWei }]
    : [
        { label: t('send.feePerGas'), value: maxFeePerGasWei ?? '0' },
        { label: t('transaction.priorityPerGas'), value: maxPriorityFeePerGasWei ?? '0' }
      ]

  return (
    <TransactionActionDetails>
      <TransactionActionRows>
        <TransactionActionRow label="Nonce">
          <span className="font-mono">{nonce}</span>
        </TransactionActionRow>
        <TransactionActionRow label={t('send.gasLimit')}>
          <span className="font-mono">{gasLimit}</span>
        </TransactionActionRow>
        {fees.map(({ label, value }) => (
          <TransactionActionRow key={label} label={label}>
            <AmountDisplay value={formatEvmWeiAsGwei(value)} symbol="GWEI" profile="fee" />
          </TransactionActionRow>
        ))}
      </TransactionActionRows>
    </TransactionActionDetails>
  )
}
