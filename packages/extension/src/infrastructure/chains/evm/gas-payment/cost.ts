const EXCHANGE_RATE_SCALE = 10n ** 18n

export interface UserOperationGasComponents {
  readonly preVerificationGas: bigint
  readonly verificationGasLimit: bigint
  readonly callGasLimit: bigint
  readonly paymasterVerificationGasLimit: bigint
  readonly paymasterPostOpGasLimit: bigint
}

export function maxUserOperationGas(components: UserOperationGasComponents): bigint {
  return (
    components.preVerificationGas +
    components.verificationGasLimit +
    components.callGasLimit +
    components.paymasterVerificationGasLimit +
    components.paymasterPostOpGasLimit
  )
}

/** Ceil of `(maxGas + postOpGas) * maxFeePerGas * exchangeRate / 10^18`. */
export function maxTokenCost(input: {
  readonly maxGas: bigint
  readonly postOpGas: bigint
  readonly maxFeePerGas: bigint
  readonly exchangeRate: bigint
}): bigint {
  for (const value of [input.maxGas, input.postOpGas, input.maxFeePerGas, input.exchangeRate]) {
    if (value < 0n) throw new Error('Sponsored fee inputs must be non-negative')
  }
  const numerator = (input.maxGas + input.postOpGas) * input.maxFeePerGas * input.exchangeRate
  return (numerator + EXCHANGE_RATE_SCALE - 1n) / EXCHANGE_RATE_SCALE
}

export function maxTokenCostFromComponents(
  components: UserOperationGasComponents,
  input: {
    readonly postOpGas: bigint
    readonly maxFeePerGas: bigint
    readonly exchangeRate: bigint
  }
): bigint {
  return maxTokenCost({ maxGas: maxUserOperationGas(components), ...input })
}

/** Configured token decimals must match the asset the user selected. */
export function assertTokenDecimals(configured: number, observed: number): void {
  if (!Number.isInteger(configured) || configured < 0 || configured > 255) {
    throw new Error('Configured fee token decimals are invalid')
  }
  if (!Number.isInteger(observed) || observed < 0 || observed > 255) {
    throw new Error('Fee token decimals are invalid')
  }
  if (configured !== observed) {
    throw new Error('Fee token decimals do not match the configured token')
  }
}
