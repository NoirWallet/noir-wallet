import ts from 'typescript'

const strippedMethods = ['debug', 'info', 'warn', 'log']
const consoleGlobals = ['globalThis', 'window', 'self']

export const productionConsoleDrop = /** @type {['debugger']} */ (['debugger'])

function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text
  }
}

function isStrippedConsoleMember(node) {
  if (!strippedMethods.includes(memberName(node))) return false
  const receiver = node.expression
  if (ts.isIdentifier(receiver)) return receiver.text === 'console'
  return (
    memberName(receiver) === 'console' &&
    ts.isIdentifier(receiver.expression) &&
    consoleGlobals.includes(receiver.expression.text)
  )
}

export function hasStrippedConsoleCode(code, fileName) {
  function visit(node) {
    return ts.isDebuggerStatement(node) || isStrippedConsoleMember(node) || node.forEachChild(visit)
  }
  return Boolean(visit(ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest)))
}

function stripConsoleMethods(code, fileName) {
  if (!code.includes('console')) return code
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest)
  const references = []
  function visit(node) {
    if (isStrippedConsoleMember(node)) references.push(node)
    node.forEachChild(visit)
  }
  visit(source)
  for (const reference of references.reverse()) {
    code = `${code.slice(0, reference.getStart(source))}(()=>{})${code.slice(reference.end)}`
  }
  return code
}

export function stripProductionConsole() {
  return {
    name: 'strip-production-console',
    enforce: /** @type {const} */ ('post'),
    renderChunk(code, chunk) {
      const stripped = stripConsoleMethods(code, chunk.fileName)
      return stripped === code ? null : { code: stripped, map: null }
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'asset' && output.fileName.endsWith('.js')) {
          const code =
            typeof output.source === 'string'
              ? output.source
              : new TextDecoder().decode(output.source)
          const stripped = stripConsoleMethods(code, output.fileName)
          if (stripped !== code) output.source = stripped
        }
      }
    }
  }
}
