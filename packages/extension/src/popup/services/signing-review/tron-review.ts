import type {
  TronContractSummary,
  TronTransactionSummary,
  TronSignMessageV2Summary
} from '@/core/keyring/domain'
import type { Translator } from '@/i18n/translator'
import {
  createReviewRows,
  type SigningSummaryReviewPresentation,
  type SigningSummaryReviewSection
} from './review-model'

function assertNever(value: never): never {
  throw new Error(`Unsupported TRON contract: ${JSON.stringify(value)}`)
}

function contractPresentation(
  contract: TronContractSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, canonicalContentRows } = createReviewRows(t)
  switch (contract.type) {
    case 'transfer':
      return {
        title: t('signing.sendTrx'),
        sections: [
          {
            title: t('activity.transfer'),
            rows: [
              reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
              reviewRow(t('send.recipient'), contract.to, { code: true, breakAll: true }),
              reviewRow(t('send.amount'), `${contract.amountSun} SUN`, { code: true })
            ]
          }
        ]
      }
    case 'transfer-asset':
      return {
        title: t('signing.sendTrc10'),
        sections: [
          {
            title: t('signing.trc10Transfer'),
            rows: [
              reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
              reviewRow(t('send.recipient'), contract.to, { code: true, breakAll: true }),
              reviewRow(t('signing.rawAmount'), contract.amountRaw, { code: true }),
              ...canonicalContentRows(t('signing.assetName'), contract.assetName)
            ]
          }
        ]
      }
    case 'vote-witness':
      return {
        title: t('signing.voteWitnesses'),
        description: t('signing.voteDetail'),
        sections: [
          {
            title: t('signing.vote'),
            rows: [reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true })]
          },
          {
            title: t('signing.witnesses', { count: contract.votes.length }),
            rows: contract.votes.flatMap((vote, index) => [
              reviewRow(t('signing.witness', { number: index + 1 }), vote.voteAddress, {
                code: true,
                breakAll: true
              }),
              reviewRow(t('signing.votes', { number: index + 1 }), vote.voteCount, { code: true })
            ])
          }
        ]
      }
    case 'trigger-smart-contract': {
      const commonRows = [
        reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
        reviewRow(t('signing.contract'), contract.contractAddress, { code: true, breakAll: true }),
        reviewRow(t('signing.trxCallValue'), `${contract.callValueSun} SUN`, { code: true }),
        reviewRow(t('signing.tokenCallValue'), contract.callTokenValue, { code: true }),
        reviewRow(t('signing.tokenId'), contract.tokenId, { code: true }),
        advancedRow(t('signing.selector'), contract.methodSelector, { code: true })
      ]
      const rawSection: SigningSummaryReviewSection = {
        title: t('signing.contractData'),
        advanced: true,
        rows: [...canonicalContentRows(t('signing.calldata'), contract.calldata)]
      }
      switch (contract.interpretation.kind) {
        case 'trc20-transfer':
          return {
            title: t('signing.sendTrc20'),
            description: t('signing.rawAmountDetail'),
            sections: [
              {
                title: t('signing.trc20Transfer'),
                rows: [
                  reviewRow(t('send.recipient'), contract.interpretation.to, {
                    code: true,
                    breakAll: true
                  }),
                  reviewRow(t('signing.rawAmount'), contract.interpretation.amountRaw, {
                    code: true
                  }),
                  ...commonRows
                ]
              },
              rawSection
            ]
          }
        case 'trc20-approve':
          return {
            title: t('signing.approveToken'),
            description: t('signing.approveTokenDetail'),
            sections: [
              {
                title: t('signing.trc20Approval'),
                rows: [
                  reviewRow(t('dapp.spender'), contract.interpretation.spender, {
                    code: true,
                    breakAll: true,
                    tone: 'warning'
                  }),
                  reviewRow(t('signing.rawAllowance'), contract.interpretation.amountRaw, {
                    code: true,
                    tone: 'warning'
                  }),
                  ...commonRows
                ]
              },
              rawSection
            ]
          }
        case 'trc20-transfer-from':
          return {
            title: t('signing.transferApproved'),
            description: t('signing.transferApprovedDetail'),
            sections: [
              {
                title: t('signing.transferFrom'),
                rows: [
                  reviewRow(t('signing.tokenOwner'), contract.interpretation.from, {
                    code: true,
                    breakAll: true
                  }),
                  reviewRow(t('send.recipient'), contract.interpretation.to, {
                    code: true,
                    breakAll: true
                  }),
                  reviewRow(t('signing.rawAmount'), contract.interpretation.amountRaw, {
                    code: true
                  }),
                  ...commonRows
                ]
              },
              rawSection
            ]
          }
        case 'unrecognized':
          return {
            title: t('signing.unknownSmartCall'),
            description: t('signing.unknownSmartCallDetail'),
            sections: [{ title: t('signing.smartContract'), rows: commonRows }, rawSection]
          }
        default:
          return assertNever(contract.interpretation)
      }
    }
    case 'freeze-balance-v2':
    case 'unfreeze-balance-v2':
      return {
        title: contract.type === 'freeze-balance-v2' ? t('signing.freeze') : t('signing.unfreeze'),
        description:
          contract.type === 'freeze-balance-v2'
            ? t('signing.freezeDetail')
            : t('signing.unfreezeDetail'),
        sections: [
          {
            title: t('signing.resourceAction'),
            rows: [
              reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
              reviewRow(t('signing.resource'), t(`signing.${contract.resource}`)),
              reviewRow(t('send.amount'), `${contract.amountSun} SUN`, { code: true })
            ]
          }
        ]
      }
    case 'withdraw-expire-unfreeze':
    case 'cancel-all-unfreeze-v2':
      return {
        title:
          contract.type === 'withdraw-expire-unfreeze'
            ? t('signing.withdrawUnfrozen')
            : t('signing.cancelUnfreezes'),
        description:
          contract.type === 'withdraw-expire-unfreeze'
            ? t('signing.withdrawUnfrozenDetail')
            : t('signing.cancelUnfreezesDetail'),
        sections: [
          {
            title: t('signing.resourceAction'),
            rows: [reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true })]
          }
        ]
      }
    case 'delegate-resource':
      return {
        title: t('signing.delegateResources'),
        description: t('signing.delegateResourcesDetail'),
        sections: [
          {
            title: t('signing.delegation'),
            rows: [
              reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
              reviewRow(t('signing.receiver'), contract.receiver, { code: true, breakAll: true }),
              reviewRow(t('signing.resource'), t(`signing.${contract.resource}`)),
              reviewRow(t('send.amount'), `${contract.amountSun} SUN`, { code: true }),
              reviewRow(t('signing.locked'), contract.locked),
              reviewRow(t('signing.lockPeriod'), contract.lockPeriod, { code: true })
            ]
          }
        ]
      }
    case 'undelegate-resource':
      return {
        title: t('signing.undelegateResources'),
        description: t('signing.undelegateResourcesDetail'),
        sections: [
          {
            title: t('signing.undelegation'),
            rows: [
              reviewRow(t('signing.owner'), contract.owner, { code: true, breakAll: true }),
              reviewRow(t('signing.receiver'), contract.receiver, { code: true, breakAll: true }),
              reviewRow(t('signing.resource'), t(`signing.${contract.resource}`)),
              reviewRow(t('send.amount'), `${contract.amountSun} SUN`, { code: true })
            ]
          }
        ]
      }
    default:
      return assertNever(contract)
  }
}

