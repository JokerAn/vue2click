'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')

async function runReadOnly(directory) {
  const root = path.join(directory, 'read-only')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"vueclick-read-only-fixture","private":true}')
  fs.writeFileSync(path.join(root, 'helper.js'), `/** Save an invoice. */
export function save(value) { return value }`)
  const js = `import { save } from './helper';\n\nsave(1)`
  const vue = `<template><div /></template><script>
/**
 * @param {string} orderId Invoice identifier.
 */
const save = (orderId) => { return orderId }
export default { methods: { run() { return save('42') } } }
</script>`
  for (const [name, text, marker, expected] of [
    ['Page.js', js, 'save(1)', /Save an invoice/],
    ['Page.vue', vue, 'return orderId', /orderId: string/]
  ]) {
    const file = path.join(root, name)
    fs.writeFileSync(file, text)
    const document = await vscode.workspace.openTextDocument(file)
    await vscode.window.showTextDocument(document)
    const offset = text.indexOf(marker) + (name.endsWith('.vue') ? 'return '.length + 1 : 1)
    const hover = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, document.positionAt(offset))
    assert.match(hover.flatMap(value => value.contents).map(value => value.value || value).join('\n'), expected)
    const own = hover.find(value => value.contents.some(content => expected.test(content.value || String(content))))
    assert.ok(own?.range?.contains(document.positionAt(offset)), 'hover range must contain the queried reference')
    const info = await vscode.commands.executeCommand('vueClick.showProjectInfo')
    assert.equal(info.state, 'not-started', 'static JSDoc hover must not start the project worker')
  }
  fs.writeFileSync(path.join(root, 'jsconfig.json'), JSON.stringify({
    compilerOptions: { jsx: 'preserve', paths: { '@style/*': ['./*'] } }
  }))
  const picture = path.join(root, 'right-jump.png')
  fs.writeFileSync(picture, '')
  for (const language of ['css', 'scss', 'less']) {
    const theme = path.join(root, 'theme.' + language)
    fs.writeFileSync(theme, '.theme {}')
    const text = `@import "@style/theme.${language}";\n.card { background: url("./right-jump.png"); }\n@import "@style/the`
    const file = path.join(root, 'Page.' + language)
    fs.writeFileSync(file, text)
    const document = await vscode.workspace.openTextDocument(file)
    await vscode.window.showTextDocument(document)
    assert.equal(document.languageId, language)
    for (const [marker, target] of [['@style/theme', theme], ['./right-jump', picture]]) {
      const position = document.positionAt(text.indexOf(marker) + 3)
      const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, position)
      assert.ok(definitions.some(value => (value.uri || value.targetUri)?.fsPath === target),
        language + ' must resolve ' + marker)
    }
    const links = await vscode.commands.executeCommand('vscode.executeLinkProvider', document.uri, 100)
    assert.ok(links.some(value => value.target?.fsPath === theme), language + ' must resolve alias links')
    const completions = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',
      document.uri, document.positionAt(text.length))
    assert.ok(completions.items.some(value => value.label === 'theme.' + language && value.detail === 'VueClick style resource'),
      language + ' must complete an unfinished alias path')
    const info = await vscode.commands.executeCommand('vueClick.showProjectInfo')
    assert.equal(info.state, 'not-started', 'style resources must not start the project worker')
  }
  const componentFile = path.join(root, 'AnDialog2.tsx')
  fs.writeFileSync(componentFile, 'const AnDialog2 = (props: { open: boolean }) => null;\nexport default AnDialog2;')
  const pageFile = path.join(root, 'Claim.tsx')
  const pageText = 'import AnDialog2 from "./AnDialog2";\nconst dialog = <AnDialog2 open={true} />;'
  fs.writeFileSync(pageFile, pageText)
  const page = await vscode.workspace.openTextDocument(pageFile)
  await vscode.window.showTextDocument(page)
  await vscode.extensions.getExtension('vscode.typescript-language-features').activate()
  const position = page.positionAt(pageText.indexOf('<AnDialog2') + 2)
  const definitions = () => vscode.commands.executeCommand('vscode.executeDefinitionProvider', page.uri, position)
  const settings = vscode.workspace.getConfiguration('vueClick', page.uri)
  const previousDefinition = settings.inspect('definition.enabled')?.workspaceValue
  try {
    await settings.update('definition.enabled', false, vscode.ConfigurationTarget.Workspace)
    const deadline = Date.now() + 10000
    let native = []
    while (!native.some(hit => (hit.uri || hit.targetUri).fsPath === componentFile) && Date.now() < deadline) {
      native = await definitions()
      if (!native.some(hit => (hit.uri || hit.targetUri).fsPath === componentFile)) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    assert.equal(native.length, 1, 'the native TypeScript provider must be ready with one component definition')
    assert.equal((native[0].uri || native[0].targetUri).fsPath, componentFile)
    await settings.update('definition.enabled', true, vscode.ConfigurationTarget.Workspace)
    const combined = await definitions()
    assert.equal(combined.length, 1, 'enabling VueClick must not add a second TSX component definition')
    assert.equal((combined[0].uri || combined[0].targetUri).fsPath, componentFile)

    const childFile = path.join(root, 'AddressTab.vue')
    fs.writeFileSync(childFile, '<script>export default { name: "AddressTab" }</script>')
    const scriptFile = path.join(root, 'Components.ts')
    const scriptText = 'import AddressTab from "./AddressTab.vue";\nAddressTab;'
    fs.writeFileSync(scriptFile, scriptText)
    const script = await vscode.workspace.openTextDocument(scriptFile)
    const crossVue = await vscode.commands.executeCommand('vscode.executeDefinitionProvider',
      script.uri, script.positionAt(scriptText.lastIndexOf('AddressTab') + 1))
    assert.ok(crossVue.some(hit => (hit.uri || hit.targetUri).fsPath === childFile),
      'standalone TypeScript must retain its Vue component definition')
    assert.equal((await vscode.commands.executeCommand('vueClick.showProjectInfo')).state, 'not-started',
      'native-owned definitions and static cross-Vue imports must not start the project worker')
  } finally {
    await settings.update('definition.enabled', previousDefinition, vscode.ConfigurationTarget.Workspace)
  }
  const foldingText = `<script>
if (ready) {
  first()
} else if (pending) {
  second()
} else {
  third()
}
request().then(() => {
  done()
}).catch(() => {
  recover()
}).finally(() => {
  finish()
})
</script>`
  const foldingFile = path.join(root, 'Folding.vue')
  fs.writeFileSync(foldingFile, foldingText)
  const foldingDocument = await vscode.workspace.openTextDocument(foldingFile)
  await vscode.window.showTextDocument(foldingDocument)
  const foldingRanges = await vscode.commands.executeCommand('vscode.executeFoldingRangeProvider', foldingDocument.uri)
  for (const [opening, lastHidden] of [
    ['if (ready) {', '  first()'], ['} else if (pending) {', '  second()'], ['} else {', '  third()'],
    ['request().then(() => {', '  done()'], ['}).catch(() => {', '  recover()'], ['}).finally(() => {', '  finish()']
  ]) {
    const start = foldingDocument.positionAt(foldingText.indexOf(opening)).line
    const end = foldingDocument.positionAt(foldingText.indexOf(lastHidden)).line
    const matches = foldingRanges.filter(range => range.start === start)
    assert.ok(matches.length && matches.every(range => range.end === end),
      opening + ' must fold its body while leaving the next branch or chained call visible')
  }
  assert.equal((await vscode.commands.executeCommand('vueClick.showProjectInfo')).state, 'not-started',
    'script folding must not start the project worker')
  console.log('Read-only hover and standalone style API checks passed on VS Code ' + vscode.version +
    '; TSX definitions stay unique with the native provider and cross-Vue imports remain available.' +
    ' Branch and Promise folding retain continuation lines.' +
    ' Keyboard, suggestion UI and focus-dependent operation tests were not run in this mode.')
}

module.exports = { runReadOnly }
