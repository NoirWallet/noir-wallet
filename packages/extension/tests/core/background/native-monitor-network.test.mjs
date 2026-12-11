import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const describe = it.describe

const readSource = path => readFileSync(new URL(path, import.meta.url), 'utf-8')

const monitorSource = readSource(
  '../../../src/background/network/shared/native-transaction-monitor.ts'
)
const runtimeSource = readSource('../../../src/background/network/shared/multichain-runtime.ts')

describe('native transaction monitor network settings', () => {
  it('builds Solana and NEAR monitors from the active endpoint settings', () => {
    assert.match(
      monitorSource,
      /resolveNearRuntimeNetworkConfig\(DEFAULT_NETWORK, endpointSettings\)/
    )
    assert.match(
      monitorSource,
      /resolveSolanaRuntimeNetworkConfig\(DEFAULT_NETWORK, endpointSettings\)/
    )
    assert.match(monitorSource, /createConfiguredNearRpcClient\(\{ chainId, rpcUrl \}\)/)
    assert.match(monitorSource, /createConfiguredSolanaRpcClient\(\{ chainId, rpcUrl \}\)/)
  })

  it('initializes Solana and NEAR monitors after a runtime rebuild', () => {
    assert.match(runtimeSource, /this\.solanaTransactionMonitor\?\.init\(\)/)
    assert.match(runtimeSource, /this\.nearTransactionMonitor\?\.init\(\)/)
  })

  it('schedules confidential funding recovery when the coordinator is replaced', () => {
    assert.match(runtimeSource, /resumeRecovery: !isRuntimeReconfiguration/)
    assert.match(
      runtimeSource,
      /isRuntimeReconfiguration && this\.confidentialFundingCoordinator/
    )
    assert.match(
      runtimeSource,
      /chrome\.alarms[\s\S]*\.create\(CONFIDENTIAL_FUNDING_MONITOR_ALARM, \{ delayInMinutes: 0\.1 \}\)/
    )
    assert.doesNotMatch(runtimeSource, /confidentialFundingCoordinator\.resumeAll\(/)
  })
})
