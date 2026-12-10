import { test } from 'node:test'
import { expect } from '@playwright/test'

import { parseRawSessionInfo } from '../../../src/infrastructure/keyring/multichain/raw-wallet-engine.ts'

const sessionId = 7

test.describe('parseRawSessionInfo', () => {
  test('keeps a mnemonic session without a private-key scope', () => {
    expect(parseRawSessionInfo({ sessionId, kind: 'mnemonic' })).toEqual({
      sessionId,
      kind: 'mnemonic'
    })
  })

  test('rejects nearKeyType on a mnemonic session', () => {
    expect(() =>
      parseRawSessionInfo({ sessionId, kind: 'mnemonic', nearKeyType: 'ed25519' })
    ).toThrow()
  })

  test('keeps existing private-key scopes when nearKeyType is absent', () => {
    expect(parseRawSessionInfo({ sessionId, kind: 'private_key', chainFamily: 'eip155' })).toEqual({
      sessionId,
      kind: 'private_key',
      chainFamily: 'eip155'
    })
    expect(
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'bip122',
        bitcoinNetwork: 'testnet'
      })
    ).toEqual({
      sessionId,
      kind: 'private_key',
      chainFamily: 'bip122',
      bitcoinNetwork: 'testnet'
    })
    expect(parseRawSessionInfo({ sessionId, kind: 'private_key', chainFamily: 'near' })).toEqual({
      sessionId,
      kind: 'private_key',
      chainFamily: 'near'
    })
  })

  test('accepts ed25519 and ml-dsa-65 on a NEAR private-key session', () => {
    expect(
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'near',
        nearKeyType: 'ed25519'
      })
    ).toEqual({
      sessionId,
      kind: 'private_key',
      chainFamily: 'near',
      nearKeyType: 'ed25519'
    })
    expect(
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'near',
        nearKeyType: 'ml-dsa-65'
      })
    ).toEqual({
      sessionId,
      kind: 'private_key',
      chainFamily: 'near',
      nearKeyType: 'ml-dsa-65'
    })
  })

  test('rejects nearKeyType outside a NEAR private-key session', () => {
    expect(() =>
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'eip155',
        nearKeyType: 'ed25519'
      })
    ).toThrow()
    expect(() =>
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'solana',
        nearKeyType: 'ml-dsa-65'
      })
    ).toThrow()
    expect(() =>
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'bip122',
        bitcoinNetwork: 'mainnet',
        nearKeyType: 'ed25519'
      })
    ).toThrow()
  })

  test('rejects an unknown nearKeyType and an unknown session field', () => {
    expect(() =>
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'near',
        nearKeyType: 'secp256k1'
      })
    ).toThrow()
    expect(() =>
      parseRawSessionInfo({
        sessionId,
        kind: 'private_key',
        chainFamily: 'near',
        nearKeyType: 'ed25519',
        dashNetwork: 'mainnet'
      })
    ).toThrow()
  })
})
