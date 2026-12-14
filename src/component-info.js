'use strict'

const ts = require('typescript')
const { componentRegistration, resolveComponent, property, initializer, localObject, key, setupMacros, defaultModelProp } = require('./components')
const { thisOwner } = require('./resolver')
const { createTypeResolver } = require('./component-types')
const { describeSlots } = require('./slots')
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
const kebab = name => name.replace(/\B([A-Z])/g, '-$1').toLowerCase()

function documentation(node, root) {
  const leading = node ? root.text.slice(node.getFullStart(), node.getStart(root)) : ''
  const docs = node?.jsDoc?.length ? node.jsDoc.map(doc => doc.getText(root)) : leading.match(/\/\*\*[\s\S]*?\*\//g) || []
  return docs.map(doc => doc.replace(/^\/\*\*|\*\/$/g, '')
    .split(/\r?\n/).map(line => line.replace(/^\s*\* ?/, '')).join('\n').trim()).join('\n\n')
}

function literals(type) {
  if (!type) {
    return []
  }
  if (ts.isUnionTypeNode(type)) {
    return type.types.flatMap(literals)
  }
  if (ts.isLiteralTypeNode(type)) {
    const value = type.literal
    if (ts.isStringLiteral(value) || ts.isNumericLiteral(value)) {
      return [{ value: value.text, text: value.getText(), string: ts.isStringLiteral(value) }]
    }
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(value.kind)) {
      return [{ value: value.getText(), text: value.getText(), string: false }]
    }
  }
  return []
}

function validatorValues(node) {
  if (!node || !ts.isArrowFunction(node) && !ts.isFunctionExpression(node) ||
    node.parameters.length !== 1 || !ts.isIdentifier(node.parameters[0].name)) {
    return []
  }
  let value = ts.isBlock(node.body)
    ? node.body.statements.length === 1 && ts.isReturnStatement(node.body.statements[0])
      ? node.body.statements[0].expression : undefined
    : node.body
  while (value && ts.isParenthesizedExpression(value)) {
    value = value.expression
  }
  if (!value || !ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression) ||
    value.expression.name.text !== 'includes' || !ts.isArrayLiteralExpression(value.expression.expression) ||
    value.arguments.length !== 1 || !ts.isIdentifier(value.arguments[0]) ||
    value.arguments[0].text !== node.parameters[0].name.text ||
    !value.expression.expression.elements.every(element => ts.isStringLiteral(element) || ts.isNumericLiteral(element) ||
      element.kind === ts.SyntaxKind.TrueKeyword || element.kind === ts.SyntaxKind.FalseKeyword)) {
    return []
  }
  return value.expression.expression.elements.map(element => {
    if (ts.isStringLiteral(element) || ts.isNumericLiteral(element)) {
      return { value: element.text, text: element.getText(), string: ts.isStringLiteral(element) }
    }
    return { value: element.getText(), text: element.getText(), string: false }
  })
}

function propType(node, root) {
  if (!node) {
    return 'unknown'
  }
  const nodes = ts.isArrayLiteralExpression(node) ? node.elements : [node]
  return nodes.map(value => {
    const text = value.getText(root)
    return ts.isIdentifier(value)
      ? ({ String: 'string', Number: 'number', Boolean: 'boolean', Object: 'object', Array: 'array', Function: 'function' })[text] || text
      : text
  }).join(' | ')
}

