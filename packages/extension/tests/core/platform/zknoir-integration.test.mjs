import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isWorkbenchOrigin,
  shouldAutoConnectDApp,
  workbenchOriginFor
} from '../../../src/core/dapp/first-party-policy.ts'

test('only exact app origins auto-connect; the preview workbench cannot', context => {
  const app = 'https://preview.example'
  const workbench = 'https://workbench.example'
  assert.equal(shouldAutoConnectDApp(app), false)
  for (const origin of [app, workbench, 'https://www.zknoir.com']) {
    assert.equal(isWorkbenchOrigin(origin), false)
  }
  globalThis.__PR_APP_ORIGIN__ = app
  globalThis.__PR_WORKBENCH_ORIGIN__ = workbench
  context.after(() => {
    delete globalThis.__PR_APP_ORIGIN__
    delete globalThis.__PR_WORKBENCH_ORIGIN__
  })
  for (const origin of ['https://app.zknoir.com', app]) {
    assert.equal(shouldAutoConnectDApp(origin), true)
    assert.equal(workbenchOriginFor(origin), origin)
  }
  assert.equal(shouldAutoConnectDApp(workbench), false)
  assert.equal(isWorkbenchOrigin(workbench), true)
  assert.equal(workbenchOriginFor(null), workbench)
  assert.equal(workbenchOriginFor('https://evil.example'), workbench)
  for (const origin of [
    'http://app.zknoir.com',
    'https://evil.app.zknoir.com',
    'https://app.zknoir.com:8443',
    app + '/lending',
    app + '.evil.example',
    workbench + '.evil.example'
  ]) {
    assert.equal(isWorkbenchOrigin(origin), false, origin)
    assert.equal(shouldAutoConnectDApp(origin), false, origin)
  }
})

test('only development builds serve a local workbench', context => {
  const local = 'http://localhost:5005'
  assert.equal(isWorkbenchOrigin(local), false)
  globalThis.__BUILD_CHANNEL__ = 'development'
  context.after(() => Reflect.deleteProperty(globalThis, '__BUILD_CHANNEL__'))
  assert.equal(workbenchOriginFor(local), local)
  assert.equal(isWorkbenchOrigin('http://127.0.0.1:5173'), true)
  assert.equal(isWorkbenchOrigin('http://localhost.evil.com:5005'), false)
  assert.equal(isWorkbenchOrigin('https://localhost:5005'), false)
})
