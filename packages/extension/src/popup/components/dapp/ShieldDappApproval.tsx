import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { QuoteFeeAmount } from '../transaction/QuoteFeeAmount'
import { AmountDisplay } from '../common/AmountDisplay'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'

type ShieldDappApprovalAction = 'shieldReceive' | 'shieldTransfer'

interface ShieldDappApprovalProps {
  readonly action: ShieldDappApprovalAction
  readonly data: unknown
  readonly showExactNetworkFee: boolean
  readonly domain: string
  readonly pageUrl: string
  readonly accountDisplayName: string
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

function readText(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

export function ShieldDappApproval(props: ShieldDappApprovalProps) {
  const { t } = useTranslation()
  const record =
    typeof props.data === 'object' && props.data !== null && !Array.isArray(props.data)
      ? (props.data as Record<string, unknown>)
      : {}

  const amount = readText(record, 'amount')
  const symbol = readText(record, 'symbol')
  const sourceAddress = readText(record, 'sourceAddress')
  const expectedReceive = readText(record, 'expectedReceive')
  const expectedSymbolText = readText(record, 'expectedSymbol')
  const expectedSymbol = expectedSymbolText.length > 0 ? expectedSymbolText : symbol
  const quoteDifference = readText(record, 'quoteDifference')
  const feeBps = Number(readText(record, 'feeBps'))
  const networkFee = readText(record, 'networkFee')
  const networkFeeSymbol = readText(record, 'networkFeeSymbol')
  const destinationSymbolValue = record.destinationSymbol
  const destinationSymbol =
    typeof destinationSymbolValue === 'string' ? destinationSymbolValue : symbol
  const destinationChainName = readText(record, 'destinationChainName')
  const destinationAddress = readText(record, 'destinationAddress')
  const chainName = readText(record, 'chainName')
  const isTransfer = props.action === 'shieldTransfer'
  const isFourMeme = readText(record, 'layer') === 'four-meme'
  const totalFee = readText(record, 'totalFee')
  const estimatedTime = readText(record, 'estimatedTime')
  const privacyMode = readText(record, 'privacyMode')
  const gasSource = readText(record, 'gasSource')
  const requestedBy = readText(record, 'requestedBy')
  const requiresMcaSetup = readText(record, 'requiresMcaSetup') === 'true'
  const isMcaSetup = readText(record, 'purpose') === 'mca-setup' || requiresMcaSetup
  const mcaSetupFeeBnb = readText(record, 'mcaSetupFeeBnb')
  const mcaSetupFee = mcaSetupFeeBnb.length > 0 ? `${mcaSetupFeeBnb} BNB` : ''
  const payerAddress = readText(record, 'payerAddress')
  const receivingAddress = readText(record, 'receivingAddress') || sourceAddress
  const ready = isMcaSetup
    ? receivingAddress.length > 0 && mcaSetupFee.length > 0 && payerAddress.length > 0
    : isFourMeme
      ? amount.length > 0 &&
        symbol.length > 0 &&
        sourceAddress.length > 0 &&
        destinationAddress.length > 0 &&
        expectedReceive.length > 0 &&
        totalFee.length > 0 &&
        estimatedTime.length > 0 &&
        privacyMode.length > 0 &&
        gasSource.length > 0
      : amount.length > 0 &&
        symbol.length > 0 &&
        sourceAddress.length > 0 &&
        expectedReceive.length > 0 &&
        (isTransfer
          ? destinationChainName.length > 0 && destinationAddress.length > 0
          : chainName.length > 0)

  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => props.onDecision(false)}
            disabled={props.isLoading}
            size="lg"
          >
            {t('dapp.reject')}
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => props.onDecision(true)}
            isLoading={props.isLoading}
            disabled={props.isLoading || !ready}
            size="lg"
          >
            {t('common.confirm')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          action={
            isMcaSetup
              ? t('dapp.createMcaAccount')
              : t(isTransfer ? 'dapp.sendFromShield' : 'dapp.receiveIntoShield')
          }
          description={
            isMcaSetup
              ? ready
                ? t('dapp.createMcaAccountSummary')
                : t('dapp.reviewMcaAccount')
              : ready
                ? isTransfer
                  ? t('dapp.transferSummary', {
                      amount,
                      symbol,
                      address: destinationAddress,
                      network: destinationChainName
                    })
                  : t('dapp.receiveSummary', { amount, symbol, network: chainName })
                : t(isTransfer ? 'dapp.reviewTransfer' : 'dapp.reviewReceive')
          }
        />
        {ready && isMcaSetup ? (
          <ApprovalDetailCard title={t('dapp.createMcaAccount')}>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('dapp.mcaReceivingAddress')}</span>
                <span className="font-mono" title={receivingAddress}>
                  {formatSortAddress(receivingAddress)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('dapp.mcaSetupFee')}</span>
                <AmountDisplay
                  value={mcaSetupFeeBnb}
                  symbol="BNB"
                  profile="fee"
                  className="text-right font-medium"
                />
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('dapp.mcaPayerAccount')}</span>
                <span className="font-mono" title={payerAddress}>
                  {formatSortAddress(payerAddress)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('dapp.requestedBy')}</span>
                <span className="text-right">{requestedBy || 'four.meme'}</span>
              </div>
            </div>
          </ApprovalDetailCard>
        ) : ready ? (
          <ApprovalDetailCard title={t('send.amount')}>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('dapp.privacyLayer')}</span>
                <span className="text-right">
                  {isFourMeme ? (
                    <>
                      <span className="block">{privacyMode}</span>
                      <span className="block text-muted">
                        {t('dapp.requestedBy')} {requestedBy}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="block">NEAR Confidential</span>
                      <span className="block text-muted">near-confidential</span>
                    </>
                  )}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('send.from')}</span>
                <span className="flex min-w-0 flex-col items-end gap-1" title={sourceAddress}>
                  <span>
                    {isFourMeme
                      ? isTransfer
                        ? 'Shield'
                        : chainName
                      : `${props.accountDisplayName} · ${
                          isTransfer ? 'Shield · NEAR Confidential' : chainName
                        }`}
                  </span>
                  <span className="font-mono">{formatSortAddress(sourceAddress)}</span>
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('send.to')}</span>
                {isFourMeme || isTransfer ? (
                  <span
                    className="flex min-w-0 flex-col items-end gap-1"
                    title={destinationAddress}
                  >
                    <span>
                      {isFourMeme
                        ? isTransfer
                          ? chainName
                          : 'Shield'
                        : t('dapp.tokenNetwork', {
                            symbol: destinationSymbol,
                            network: destinationChainName
                          })}
                    </span>
                    <span className="font-mono">{formatSortAddress(destinationAddress)}</span>
                  </span>
                ) : (
                  <span className="text-right">
                    {props.accountDisplayName} · Shield · NEAR Confidential
                  </span>
                )}
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('send.amount')}</span>
                <span className="font-sans font-medium tabular-nums">
                  {amount} {symbol}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{t('swap.estimatedReceive')}</span>
                <span className="font-sans font-medium tabular-nums">
                  {expectedReceive} {expectedSymbol}
                </span>
              </div>
              {quoteDifference.length > 0 || feeBps > 0 ? (
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.fee')}</span>
                  <span className="text-right">
                    <QuoteFeeAmount
                      sourceAmountRaw={readText(record, 'feeSourceAmountRaw')}
                      decimals={Number(readText(record, 'feeSourceDecimals'))}
                      symbol={symbol}
                      bps={feeBps}
                      fallbackAmount={quoteDifference || null}
                    />
                  </span>
                </div>
              ) : null}
              {isFourMeme ? (
                <>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('send.fee')}</span>
                    <span className="text-right font-sans font-medium tabular-nums">
                      {totalFee}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('dapp.estimatedTime')}</span>
                    <span className="text-right">{estimatedTime}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('dapp.gasSource')}</span>
                    <span className="text-right">{gasSource}</span>
                  </div>
                </>
              ) : null}
              {networkFee.length > 0 && networkFeeSymbol.length > 0 ? (
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.networkFee')}</span>
                  {props.showExactNetworkFee ? (
                    <span className="font-sans tabular-nums">
                      {networkFee} {networkFeeSymbol}
                    </span>
                  ) : (
                    <AmountDisplay value={networkFee} symbol={networkFeeSymbol} profile="fee" />
                  )}
                </div>
              ) : null}
            </div>
          </ApprovalDetailCard>
        ) : (
          <WarningBox>
            {isMcaSetup
              ? t('dapp.invalidMcaAccount')
              : t(isTransfer ? 'dapp.invalidShieldTransfer' : 'dapp.invalidShieldReceive')}
          </WarningBox>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
