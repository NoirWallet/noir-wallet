import { test } from 'node:test'
import { expect } from '@playwright/test'

import { BackgroundNativeTransferDAppHandler } from '../../../src/background/dapp/native-transfer-dapp-handler.ts'

const configs = [
  {
    providerId: 'solana',
    familyName: 'Solana',
    chainId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    chainName: 'Solana Devnet',
    address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
    connectApprovalAction: 'solanaConnect'
  },
  {
    providerId: 'near',
    familyName: 'NEAR',
    chainId: 'near:testnet',
    chainName: 'NEAR Testnet',
    address: '00'.repeat(32),
    publicKey: `ed25519:${'1'.repeat(32)}`,
    connectApprovalAction: 'nearConnect'
  }
]

function harness(config, overrides = {}) {
  const { approvalSelectedIds, ...optionOverrides } = overrides
  let authorization = null
  let unlocked = true
  const approvalCalls = []
  const events = []
  const makeContext = (accountId, address, accountIndex = 0) => ({
    chainAccount: {
      id: `chain-account:${config.providerId}:${accountId}`,
      scope: {
        keyDomainId: 'wallet-1',
        accountId,
        chainId: config.chainId
      },
      derivation: { scheme: 'slip10', path: 'm/test' },
      identity: { kind: 'account-identifier', value: address },
      createdAt: 1
    },
    accountIndex,
    keyDomainSource: { kind: 'software', mnemonicWordCount: 24 },
    ...(config.publicKey === undefined ? {} : { publicKey: config.publicKey })
  })
  let context = makeContext('account-1', config.address)
  const manager = {
    async getAllConnections() {
      return authorization
        ? [{ origin: 'https://dapp.example', chainAuthorizations: [authorization] }]
        : []
    },
    async getChainAuthorization() {
      return authorization
    },
    async getAuthorizationRevision() {
      return 1
    },
    async setChainAuthorizedAccounts(_origin, _tabInfo, chainId, accounts, binding) {
      authorization = { chainId, accounts, binding }
    },
    async removeChainAuthorization() {
      authorization = null
    }
  }
  const approval = {
    async requestExternalApproval(origin, action, data) {
      approvalCalls.push({ origin, action, data })
      return {
        approved: true,
        requestId: action,
        ...(approvalSelectedIds === undefined ? {} : { selectedIds: approvalSelectedIds })
      }
    },
    async broadcastProviderEvent(origin, chainId, eventName, data) {
      events.push({ origin, chainId, eventName, data })
    },
    cancelPendingApprovals() {
      return 1
    }
  }
  const options = {
    ...config,
    manager,
    approval,
    loadActiveContext: async () => context,
    hasUnlockSession: async () => unlocked,
    runActiveOperation: operation => operation(),
    parseAddress: value => value,
    ...optionOverrides
  }
  return {
    handler: new BackgroundNativeTransferDAppHandler(options),
    approvalCalls,
    events,
    manager,
    setUnlocked(value) {
      unlocked = value
    },
    setActiveAccount(accountId, address, accountIndex = 0) {
      context = makeContext(accountId, address, accountIndex)
    }
  }
}

