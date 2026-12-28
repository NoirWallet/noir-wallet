export interface MessageSigning<Context, Message, Signature> {
  readonly signMessage: (context: Context, message: Message) => Promise<Signature>
}

export interface TransactionSigning<Context, Transaction, Signed = string> {
  readonly signTransaction: (context: Context, transaction: Transaction) => Promise<Signed>
}

export interface ZcashMessageSignature {
  readonly signature: string
  readonly address: string
  readonly pubkey: string
}
