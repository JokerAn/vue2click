'use strict'

const ts = require('typescript')
const { componentInfo, camel, kebab, propDetail } = require('./component-info')
const { isComponentTag } = require('./components')

function eligible(tag) {
  return tag.complete && !tag.dynamic && isComponentTag(tag.tag) && !tag.attributes.some(attr =>
    attr.directive === 'model' && attr.dynamicArgument || attr.directive === 'bind' && !attr.name)
}

function missingProps(tag, info) {
  if (!info || !eligible(tag)) {
    return []
  }
  const used = new Set()
  for (const attr of tag.attributes) {
    if (attr.directive === 'model') {
      const name = attr.name || info.modelProp
      if (!name) {
        return []
      }
      used.add(kebab(name))
    } else if (!attr.directive || attr.directive === 'bind') {
      used.add(kebab(attr.name))
    }
  }
  return info.props.filter(prop => {
    const name = kebab(prop.name)
    if (!prop.required || used.has(name) || !/^[a-z_$][\w$]*(?:-[a-z][\w$]*)*$/.test(name) ||
      ['key', 'ref', 'slot', 'is'].includes(name)) {
      return false
    }
    used.add(name)
    return true
  })
}

function insertion(index, tag, props, indent) {
  const text = index.text
  const nameEnd = tag.start + 1 + tag.tag.length
  const last = tag.attributes.at(-1)
  const offset = last?.end ?? nameEnd
  const opening = text.slice(nameEnd, tag.end)
  const quote = /=\s*(["'])/.exec(opening)?.[1] || '"'
  let separator = ' '
  if (opening.includes('\n')) {
    // insertSnippet already applies the current line's indentation after a newline.
    separator = '\n' + (text.slice(nameEnd, offset).includes('\n') ? '' : indent)
  }
  const bindings = props.map(prop => {
    const name = camel(prop.name)
    const keyword = ts.stringToToken(name)
    const value = (keyword !== undefined && keyword <= ts.SyntaxKind.LastFutureReservedWord) || name === 'await' ? 'undefined' : name
    return { prefix: `${separator}:${kebab(prop.name)}=${quote}`, value, suffix: quote }
  })
  return { offset, bindings }
}

function registerRequiredProps(vscode, context, selector, documentIndex, requestContext) {
  const emitter = new vscode.EventEmitter()
  const dependencies = new WeakMap()
  const command = 'vueClick.fillRequiredProps'
  const enabled = document => vscode.workspace.getConfiguration('vueClick', document.uri).get('inlayHints.missingProps', true)

  async function provideInlayHints(document, range, token) {
    if (!enabled(document) || token.isCancellationRequested) {
      return []
    }
    const index = documentIndex(document)
    const start = document.offsetAt(range.start)
    const end = document.offsetAt(range.end)
    const request = { ...requestContext(document, token, index, true), propsOnly: true }
    const contracts = new Map()
    const hints = []
    for (const tag of index.tags) {
      const offset = tag.start + 1 + tag.tag.length
      if (offset < start || offset > end || !eligible(tag)) {
        continue
      }
      if (!contracts.has(tag.tag)) {
        contracts.set(tag.tag, await componentInfo(index, tag.tag, request))
        if (request.isCancelled()) {
          return []
        }
      }
      const missing = missingProps(tag, contracts.get(tag.tag))
      if (!missing.length) {
        continue
      }
      const label = missing.slice(0, 3).map(prop => `${kebab(prop.name)}!`).join(' ')
      const hint = new vscode.InlayHint(document.positionAt(offset), label + (missing.length > 3 ? ` +${missing.length - 3}` : ''))
      hint.paddingLeft = true
      hint.tooltip = ['缺少必填属性', ...missing.map(propDetail), '使用快速修复「补齐必填属性」插入绑定。'].join('\n')
      hints.push(hint)
    }
    if (request.isCancelled() || !enabled(document)) {
      return []
    }
    // VS Code can request several disjoint ranges for a single document version.
    let seen = dependencies.get(document)
    if (seen?.version !== document.version) {
      seen = { version: document.version, files: new Set() }
      dependencies.set(document, seen)
    }
    for (const file of request.loadedIndexes.keys()) {
      seen.files.add(file)
    }
    return hints
  }

  async function at(document, offset, token) {
    const index = documentIndex(document)
    const tag = index.tags.find(value => value.start <= offset && offset < value.end)
    if (!tag || !eligible(tag)) {
      return null
    }
    const request = { ...requestContext(document, token, index, true), propsOnly: true }
    const info = await componentInfo(index, tag.tag, request)
    const props = missingProps(tag, info)
    return props.length && !request.isCancelled() ? { tag, props, index } : null
  }

  context.subscriptions.push(emitter, vscode.languages.registerInlayHintsProvider(selector, {
    onDidChangeInlayHints: emitter.event, provideInlayHints
  }), vscode.commands.registerCommand(command, async (uri, version, start) => {
    const editor = vscode.window.activeTextEditor
    const document = editor?.document
    if (!document || document.uri.toString() !== uri || document.version !== version) {
      return
    }
    // Re-read the child when accepting the action, including unsaved contract changes.
    const result = await at(document, start)
    if (!result || editor !== vscode.window.activeTextEditor || document.version !== version) {
      return
    }
    const indent = editor.options.insertSpaces ? ' '.repeat(Number(editor.options.tabSize) || 2) : '\t'
    const { offset, bindings } = insertion(result.index, result.tag, result.props, indent)
    const snippet = new vscode.SnippetString()
    for (const binding of bindings) {
      snippet.appendText(binding.prefix).appendPlaceholder(binding.value).appendText(binding.suffix)
    }
    return editor.insertSnippet(snippet, document.positionAt(offset))
  }))

  return {
    refresh(file) {
      if (!file || vscode.window.visibleTextEditors.some(({ document }) =>
        document.fileName !== file && dependencies.get(document)?.files.has(file))) {
        emitter.fire()
      }
    },
    async action(document, position, token) {
      const version = document.version
      const result = await at(document, document.offsetAt(position), token)
      if (!result || token.isCancellationRequested || document.version !== version) {
        return null
      }
      const title = `VueClick: 补齐必填属性 (${result.props.length})`
      const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix)
      action.command = { command, title, arguments: [document.uri.toString(), version, result.tag.start] }
      return action
    }
  }
}

module.exports = { registerRequiredProps, missingProps, insertion }
