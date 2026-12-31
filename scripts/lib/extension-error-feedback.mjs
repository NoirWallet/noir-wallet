const translation = node =>
  node?.type === 'CallExpression' && ['t', 'translate', 'english'].includes(node.callee.name)

function caught(identifier, source) {
  if (identifier.type !== 'Identifier') return false
  for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)
    if (!variable) continue
    return variable.defs.some(
      ({ type, node }) =>
        type === 'CatchClause' ||
        (type === 'Parameter' && node.parent?.callee?.property?.name === 'catch')
    )
  }
  return false
}

export const errorFeedback = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      raw: 'Map caught errors to safe, localized feedback before displaying them.',
      literal: 'Use a translated message for user-facing errors.',
      compare: 'Branch on a stable reason, not translated text.'
    }
  },
  create(context) {
    function inspect(node) {
      if (!node) return
      switch (node.type) {
        case 'ConditionalExpression':
          inspect(node.consequent)
          inspect(node.alternate)
          break
        case 'LogicalExpression':
          if (node.operator !== '&&') inspect(node.left)
          inspect(node.right)
          break
        case 'TSAsExpression':
        case 'ChainExpression':
        case 'JSXExpressionContainer':
          inspect(node.expression)
          break
        case 'MemberExpression':
          if (
            (node.property.name ?? node.property.value) === 'message' &&
            caught(node.object, context.sourceCode)
          )
            context.report({ node, messageId: 'raw' })
          break
        case 'TemplateLiteral':
          node.expressions.forEach(inspect)
          if (node.quasis.some(part => /[A-Za-z]{2,}/.test(part.value.raw)))
            context.report({ node, messageId: 'literal' })
          break
        case 'Literal':
          if (typeof node.value === 'string' && /[a-zA-Z][ ,:!?]|[a-zA-Z]\.$/.test(node.value))
            context.report({ node, messageId: 'literal' })
          break
      }
    }

    return {
      CallExpression(node) {
        const callee = node.callee
        if (callee.object?.name === 'toast' && callee.property.name === 'error')
          node.arguments.forEach(inspect)
        else if (/^set\w*Error(?:Message)?$/.test(callee.name)) inspect(node.arguments[0])
      },
      JSXAttribute(node) {
        if (
          node.name.name === 'message' &&
          ['InlineError', 'TransactionNotice'].includes(node.parent.name.name)
        )
          inspect(node.value)
      },
      BinaryExpression(node) {
        if (
          ['===', '!==', '==', '!='].includes(node.operator) &&
          (translation(node.left) || translation(node.right))
        )
          context.report({ node, messageId: 'compare' })
      },
      SwitchCase(node) {
        if (translation(node.test)) context.report({ node, messageId: 'compare' })
      }
    }
  }
}
