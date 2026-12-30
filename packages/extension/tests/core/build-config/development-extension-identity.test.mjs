import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createPublicKey } from 'node:crypto'
import {
  DEVELOPMENT_EXTENSION_PUBLIC_KEY,
  isLocalInstallBuild,
  isMarkedTestBuild,
  resolveBuildChannel,
  resolveDevelopmentExtensionKey,
  resolveServiceEnvironment,
  testBuildVersionName
} from '../../../scripts/lib/extension-build-config.ts'

test.describe('development extension identity', () => {
  test('uses one valid fixed public key for the local dev server', () => {
    expect(resolveDevelopmentExtensionKey({ EXTENSION_DEV_SERVER: '1' })).toBe(
      DEVELOPMENT_EXTENSION_PUBLIC_KEY
    )

    const publicKey = createPublicKey({
      key: Buffer.from(DEVELOPMENT_EXTENSION_PUBLIC_KEY, 'base64'),
      format: 'der',
      type: 'spki'
    })
    expect(publicKey.asymmetricKeyType).toBe('rsa')
  })

  test('pins a local install build to the dev server key, so Chrome keeps its wallet data', () => {
    expect(isLocalInstallBuild({ LOCAL_INSTALL: '1' })).toBe(true)
    expect(resolveDevelopmentExtensionKey({ LOCAL_INSTALL: '1' })).toBe(
      DEVELOPMENT_EXTENSION_PUBLIC_KEY
    )
    expect(
      resolveDevelopmentExtensionKey({ LOCAL_INSTALL: '1', BUILD_CHANNEL: 'development' })
    ).toBe(DEVELOPMENT_EXTENSION_PUBLIC_KEY)
    expect(() =>
      resolveDevelopmentExtensionKey({ LOCAL_INSTALL: '1', BUILD_CHANNEL: 'beta' })
    ).toThrow(/LOCAL_INSTALL requires BUILD_CHANNEL=development/)
    expect(isLocalInstallBuild({ LOCAL_INSTALL: '1', PLAYWRIGHT_E2E: '1' })).toBe(false)
    expect(isLocalInstallBuild({ LOCAL_INSTALL: '1', EXTENSION_DEV_SERVER: '1' })).toBe(false)
    expect(isLocalInstallBuild({})).toBe(false)
  })

  test('pins the packaged test build, so a newer one keeps its wallet data in any folder', () => {
    expect(resolveDevelopmentExtensionKey({ TEST_PACKAGE: '1' })).toBe(
      DEVELOPMENT_EXTENSION_PUBLIC_KEY
    )
    expect(() =>
      resolveDevelopmentExtensionKey({ TEST_PACKAGE: '1', BUILD_CHANNEL: 'production' })
    ).toThrow(/TEST_PACKAGE requires BUILD_CHANNEL=development/)
  })

  test('does not pin non-dev-server extension builds', () => {
    expect(resolveDevelopmentExtensionKey({})).toBeUndefined()
    expect(resolveDevelopmentExtensionKey({ BUILD_CHANNEL: 'beta' })).toBeUndefined()
    expect(resolveDevelopmentExtensionKey({ BUILD_CHANNEL: 'production' })).toBeUndefined()
    expect(
      resolveDevelopmentExtensionKey({ PLAYWRIGHT_E2E: '1', BUILD_CHANNEL: 'development' })
    ).toBeUndefined()
  })

  test('marks every build but releases and browser verification as a test build', () => {
    // The dev server, and packages built for testers without a channel or as development.
    expect(isMarkedTestBuild({ EXTENSION_DEV_SERVER: '1' })).toBe(true)
    expect(isMarkedTestBuild({})).toBe(true)
    expect(isMarkedTestBuild({ BUILD_CHANNEL: 'development' })).toBe(true)
    // Store releases, PR previews, and isolated browser-verification builds keep the store marks.
    expect(isMarkedTestBuild({ BUILD_CHANNEL: 'production' })).toBe(false)
    expect(isMarkedTestBuild({ BUILD_CHANNEL: 'beta' })).toBe(false)
    expect(isMarkedTestBuild({ PLAYWRIGHT_E2E: '1' })).toBe(false)
    expect(isMarkedTestBuild({ PLAYWRIGHT_E2E: '1', BUILD_CHANNEL: 'development' })).toBe(false)
  })

  test('stamps a test build with when, in local time, and from which commit it was built', () => {
    const builtAt = new Date(2026, 11, 8, 9, 5)
    expect(testBuildVersionName('2.1.4', builtAt, '904f290a')).toBe(
      '2.1.4-dev.20261208.0905 (904f290a)'
    )
    expect(testBuildVersionName('2.1.4', builtAt)).toBe('2.1.4-dev.20261208.0905')
  })

  test('rejects a release channel combined with the dev server', () => {
    expect(() =>
      resolveDevelopmentExtensionKey({ EXTENSION_DEV_SERVER: '1', BUILD_CHANNEL: 'beta' })
    ).toThrow('EXTENSION_DEV_SERVER requires BUILD_CHANNEL=development')
    expect(() =>
      resolveDevelopmentExtensionKey({ EXTENSION_DEV_SERVER: '1', BUILD_CHANNEL: 'production' })
    ).toThrow('EXTENSION_DEV_SERVER requires BUILD_CHANNEL=development')
  })
})

test('rejects misspelled build channels instead of bypassing release configuration', () => {
  expect(resolveBuildChannel(undefined)).toBe('development')
  expect(() => resolveBuildChannel('')).toThrow(/BUILD_CHANNEL/)
  expect(() => resolveBuildChannel('prod')).toThrow(/BUILD_CHANNEL/)
})

test('defaults to production services and permits staging only for non-production channels', () => {
  expect(resolveServiceEnvironment(undefined, 'development')).toBe('production')
  expect(resolveServiceEnvironment(undefined, 'beta')).toBe('production')
  expect(resolveServiceEnvironment('staging', 'beta')).toBe('staging')
  expect(() => resolveServiceEnvironment('staging', 'production')).toThrow(/SERVICE_ENV=production/)
  expect(() => resolveServiceEnvironment('testnet', 'development')).toThrow(/SERVICE_ENV/)
})
