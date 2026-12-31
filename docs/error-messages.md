# Error Message Reference

[The shared classifier](../packages/extension/src/lib/errors.ts) selects the first matching rule after handling known balance, recovery and private transport failures. Its keys refer to the [translation catalogs](../packages/extension/src/i18n/messages/). For a failed operation, use `presentError(cause, t, fallback)` with a localized, operation-specific fallback. Only show verified amounts and other safe parameters. Never display or log the raw cause or `technicalMessage`.

## Shared Classifier

Use `classifyError()` when a caller also needs retry eligibility or the affected balance. Keep authorization, recovery and retry decisions independent of translated messages. Use field feedback for invalid inputs, a single inline notice for an actionable failure, or a toast for an isolated action. Do not repeat the same failure in multiple places.

[Swap quote handling](../packages/extension/src/services/swap/swap-quote-error-message.ts) distinguishes an unavailable route from a temporary quote or fee failure. Show a verified provider minimum when available. Only offer a slippage adjustment for a price-limit failure. A failed refresh must not authorize a submission with stale fees.

## Unlock And Backup

The unlock form uses the structured result from [unlock-failure-message.ts](../packages/extension/src/services/wallet/unlock-failure-message.ts). Only authentication failures increment the incorrect-password count. Missing or damaged credentials and operation failures follow separate recovery paths.

| User message                                                                  | Cause                                                                                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Wallet access data is missing. Restore from your secret phrase.               | The selected wallet's local credential is missing.                                   |
| Wallet access data is damaged. Restore from your secret phrase.               | The selected credential structure is invalid.                                        |
| Could not unlock the wallet.                                                 | Unlock operation failed for another reason.                                          |
| Incorrect password / Incorrect password. N attempts remaining.                | Authentication failed; the remaining count appears when at most two attempts remain. |
| Backup words do not match this wallet. View your secret phrase and try again. | Backup or deletion verification words do not match the selected wallet.              |
| Unlock and view this wallet's secret phrase before verifying its backup.      | Backup credential cannot be read.                                                    |

The backup and deletion flows classify failures before displaying them; unrecognized internal errors are not shown verbatim. Locking, changing the selected wallet, or aborting deletion cancels an in-progress backup confirmation. Interrupted deletion keeps its cleanup record until a successful retry.

## Retries And Transaction Safety

Only operations explicitly wrapped in `withRetry()` use the classifier's retryable flag. The default is three attempts total, with 1- and 2-second waits; callers may override the attempt count and base delay. A nonretryable error or the last failure ends with the mapped user message.

Do not interpret retryable as permission to rebroadcast a transaction when broadcast may have succeeded. Check Activity and local records first. See the [transaction lifecycle](./mutil-chain/architecture/transaction-lifecycle.md).