export function tronTransactionReview(
  summary: TronTransactionSummary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { reviewRow, advancedRow, payloadDigestRows, canonicalContentRows } = createReviewRows(t)
  const presentation = contractPresentation(summary.fields.contract, t)
  return {
    ...presentation,
    sections: [
      ...presentation.sections,
      {
        title: t('signing.tronAuthorization'),
        rows: [
          advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
          reviewRow(t('signing.contractOwner'), summary.fields.owner, {
            code: true,
            breakAll: true,
            tone: summary.fields.ownerMatchesSigner ? 'default' : 'danger'
          }),
          reviewRow(
            t('signing.permission'),
            summary.fields.permissionId === 0
              ? t('signing.ownerPermission')
              : t('signing.activePermissionId', { id: summary.fields.permissionId }),
            { tone: summary.fields.permissionId === 0 ? 'default' : 'warning' }
          ),
          reviewRow(
            t('signing.existingSigners'),
            summary.fields.existingSigners.length === 0
              ? t('dapp.none')
              : summary.fields.existingSigners.join('\n'),
            { code: true, breakAll: true }
          )
        ]
      },
      {
        title: t('signing.transactionDetails'),
        rows: [
          reviewRow(t('signing.transactionId'), summary.fields.transactionId, {
            code: true,
            breakAll: true
          }),
          reviewRow(t('signing.feeLimit'), `${summary.fields.feeLimitSun} SUN`, { code: true }),
          advancedRow(t('signing.timestamp'), `${summary.fields.timestampMs} ms`, { code: true }),
          advancedRow(t('signing.expiration'), `${summary.fields.expirationMs} ms`, { code: true }),
          advancedRow(t('signing.referenceBlock'), summary.fields.refBlockNum, { code: true }),
          advancedRow(t('signing.referenceBytes'), summary.fields.refBlockBytes, { code: true }),
          advancedRow(t('signing.referenceHash'), summary.fields.refBlockHash, {
            code: true,
            breakAll: true
          }),
          ...payloadDigestRows(t('signing.rawData'), summary.fields.rawData),
          ...canonicalContentRows(t('activity.memo'), summary.fields.memo)
        ]
      }
    ]
  }
}

export function tronMessageReview(
  summary: TronSignMessageV2Summary,
  t: Translator
): SigningSummaryReviewPresentation {
  const { advancedRow, messageSection } = createReviewRows(t)
  return {
    title: t('signing.tronMessage'),
    description: t('signing.tronMessageDetail'),
    sections: [
      messageSection(summary.fields.message, [
        advancedRow(t('signing.signer'), summary.fields.signer, { code: true, breakAll: true }),
        advancedRow(t('signing.tronPrefix'), JSON.stringify(summary.fields.prefix), { code: true }),
        advancedRow(t('signing.signingHash'), summary.fields.signingHash, {
          code: true,
          breakAll: true
        })
      ])
    ]
  }
}
