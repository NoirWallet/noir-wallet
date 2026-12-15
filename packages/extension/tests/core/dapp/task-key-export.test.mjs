import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  filePasswordProblem,
  readTaskKeyExportView,
  readTaskKeyFile,
  taskKeyFileName
} from '../../../src/popup/services/task-key-export.ts'

// What the Background opens the key export window with.
const EXPORT = Object.freeze({
  taskSequence: 9,
  scene: 'meme',
  legs: [
    { legIndex: 0, address: `0x${'11'.repeat(20)}` },
    { legIndex: 1, address: `0x${'22'.repeat(20)}` }
  ]
})

test('the key export window reads what the Background opens it with, and nothing else', () => {
  expect(readTaskKeyExportView(EXPORT)).toEqual(EXPORT)
  expect(taskKeyFileName(EXPORT.taskSequence)).toBe('noir-task-9-keys.json')
  for (const broken of [
    null,
    { ...EXPORT, taskSequence: '9' },
    { ...EXPORT, scene: undefined },
    { ...EXPORT, legs: [] },
    {
      ...EXPORT,
      legs: [{ legIndex: 0, address: 'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu' }]
    }
  ]) {
    expect(readTaskKeyExportView(broken)).toBeNull()
  }
})

test('the key file’s password has 8 characters and is typed the same twice', () => {
  expect(filePasswordProblem('', '')).toBe('Use at least 8 characters.')
  expect(filePasswordProblem('7 chars', '7 chars')).toBe('Use at least 8 characters.')
  expect(filePasswordProblem('8 letter', '')).toBe('The passwords do not match.')
  expect(filePasswordProblem('8 letter', '8 Letter')).toBe('The passwords do not match.')
  expect(filePasswordProblem('8 letter', '8 letter')).toBeNull()
})

test('the window saves only a key file the Background answered with', () => {
  expect(readTaskKeyFile({ file: '{"type":"noir-task-keys"}' })).toBe('{"type":"noir-task-keys"}')
  for (const answer of [undefined, null, {}, { file: '' }, { file: 1 }]) {
    expect(() => readTaskKeyFile(answer)).toThrow('Noir Wallet could not finish the request.')
  }
})
