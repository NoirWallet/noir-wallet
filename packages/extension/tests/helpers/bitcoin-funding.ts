import { address, networks, Transaction } from 'bitcoinjs-lib'

export function bitcoinFundingTransaction(
  recipient: string,
  valueSats = 100_000,
  network = networks.bitcoin
): Transaction {
  const funding = new Transaction()
  funding.version = 2
  funding.addInput(Buffer.alloc(32), 0xffffffff)
  funding.addOutput(address.toOutputScript(recipient, network), valueSats)
  return funding
}
