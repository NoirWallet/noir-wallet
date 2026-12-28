import type { ComponentType } from 'react'
import type { SendFamily } from '@/services/send/send-family'
import { BitcoinNetworkSendForm } from '../bitcoin/BitcoinNetworkSendForm'
import { EvmNetworkSendForm } from '../evm/EvmNetworkSendForm'
import { NearNetworkSendForm } from '../near/NearNetworkSendForm'
import { SolanaNetworkSendForm } from '../solana/SolanaNetworkSendForm'
import type { RegisteredNetworkSendFormProps } from './network-send-form-shared'

export const networkSendForms = {
  bitcoin: BitcoinNetworkSendForm,
  evm: EvmNetworkSendForm,
  near: NearNetworkSendForm,
  solana: SolanaNetworkSendForm
} satisfies Record<SendFamily, ComponentType<RegisteredNetworkSendFormProps>>
