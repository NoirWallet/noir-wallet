import { Buffer } from 'buffer'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from '@solana/web3.js'
import { SOLANA_TOKEN_PROGRAMS, type SolanaTokenProgram } from './solana-rpc-types'

// Transactions a task leg sends on its own behalf. Each one sets its compute budget explicitly, so
// its fee is known before it is built and a sweep can leave the leg at exactly zero lamports.

const SIGNATURE_FEE_LAMPORTS = 5_000n
// A transfer and the two budget instructions consume under 500 compute units.
const SWEEP_COMPUTE_UNIT_LIMIT = 1_000
// CloseAccount consumes about 3,000 compute units per account.
const CLOSE_COMPUTE_UNITS_PER_ACCOUNT = 4_000
const CLOSE_ACCOUNT_INSTRUCTION = 9
export const SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 20_000n

export interface BuiltSolanaTaskTransaction {
  readonly transactionBase64: string
  readonly feeLamports: string
}

export function solanaTaskTransactionFee(
  computeUnitLimit: number,
  computeUnitPriceMicroLamports: bigint
): string {
  const priority =
    (BigInt(computeUnitLimit) * computeUnitPriceMicroLamports + 999_999n) / 1_000_000n
  return (SIGNATURE_FEE_LAMPORTS + priority).toString()
}

export function solanaSweepFee(
  computeUnitPriceMicroLamports = SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS
): string {
  return solanaTaskTransactionFee(SWEEP_COMPUTE_UNIT_LIMIT, computeUnitPriceMicroLamports)
}

function encode(
  payer: string,
  recentBlockhash: string,
  instructions: readonly TransactionInstruction[]
): string {
  const message = new TransactionMessage({
    payerKey: new PublicKey(payer),
    recentBlockhash,
    instructions: [...instructions]
  }).compileToLegacyMessage()
  return Buffer.from(new VersionedTransaction(message).serialize()).toString('base64')
}

function budget(units: number, microLamports: bigint): TransactionInstruction[] {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports })
  ]
}

/** Sends lamports from the leg; with the whole balance minus the fee, the leg closes at zero. */
export function buildSolanaSweepTransaction(
  input: Readonly<{
    sender: string
    recipient: string
    lamports: string
    recentBlockhash: string
    computeUnitPriceMicroLamports?: bigint
  }>
): BuiltSolanaTaskTransaction {
  if (input.sender === input.recipient) throw new Error('A sweep must leave the leg')
  const price = input.computeUnitPriceMicroLamports ?? SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS
  const lamports = BigInt(input.lamports)
  if (lamports <= 0n) throw new Error('Sweep amount must be positive')
  return Object.freeze({
    transactionBase64: encode(input.sender, input.recentBlockhash, [
      ...budget(SWEEP_COMPUTE_UNIT_LIMIT, price),
      SystemProgram.transfer({
        fromPubkey: new PublicKey(input.sender),
        toPubkey: new PublicKey(input.recipient),
        lamports
      })
    ]),
    feeLamports: solanaSweepFee(price)
  })
}

/** Closes empty token accounts; their rent and any wrapped SOL return to the owning leg. */
export function buildSolanaCloseAccountsTransaction(
  input: Readonly<{
    owner: string
    accounts: readonly Readonly<{ address: string; program: SolanaTokenProgram }>[]
    recentBlockhash: string
    computeUnitPriceMicroLamports?: bigint
  }>
): BuiltSolanaTaskTransaction {
  if (input.accounts.length === 0) throw new Error('No token account to close')
  const price = input.computeUnitPriceMicroLamports ?? SOLANA_TASK_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS
  const owner = new PublicKey(input.owner)
  const units = CLOSE_COMPUTE_UNITS_PER_ACCOUNT * input.accounts.length
  return Object.freeze({
    transactionBase64: encode(input.owner, input.recentBlockhash, [
      ...budget(units, price),
      ...input.accounts.map(
        account =>
          new TransactionInstruction({
            programId: new PublicKey(SOLANA_TOKEN_PROGRAMS[account.program].programId),
            keys: [
              { pubkey: new PublicKey(account.address), isSigner: false, isWritable: true },
              { pubkey: owner, isSigner: false, isWritable: true },
              { pubkey: owner, isSigner: true, isWritable: false }
            ],
            data: Buffer.from([CLOSE_ACCOUNT_INSTRUCTION])
          })
      )
    ]),
    feeLamports: solanaTaskTransactionFee(units, price)
  })
}
