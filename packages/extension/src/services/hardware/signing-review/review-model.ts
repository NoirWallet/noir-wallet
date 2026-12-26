import type {
  CanonicalContent,
  PayloadDigest,
  SigningReviewIssue,
  SigningReviewLevel,
  SigningSummary
} from '@/core/keyring/domain'
import type { MessageKey, Translator } from '@/i18n/translator'

export interface SigningSummaryReviewRow {
  readonly label: string
  readonly role?: 'advanced' | 'content' | 'from' | 'fee' | 'rpc-fee'
  readonly value: string
  readonly copyText?: string
  readonly amount?: {
    readonly value: string
    readonly symbol: string
    readonly profile: 'review' | 'fee'
  }
  readonly title?: string
  readonly code?: boolean
  readonly breakAll?: boolean
  readonly tone?: 'default' | 'warning' | 'danger'
}

export interface SigningSummaryReviewSection {
  readonly title: string
  readonly advanced?: boolean
  readonly rows: readonly SigningSummaryReviewRow[]
}

export interface SigningSummaryReviewIssue {
  readonly code: SigningReviewIssue['code']
  readonly title: string
  readonly description: string
}

export interface TokenAuthorizationReview {
  readonly protocol: 'Permit' | 'Permit2'
  readonly kind: 'allowance' | 'transfer'
  readonly owner: string
  readonly spender: string
  readonly signatureDeadline: string
  readonly tokens: readonly {
    readonly contractAddress: string
    readonly assetId: string
    readonly symbol: string | null
    readonly amount: string
    readonly unlimited: boolean
    readonly chainRead: boolean
    readonly expiration?: string
  }[]
}

export interface SigningSummaryReviewModel {
  readonly title: string
  readonly description?: string
  readonly operation: SigningSummary['operation']
  readonly level: SigningReviewLevel
  readonly issues: readonly SigningSummaryReviewIssue[]
  readonly sections: readonly SigningSummaryReviewSection[]
  readonly tokenAuthorization?: TokenAuthorizationReview
}

export interface SigningSummaryReviewPresentation {
  readonly title: string
  readonly description?: string
  readonly sections: readonly SigningSummaryReviewSection[]
  readonly tokenAuthorization?: TokenAuthorizationReview
}

export function createReviewRows(t: Translator) {
  function reviewRow(
    label: string,
    value: string | number | boolean | null,
    options: Omit<SigningSummaryReviewRow, 'label' | 'value'> = {}
  ): SigningSummaryReviewRow {
    return {
      label,
      value:
        value === null
          ? t('dapp.none')
          : typeof value === 'boolean'
            ? t(value ? 'signing.yes' : 'signing.no')
            : String(value),
      ...options
    }
  }

  function advancedRow(
    label: string,
    value: string | number | null,
    options?: Pick<SigningSummaryReviewRow, 'code' | 'breakAll'>
  ) {
    return reviewRow(label, value, { ...options, role: 'advanced' })
  }

  function payloadDigestRows(
    label: string,
    digest: PayloadDigest
  ): readonly SigningSummaryReviewRow[] {
    return [
      advancedRow(
        t('signing.size', { label }),
        t('signing.byteCount', { count: digest.byteLength })
      ),
      advancedRow(`${label} SHA-256`, digest.sha256, { code: true, breakAll: true })
    ]
  }

  function canonicalContentRows(
    label: string,
    content: CanonicalContent,
    role?: 'content'
  ): readonly SigningSummaryReviewRow[] {
    return [
      reviewRow(label, content.value || t('signing.empty'), {
        code: content.encoding !== 'utf8',
        breakAll: true,
        ...(role === 'content' ? { role, copyText: content.value } : {})
      }),
      advancedRow(t('signing.encoding', { label }), content.encoding),
      ...payloadDigestRows(label, content)
    ]
  }

  function messageSection(
    content: CanonicalContent,
    fields: readonly SigningSummaryReviewRow[] = []
  ): SigningSummaryReviewSection {
    return {
      title: t('dapp.message'),
      rows: [...fields, ...canonicalContentRows(t('signing.content'), content, 'content')]
    }
  }

  return { reviewRow, advancedRow, canonicalContentRows, messageSection, payloadDigestRows }
}