for (const config of configs) {
  test.describe(`${config.familyName} dApp handler`, () => {
    test('authorizes and returns only the connected account', async () => {
      const state = harness(config)
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([])
      await expect(
        state.handler.request({ method: 'connect' }, 'https://dapp.example', {
          title: 'DApp',
          favIconUrl: 'https://dapp.example/icon.png',
          pageUrl: 'https://dapp.example/swap'
        })
      ).resolves.toEqual({
        address: config.address,
        ...(config.publicKey === undefined ? {} : { publicKey: config.publicKey })
      })
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([config.address])
      expect(state.approvalCalls.map(call => call.action)).toEqual([config.connectApprovalAction])
      expect(state.approvalCalls[0].data.favicon).toBe('https://dapp.example/icon.png')
      expect(state.approvalCalls[0].data.faviconPageUrl).toBe('https://dapp.example/swap')
    })

    test('reuses an existing account authorization for a silent account request', async () => {
      const state = harness(config)
      await state.handler.request({ method: 'requestAccounts' }, 'https://dapp.example', {})
      await state.handler.request({ method: 'requestAccounts' }, 'https://dapp.example', {})
      expect(state.approvalCalls.map(call => call.action)).toEqual([config.connectApprovalAction])
    })

    test('persists and returns every account selected during explicit connect', async () => {
      const currentId = JSON.stringify(['wallet-1', 'account-1'])
      const secondId = JSON.stringify(['wallet-2', 'account-2'])
      const secondAddress =
        config.providerId === 'solana'
          ? '7gyGAp71YXQRoxmFBaHxofQXAipvgHyBKPyfUFJVDZzR'
          : 'second.testnet'
      const state = harness(config, {
        approvalSelectedIds: [currentId, secondId],
        listAccounts: async () => [
          {
            id: currentId,
            label: 'Wallet 1 · Account 1',
            reference: { walletId: 'wallet-1', accountId: 'account-1' },
            address: config.address
          },
          {
            id: secondId,
            label: 'Wallet 2 · Account 2',
            reference: { walletId: 'wallet-2', accountId: 'account-2' },
            address: secondAddress
          }
        ]
      })

      await state.handler.request({ method: 'connect' }, 'https://dapp.example', {})
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([config.address, secondAddress])
      expect(state.approvalCalls[0].data.accounts[0].required).toBe(true)
    })

    test('hides accounts while locked and broadcasts revocation on disconnect', async () => {
      const state = harness(config)
      await state.handler.request({ method: 'connect' }, 'https://dapp.example', {})
      state.setUnlocked(false)
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([])
      state.setUnlocked(true)
      await state.handler.request({ method: 'disconnect' }, 'https://dapp.example', {})
      expect(state.events.at(-1)).toEqual({
        origin: 'https://dapp.example',
        chainId: config.providerId,
        eventName: 'accountsChanged',
        data: []
      })
    })

    test('hides provider accounts when the current account is unauthorized', async () => {
      const accountA = JSON.stringify(['wallet-1', 'account-1'])
      const accountB = JSON.stringify(['wallet-1', 'account-2'])
      const accountC = JSON.stringify(['wallet-1', 'account-3'])
      const addressB =
        config.providerId === 'solana'
          ? '7gyGAp71YXQRoxmFBaHxofQXAipvgHyBKPyfUFJVDZzR'
          : 'second.testnet'
      const addressC =
        config.providerId === 'solana'
          ? '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'
          : 'third.testnet'
      const state = harness(config, {
        approvalSelectedIds: [accountA, accountB],
        listAccounts: async () => [
          {
            id: accountA,
            label: 'Wallet 1 · Account 1',
            reference: { walletId: 'wallet-1', accountId: 'account-1' },
            address: config.address
          },
          {
            id: accountB,
            label: 'Wallet 1 · Account 2',
            reference: { walletId: 'wallet-1', accountId: 'account-2' },
            address: addressB
          },
          {
            id: accountC,
            label: 'Wallet 1 · Account 3',
            reference: { walletId: 'wallet-1', accountId: 'account-3' },
            address: addressC
          }
        ]
      })

      await state.handler.request({ method: 'connect' }, 'https://dapp.example', {})
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([config.address, addressB])

      state.setActiveAccount('account-3', addressC, 2)
      state.events.length = 0
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([])
      await expect(state.handler.loadAuthorizedAccount('https://dapp.example')).rejects.toThrow(
        `This site is not authorized for ${config.familyName}.`
      )
      await expect(state.handler.getSessionAccounts('https://dapp.example')).resolves.toEqual([
        config.address,
        addressB
      ])
      expect(
        state.events.filter(event => event.eventName === 'accountCapabilitiesChanged')
      ).toEqual([])
      await state.handler.notifyAccountsChanged('https://dapp.example')
      expect(state.events.at(-1)).toEqual({
        origin: 'https://dapp.example',
        chainId: config.providerId,
        eventName: 'accountsChanged',
        data: []
      })

      state.setActiveAccount('account-1', config.address)
      await expect(
        state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
      ).resolves.toEqual([config.address, addressB])
    })

    test('limits a wallet-side account event to the requested site', async () => {
      const state = harness(config)
      const origin = 'https://dapp.example'
      const other = 'https://other.example'
      await state.handler.request({ method: 'connect' }, origin, {})
      const getAllConnections = state.manager.getAllConnections.bind(state.manager)
      state.manager.getAllConnections = async () => {
        const connections = await getAllConnections()
        return [...connections, { ...connections[0], origin: other }]
      }
      state.events.length = 0
      await state.handler.notifyAccountsChanged(origin)
      expect(
        state.events
          .filter(event => event.eventName === 'accountsChanged')
          .map(event => event.origin)
      ).toEqual([origin])
      state.events.length = 0
      await state.handler.notifyAccountsChanged()
      expect(
        state.events
          .filter(event => event.eventName === 'accountsChanged')
          .map(event => event.origin)
      ).toEqual([origin, other])
    })
  })
}

test('NEAR private execution lists only the current Incognito account', async () => {
  const config = configs.find(item => item.providerId === 'near')
  const currentId = JSON.stringify(['wallet-1', 'account-1'])
  const secondId = JSON.stringify(['wallet-2', 'account-2'])
  const incognitoAddress = 'aa'.repeat(32)
  const state = harness(config, {
    approvalSelectedIds: [currentId, secondId],
    listAccounts: async () => [
      {
        id: currentId,
        label: 'Wallet 1 · Account 1',
        reference: { walletId: 'wallet-1', accountId: 'account-1' },
        address: config.address
      },
      {
        id: secondId,
        label: 'Wallet 2 · Account 2',
        reference: { walletId: 'wallet-2', accountId: 'account-2' },
        address: 'second.testnet'
      }
    ],
    resolveExecutionIdentity: async () => ({
      mode: 'private',
      address: incognitoAddress,
      publicKey: `ed25519:${'2'.repeat(32)}`,
      revision: 1
    })
  })

  await expect(
    state.handler.request({ method: 'connect' }, 'https://dapp.example', {})
  ).resolves.toEqual({
    address: incognitoAddress,
    publicKey: `ed25519:${'2'.repeat(32)}`
  })
  await expect(
    state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
  ).resolves.toEqual([incognitoAddress])
})

test('NEAR failed private identity does not fall back to the public account list', async () => {
  const config = configs.find(item => item.providerId === 'near')
  const state = harness(config, {
    resolveExecutionIdentity: async () => {
      throw new Error('Incognito NEAR identity is unavailable')
    }
  })
  await expect(
    state.handler.request({ method: 'connect' }, 'https://dapp.example', {})
  ).rejects.toThrow('Incognito NEAR identity is unavailable')
  await expect(
    state.handler.request({ method: 'getAccounts' }, 'https://dapp.example', {})
  ).resolves.toEqual([])
})