async function describeComponent(index, options, context) {
  const props = new Map()
  const events = new Map()
  const visited = new Set()
  const types = createTypeResolver(context)
  let modelProp
  async function addProps(declaration, source, defaults) {
    const defaultSource = source
    if (defaults && (!ts.isObjectLiteralExpression(defaults) ||
      defaults.properties.some(prop => ts.isSpreadAssignment(prop) || key(prop) === null))) {
      defaults = undefined
    }
    declaration = localObject(source, declaration) || declaration
    if (declaration && ts.isArrayLiteralExpression(declaration)) {
      for (const entry of declaration.elements.filter(ts.isStringLiteral)) {
        props.set(camel(entry.text), { name: entry.text, type: 'unknown', required: false, values: [] })
      }
    } else if (declaration) {
      const entries = ts.isObjectLiteralExpression(declaration)
        ? declaration.properties.map(node => ({ node, source })) : await types.members(declaration, source)
      for (const { node: entry, source: entrySource } of entries) {
        if (context.isCancelled?.()) {
          return
        }
        const source = entrySource
        const name = key(entry)
        if (!name) {
          continue
        }
        const runtime = localObject(source, entry.initializer)
        const typeNode = entry.type || initializer(property(runtime, 'type')) || entry.initializer
        const assertion = typeNode && ts.isAsExpression(typeNode) ? typeNode.type : null
        const contract = assertion && ts.isTypeReferenceNode(assertion) && assertion.typeArguments?.[0]
        const type = propType(contract || typeNode, source.root)
        const setupDefault = property(defaults, name)
        const defaultNode = setupDefault || property(runtime, 'default')
        const defaultRoot = setupDefault ? defaultSource.root : source.root
        const literalTypes = !context.propsOnly && (entry.type || contract) ? await types.literalTypes(entry.type || contract, source) : []
        if (context.isCancelled?.()) {
          return
        }
        const values = [...(literalTypes || []).flatMap(value => literals(value.node)),
          ...validatorValues(initializer(property(runtime, 'validator')))]
        const doc = documentation(entry, source.root)
        // JSDoc literal unions are explicit contracts, unlike arbitrary validator code.
        const union = /@type\s*\{([^}]+)\}/.exec(doc)
        if (union) {
          const parsed = ts.createSourceFile('prop.ts', `type T = ${union[1]}`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
          values.push(...literals(parsed.statements[0]?.type))
        }
        props.set(camel(name), {
          name, type: union?.[1] || type,
          required: entry.type ? !entry.questionToken : initializer(property(runtime, 'required'))?.kind === ts.SyntaxKind.TrueKeyword,
          default: defaultNode?.initializer?.getText(defaultRoot) || (defaultNode?.body ? defaultNode.getText(defaultRoot) : undefined),
          documentation: doc, values,
          fileName: source.fileName
        })
      }
    }
  }
  function addRuntimeEmits(declaration, source) {
    const emitted = localObject(source, declaration) || declaration
    if (emitted && ts.isArrayLiteralExpression(emitted)) {
      for (const value of emitted.elements.filter(ts.isStringLiteral)) {
        events.set(value.text, { name: value.text, documentation: '', signature: value.text })
      }
    } else if (emitted && ts.isObjectLiteralExpression(emitted)) {
      for (const value of emitted.properties) {
        if (key(value)) {
          const callable = value.parameters ? value : value.initializer
          events.set(key(value), { name: key(value), documentation: documentation(value, source.root),
            signature: `${key(value)}(${callable?.parameters?.map(parameter => parameter.getText(source.root)).join(', ') || ''})` })
        }
      }
    }
  }
  async function addTypedEmits(declaration, source) {
    for (const { node: entry, source: entrySource } of await types.members(declaration, source)) {
      if (entry.type && ts.isTupleTypeNode(entry.type)) {
        const name = key(entry)
        events.set(name, { name, documentation: documentation(entry, entrySource.root),
          signature: `${name}(${entry.type.elements.map(value => value.getText(entrySource.root)).join(', ')})` })
      }
    }
    for (const { node, source: entrySource } of await types.callSignatures(declaration, source)) {
      const names = node.parameters[0]?.type && await types.literalTypes(node.parameters[0].type, entrySource)
      if (!names?.length || !names.every(value => ts.isLiteralTypeNode(value.node) && ts.isStringLiteral(value.node.literal))) {
        continue
      }
      for (const value of names) {
        const name = value.node.literal.text
        events.set(name, { name, documentation: documentation(node, entrySource.root),
          signature: `${name}(${node.parameters.slice(1).map(parameter => parameter.getText(entrySource.root)).join(', ')})` })
      }
    }
  }
  async function addModel(model, source) {
    const typeNode = model.type || initializer(property(model.options, 'type'))
    const type = propType(typeNode, source.root)
    const literalTypes = !context.propsOnly && model.type ? await types.literalTypes(model.type, source) : []
    if (context.isCancelled?.()) {
      return
    }
    const doc = documentation(model.statement, source.root)
    props.set(camel(model.name), {
      name: model.name, type, required: initializer(property(model.options, 'required'))?.kind === ts.SyntaxKind.TrueKeyword,
      default: initializer(property(model.options, 'default'))?.getText(source.root), documentation: doc,
      values: (literalTypes || []).flatMap(value => literals(value.node)), fileName: source.fileName
    })
    const name = `update:${model.name}`
    events.set(name, { name, signature: `${name}(value: ${type})`, documentation: doc })
  }
  async function collect(source, options) {
    if (context.isCancelled?.() || visited.has(options || source.root)) {
      return
    }
    visited.add(options || source.root)
    const mixins = localObject(source, initializer(property(options, 'mixins'))) || initializer(property(options, 'mixins'))
    const base = initializer(property(options, 'extends'))
    const inherited = [...(base ? [base] : []), ...(mixins && ts.isArrayLiteralExpression(mixins) ? mixins.elements : [])]
    for (const value of inherited) {
      const target = await resolveComponent(source, value, context, new Set(), 0)
      if (target) {
        await collect(target.index, target.options)
      }
    }
    if (property(options, 'model')) {
      modelProp = defaultModelProp(source, options)
    }
    await addProps(initializer(property(options, 'props')), source)
    const macros = setupMacros(source)
    for (const { call, defaults } of macros.props) {
      await addProps(call.arguments[0] || call.typeArguments?.[0], source, defaults)
    }
    if (context.propsOnly) {
      for (const model of macros.models) {
        await addModel(model, source)
      }
      return
    }
    addRuntimeEmits(initializer(property(options, 'emits')), source)
    function visit(node) {
      if (context.isCancelled?.()) {
        return
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword && node.expression.name.text === '$emit' &&
        node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && source.options.includes(thisOwner(source, node))) {
        const name = node.arguments[0].text
        if (!events.has(name)) {
          events.set(name, { name, documentation: documentation(node.parent, source.root),
            signature: `${name}(${node.arguments.slice(1).map(value => value.getText(source.root)).join(', ')})` })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source.root)
    for (const call of macros.emits) {
      addRuntimeEmits(call.arguments[0], source)
      if (call.typeArguments?.[0]) {
        await addTypedEmits(call.typeArguments[0], source)
      }
    }
    for (const model of macros.models) {
      await addModel(model, source)
    }
    // Read only the template expressions containing an emit, preserving lazy parsing elsewhere.
    for (const expression of source.templates) {
      if (!/\$emit\s*\(/.test(source.text.slice(expression.start, expression.end))) {
        continue
      }
      function emit(node) {
        if (ts.isCallExpression(node) && node.expression.text === '$emit' && !expression.locals.has('$emit') &&
          node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && !events.has(node.arguments[0].text)) {
          const name = node.arguments[0].text
          events.set(name, { name, signature: name, documentation: '' })
        }
        ts.forEachChild(node, emit)
      }
      emit(expression.index.root)
    }
  }
  await collect(index, options)
  if (modelProp === undefined) {
    modelProp = !index.scriptSetup && props.has('value') ? 'value' : 'modelValue'
  }
  const result = { fileName: index.fileName, modelProp, props: [...props.values()] }
  if (context.propsOnly) {
    return result
  }
  const declaration = index.root.statements.find(statement => ts.isExportAssignment(statement) && options &&
    localObject(index, statement.expression) === options)
  return {
    ...result, documentation: documentation(declaration, index.root),
    events: [...events.values()], slots: describeSlots(index)
  }
}

async function componentInfo(index, tag, context) {
  const registration = componentRegistration(index, tag)
  if (!registration || context.isCancelled?.()) {
    return null
  }
  const traversal = { ...context, remaining: 128 }
  const resolved = await resolveComponent(index, registration, traversal, new Set(), 0)
  return resolved ? describeComponent(resolved.index, resolved.options, traversal) : null
}

function propDetail(prop) {
  return `${prop.name}: ${prop.type}${prop.required ? ' (required)' : ''}${prop.default !== undefined ? ` = ${prop.default}` : ''}`
}

module.exports = { componentInfo, describeComponent, documentation, propDetail, camel, kebab }
