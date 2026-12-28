export interface TransactionAdapter<
  Build extends readonly unknown[],
  Review,
  Estimate extends readonly unknown[],
  Fee,
  Submission
> {
  readonly buildTransaction: (...input: Build) => Review | Promise<Review>
  readonly estimateFee: (...input: Estimate) => Promise<Fee>
  readonly sendTransaction: (review: Review) => Promise<Submission>
}
