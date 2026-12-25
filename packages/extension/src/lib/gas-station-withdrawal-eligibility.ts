/** Main-wallet accounts share one Gas Station ledger, so withdrawal follows walletId. */
export function isMainWalletWithdrawalAccount(input: {
  mainKeyDomainId: string | null | undefined
  keyDomainId: string | null | undefined
}): boolean {
  return Boolean(input.mainKeyDomainId) && input.mainKeyDomainId === input.keyDomainId
}
