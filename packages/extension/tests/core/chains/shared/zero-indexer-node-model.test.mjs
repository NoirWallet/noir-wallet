import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  selectedZeroIndexerNodeLabel,
  validateZeroIndexerNodeUrl
} from '../../../../src/services/chains/zcash/zero-indexer-node-model.ts'

const baseStatus = {
  network: 'mainnet',
  enabled: true,
  mode: 'auto',
  selectedEndpointId: null,
  managedEndpoints: [{ id: 'managed', label: 'Managed', url: 'https://managed.example' }],
  customEndpoints: [{ id: 'custom:one', label: 'Mine', url: 'https://mine.example' }],
  orderedEndpointIds: ['managed', 'custom:one'],
  probes: {}
}

describe('ZeroIndexer node settings', () => {
  it('shows Auto or the fixed node, including a custom node', () => {
    assert.equal(selectedZeroIndexerNodeLabel(baseStatus), 'Auto')
    assert.equal(
      selectedZeroIndexerNodeLabel({
        ...baseStatus,
        mode: 'fixed',
        selectedEndpointId: 'custom:one'
      }),
      'Mine'
    )
  })

  it('keeps invalid URLs in the URL field before asking the background to verify a node', () => {
    assert.equal(validateZeroIndexerNodeUrl(''), 'networks.enterUrl')
    assert.equal(validateZeroIndexerNodeUrl('http://node.example'), 'networks.invalidNodeUrl')
    assert.equal(
      validateZeroIndexerNodeUrl('https://user:pass@node.example'),
      'networks.invalidNodeUrl'
    )
    assert.equal(
      validateZeroIndexerNodeUrl('https://node.example?key=value'),
      'networks.invalidNodeUrl'
    )
    assert.equal(validateZeroIndexerNodeUrl(' https://node.example '), null)
  })
})