const ISSUE_KEYS = {
  'contract-creation': ['signing.contractCreation', 'signing.contractCreationDetail'],
  'external-input': ['signing.externalInput', 'signing.externalInputDetail'],
  'missing-chain-binding': ['signing.missingChainBinding', 'signing.missingChainBindingDetail'],
  'non-default-sighash': ['signing.nonDefaultSighash', 'signing.nonDefaultSighashDetail'],
  'unknown-output': ['signing.unknownOutput', 'signing.unknownOutputDetail'],
  'unrecognized-call': ['signing.unrecognizedCall', 'signing.unrecognizedCallDetail'],
  'unrecognized-instruction': [
    'signing.unrecognizedInstruction',
    'signing.unrecognizedInstructionDetail'
  ],
  'simulation-failed': ['signing.simulationFailed', 'signing.simulationFailedDetail'],
  'unrecognized-action': ['signing.unrecognizedAction', 'signing.unrecognizedActionDetail'],
  'active-permission': ['signing.activePermission', 'signing.activePermissionDetail'],
  'owner-signer-mismatch': ['signing.ownerSignerMismatch', 'signing.ownerSignerMismatchDetail'],
  multisign: ['signing.multisign', 'signing.multisignDetail'],
  'token-approval': ['signing.tokenApproval', 'signing.tokenApprovalDetail'],
  'unlimited-token-approval': [
    'signing.unlimitedTokenApproval',
    'signing.unlimitedTokenApprovalDetail'
  ],
  'authority-change': ['signing.authorityChange', 'signing.authorityChangeDetail'],
  'opaque-message': ['signing.opaqueMessage', 'signing.opaqueMessageDetail']
} as const satisfies Record<SigningReviewIssue['code'], readonly [MessageKey, MessageKey]>

const ISSUE_PRIORITY: Readonly<Record<SigningReviewIssue['code'], number>> = Object.freeze({
  'unrecognized-call': 0,
  'unrecognized-instruction': 0,
  'simulation-failed': 0,
  'unrecognized-action': 0,
  'unlimited-token-approval': 0,
  'authority-change': 0,
  'token-approval': 1,
  'owner-signer-mismatch': 2,
  'active-permission': 3,
  multisign: 4,
  'contract-creation': 5,
  'external-input': 5,
  'missing-chain-binding': 5,
  'non-default-sighash': 5,
  'unknown-output': 5,
  'opaque-message': 5
})

function reviewIssueCopy(
  issue: SigningReviewIssue,
  level: SigningReviewLevel,
  t: Translator
): SigningSummaryReviewIssue {
  const [titleKey, detailKey] = ISSUE_KEYS[issue.code]
  const description = t(
    level !== 'blocked' && issue.code === 'unrecognized-call' ? 'signing.reviewCall' : detailKey
  )
  return {
    code: issue.code,
    title: t(titleKey),
    description:
      issue.subjectIndex === undefined
        ? description
        : t('signing.issueItem', { description, number: issue.subjectIndex + 1 })
  }
}

export function completeReviewModel(
  summary: SigningSummary,
  presentation: SigningSummaryReviewPresentation,
  t: Translator
): SigningSummaryReviewModel {
  const { reviewRow } = createReviewRows(t)
  return {
    ...presentation,
    operation: summary.operation,
    level: summary.review.level,
    issues: summary.review.issues
      .map((issue, index) => ({ issue, index }))
      .sort(
        (left, right) =>
          ISSUE_PRIORITY[left.issue.code] - ISSUE_PRIORITY[right.issue.code] ||
          left.index - right.index
      )
      .map(({ issue }) => reviewIssueCopy(issue, summary.review.level, t)),
    sections: [
      ...presentation.sections,
      {
        title: t('signing.request'),
        advanced: true,
        rows: [
          reviewRow(t('signing.schema'), summary.schema, { code: true, breakAll: true }),
          reviewRow(t('signing.chainId'), summary.chainId, { code: true, breakAll: true })
        ]
      }
    ]
  }
}
