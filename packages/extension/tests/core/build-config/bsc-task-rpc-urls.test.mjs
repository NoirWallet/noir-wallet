import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_BSC_TASK_RPC_URLS,
  resolveBscTaskRpcUrls
} from '../../../scripts/lib/extension-build-config.ts'

test('task trades use the default BSC nodes unless a build lists its own', () => {
  assert.deepEqual(resolveBscTaskRpcUrls(undefined), DEFAULT_BSC_TASK_RPC_URLS)
  assert.deepEqual(resolveBscTaskRpcUrls(' , '), DEFAULT_BSC_TASK_RPC_URLS)
  assert.deepEqual(
    resolveBscTaskRpcUrls(' https://paid.example/v1/key , https://bsc-rpc.publicnode.com '),
    ['https://paid.example/v1/key', 'https://bsc-rpc.publicnode.com']
  )
})

test('a listed BSC node must be https and carry no credentials in its authority', () => {
  for (const configured of [
    'http://paid.example',
    'paid.example',
    'https://user:secret@paid.example',
    'https://a.example,ftp://b.example'
  ]) {
    assert.throws(() => resolveBscTaskRpcUrls(configured), /BSC_TASK_RPC_URLS/)
  }
  assert.throws(
    () =>
      resolveBscTaskRpcUrls(
        'https://a.example,https://b.example,https://c.example,https://d.example,https://e.example'
      ),
    /at most 4/
  )
})
