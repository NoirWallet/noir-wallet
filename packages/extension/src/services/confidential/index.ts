export {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  CONFIDENTIAL_FUNDING_PURPOSES,
  CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT,
  CONFIDENTIAL_WITHDRAW_MIN_COUNT,
  aggregateConfidentialSettlement,
  assertDirectConfidentialWithdrawIntentBinding,
  assertConfidentialIntentBinding,
  assertConfidentialQuoteBinding,
  assertFlexibleExternalDepositQuoteBinding,
  canRetryConfidentialSubmission,
  confidentialQuoteAppFeeBps,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval,
  getConfidentialFundingProgress,
  mergeConfidentialWithdrawObservation,
  needsConfidentialSubmissionCheck,
  normalizeConfidentialWithdrawRequest,
  scaleConfidentialBaseAmount,
  splitConfidentialFundingAmount,
  type ConfidentialBatchSettlement,
  type ConfidentialChildSettlement,
  type ConfidentialFundingPhase,
  type ConfidentialFundingPurpose,
  type ConfidentialFundingPlan,
  type ConfidentialFundingPreview,
  type ConfidentialFundingProgress,
  type ConfidentialFundingReview,
  type ConfidentialErc191SignedPayload,
  type ConfidentialQuote,
  type ConfidentialQuoteBinding,
  type ConfidentialSendSwapType,
  type ConfidentialSignedPayload,
  type ConfidentialWithdrawRequest,
  type ConfidentialWithdrawRow
} from './confidential-funding-model'
export {
  createConfidentialFundingGraph,
  getConfidentialFundingPlanId,
  isLegacyShieldWithdrawActivityGraph,
  isLegacyUnifiedZecMoveActivityGraph,
  projectConfidentialAppFeeRejection,
  projectLegacyShieldWithdrawActivityGraph,
  projectLegacyUnifiedZecSwapActivityGraph,
  projectShieldDepositSettlement
} from './confidential-funding-graph'
export {
  createExternalShieldDepositGraph,
  hasExternalShieldDepositFunding,
  projectExternalShieldDepositActivityGraph
} from './confidential-external-deposit'
export type {
  CreateExternalShieldDepositInput,
  ExternalShieldDeposit,
  ExternalShieldDepositScope
} from './confidential-external-deposit'
export {
  buildConfidentialPortfolioView,
  combineConfidentialSignerBalances,
  confidentialAvailableByProtocolAsset,
  filterConfidentialPortfolioMappings,
  projectConfidentialOnlyEvmAssets
} from './confidential-funding-portfolio'
export {
  CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID,
  confidentialPrivateTokenId,
  getConfidentialAvailableForAsset,
  mergeConfidentialBalancesIntoPortfolio,
  type ConfidentialPortfolioAssetMapping,
  type ConfidentialPortfolioBalance
} from '@/core/portfolio/confidential-balances'
export {
  projectShieldDappBalances,
  projectShieldDappCatalog,
  projectShieldDappDepositStatus,
  projectShieldDappOperationDetails,
  projectShieldDappPlanStatus,
  projectShieldDappQuote,
  selectShieldSameTokenAsset,
  shieldDappOperationReport,
  shieldDappPlanAction,
  shieldSameDecimalsQuoteDifferenceRaw,
  unknownShieldDappOperation,
  type ShieldDappBalance,
  type ShieldDappChain,
  type ShieldDappOperationDetails,
  type ShieldDappOperationReport,
  type ShieldDappOperationStatus,
  type ShieldDappStatusProjection,
  type ShieldDappToken
} from './shield-dapp-projection'
