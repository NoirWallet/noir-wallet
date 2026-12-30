import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import {
  collectSourceFiles,
  extensionRoot,
  sourceRoot
} from '../../helpers/extension-source-files.mjs'

const approvalPageDir = join(sourceRoot, 'popup/pages/dapp/approval')
const SOURCE_EXTENSIONS = ['.ts', '.tsx']
const sourceFiles = collectSourceFiles(SOURCE_EXTENSIONS)
const SENSITIVE_IDENTIFIER =
  /^(?:seed|seedPhrase|mnemonic|password|passphrase|privateKey|spendingKey|sessionKey|sessionPassword|vault|signature|signed|signedMessage|pczt|rawPayload)$/i

function collectIdentifiers(node, result) {
  if (ts.isIdentifier(node)) result.add(node.text)
  node.forEachChild(child => collectIdentifiers(child, result))
}

function findSensitiveLogArguments() {
  const violations = []
  for (const file of sourceFiles) {
    const source = readFileSync(file, 'utf8')
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )

    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        (node.expression.expression.text === 'console' ||
          node.expression.expression.text === 'logger')
      ) {
        const identifiers = new Set()
        for (const argument of node.arguments) collectIdentifiers(argument, identifiers)
        const sensitive = [...identifiers].filter(identifier =>
          SENSITIVE_IDENTIFIER.test(identifier)
        )
        if (sensitive.length > 0) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
          violations.push(
            `${relative(extensionRoot, file)}:${position.line + 1} (${sensitive.join(', ')})`
          )
        }
      }
      node.forEachChild(visit)
    }

    visit(sourceFile)
  }
  return violations
}

test.describe('Sensitive data source gates', () => {
  test('does not pass secret-bearing identifiers to loggers', () => {
    expect(findSensitiveLogArguments()).toEqual([])
  })

  test('does not expose recovered credential passwords to extension pages', () => {
    for (const file of sourceFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, relative(extensionRoot, file)).not.toContain('RECOVER_WALLET_SESSION')
      expect(source, relative(extensionRoot, file)).not.toContain('session.recover-password')
      expect(source, relative(extensionRoot, file)).not.toMatch(/recoverPassword\s*\(/)
    }
  })

  test('does not disclose dApp origins to a third-party favicon service', () => {
    for (const file of collectSourceFiles(SOURCE_EXTENSIONS, approvalPageDir)) {
      const approvalPage = readFileSync(file, 'utf8')
      expect(approvalPage, relative(extensionRoot, file)).not.toContain('google.com/s2/favicons')
      expect(approvalPage, relative(extensionRoot, file)).not.toMatch(
        /<img[^>]+src=\{`[^`]*\$\{origin\}/s
      )
    }
  })
})
