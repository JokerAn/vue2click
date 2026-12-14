'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')

async function runRequiredProps(directory) {
  const root = path.join(directory, 'required-props')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'jsconfig.json'), JSON.stringify({ compilerOptions: { allowJs: true } }))
  const childFile = path.join(root, 'OrderCard.vue')
  const source = `<template><div><slot name="row" :item="item"/></div></template>
<script>export default {
  props: {
    /** Order identifier. */ orderId: { type: String, required: true },
    userId: { type: Number, required: true },
    value: { type: Boolean, required: true },
    mode: { type: String, default: 'view' }
  },
  methods: { save(id) { this.$emit('saved', id) } }
}</script>`
  fs.writeFileSync(childFile, source)
  const parent = `<template>
  <div>
    <OrderCard
      v-model='show'
    />
    <order-card v-bind="all"/>
    <OrderCard :order-id="id" :userId="uid" v-model="show"/>
  </div>
</template>
<script>import OrderCard from './OrderCard.vue'; export default { components: { OrderCard } }</script>`
  const file = path.join(root, 'Parent.vue')
  fs.writeFileSync(file, parent)
  const doc = await vscode.workspace.openTextDocument(file)
  const editor = await vscode.window.showTextDocument(doc)
  const cursor = doc.positionAt(parent.indexOf('OrderCard') + 2)
  const range = new vscode.Range(cursor, cursor)
  const execute = vscode.commands.executeCommand
  const hints = () => execute('vscode.executeInlayHintProvider', doc.uri,
    new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)))
  const actions = async () => (await execute('vscode.executeCodeActionProvider', doc.uri, range,
    vscode.CodeActionKind.QuickFix.value, 20)).filter(action => action.title.includes('补齐必填属性'))
  const accept = action => execute(action.command.command, ...action.command.arguments)
  async function checkPlaceholder(name) {
    // The editor sends selection updates separately from command completion.
    const deadline = Date.now() + 2000
    while (doc.getText(editor.selection) !== name && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(doc.getText(editor.selection), name)
  }
  const hover = async () => (await execute('vscode.executeHoverProvider', doc.uri, cursor))
    .flatMap(value => value.contents).map(value => value.value || value).join('\n')
  const initial = await hints()
  assert.deepEqual(initial.map(h => h.label), ['order-id! user-id!'])
  assert.equal(doc.offsetAt(initial[0].position), parent.indexOf('OrderCard') + 'OrderCard'.length)
  assert.equal(doc.getText(), parent)
  assert.equal((await execute('vueClick.showProjectInfo')).state, 'not-started', 'inlay hints must stay static')
  assert.ok(!vscode.workspace.textDocuments.some(d => d.fileName === childFile), 'hints must not open child documents')
  const summary = await hover()
  for (const expected of ['**Props**', 'Order identifier.', '**Events**', 'saved(id)', '**Slots**', 'row | item']) {
    assert.ok(summary.includes(expected), summary)
  }
  const [action] = await actions()
  assert.ok(action?.command)
  await execute('workbench.action.focusActiveEditorGroup')
  await accept(action)
  assert.equal(doc.getText(), parent.replace("v-model='show'", "v-model='show'\n      :order-id='orderId'\n      :user-id='userId'"))
  await checkPlaceholder('orderId')
  await execute('jumpToNextSnippetPlaceholder')
  await checkPlaceholder('userId')
  assert.deepEqual(await actions(), [])
  assert.deepEqual(await hints(), [])
  await execute('leaveSnippet')
  await execute('undo')
  assert.equal(doc.getText(), parent, 'one undo restores the entire opening tag')
  await accept(action)
  assert.equal(doc.getText(), parent, 'the old version must no longer be editable')

  const settings = vscode.workspace.getConfiguration('vueClick', doc.uri)
  const target = vscode.ConfigurationTarget.WorkspaceFolder
  try {
    await settings.update('languageService.enabled', false, target)
    const [pending] = await actions()
    const child = await vscode.workspace.openTextDocument(childFile)
    const edit = new vscode.WorkspaceEdit()
    edit.replace(child.uri, new vscode.Range(child.positionAt(0), child.positionAt(source.length)),
      source.replace('orderId:', 'ticketId:'))
    assert.ok(await vscode.workspace.applyEdit(edit))
    assert.deepEqual((await hints()).map(h => h.label), ['ticket-id! user-id!', 'ticket-id!'])
    assert.match(await hover(), /ticketId/)
    await settings.update('inlayHints.missingProps', false, target)
    assert.deepEqual(await hints(), [])
    assert.equal((await actions()).length, 1, 'quick fixes remain available when hints are hidden')
    await accept(pending)
    assert.match(doc.getText(), /:ticket-id='ticketId'/)
    assert.doesNotMatch(doc.getText(), /:order-id='orderId'/)
    await execute('leaveSnippet')
    assert.equal((await execute('vueClick.showProjectInfo')).state, 'not-started')
  } finally {
    await settings.update('languageService.enabled', undefined, target)
    await settings.update('inlayHints.missingProps', undefined, target)
  }
  console.log('Required props checks passed: hints, hover tables, unsaved contracts, placeholders, one undo and opt-out')
}

module.exports = { runRequiredProps }
