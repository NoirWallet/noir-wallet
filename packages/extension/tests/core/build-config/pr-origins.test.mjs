import assert from 'node:assert/strict'
import test from 'node:test'

import { resolvePrOrigins } from '../../../scripts/lib/extension-build-config.ts'

const preview = {
  GITHUB_EVENT_NAME: 'pull_request',
  BUILD_CHANNEL: 'beta',
  PR_APP_ORIGIN: 'https://preview.example',
  PR_WORKBENCH_ORIGIN: 'https://workbench.example'
}

test('keeps app and workbench origins independent in repository and fork previews', () => {
  assert.deepEqual(resolvePrOrigins(preview), {
    app: preview.PR_APP_ORIGIN,
    workbench: preview.PR_WORKBENCH_ORIGIN
  })
  assert.deepEqual(
    resolvePrOrigins({ ...preview, BUILD_CHANNEL: 'development', PR_APP_ORIGIN: '' }),
    { app: null, workbench: preview.PR_WORKBENCH_ORIGIN }
  )
})

test('ignores configured preview origins outside explicit PR preview builds', () => {
  for (const override of [
    { GITHUB_EVENT_NAME: 'push' },
    { BUILD_CHANNEL: 'production' },
    { BUILD_CHANNEL: undefined }
  ]) {
    assert.deepEqual(resolvePrOrigins({ ...preview, ...override }), { app: null, workbench: null })
  }
})

test('rejects insecure URLs and URLs that are not exact origins', () => {
  assert.throws(() => resolvePrOrigins({ ...preview, PR_APP_ORIGIN: 'http://preview.example' }))
  assert.throws(() =>
    resolvePrOrigins({ ...preview, PR_WORKBENCH_ORIGIN: 'https://workbench.example/path' })
  )
})
