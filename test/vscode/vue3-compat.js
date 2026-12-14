'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')

async function runVue3Compat(directory) {
  const root = path.join(directory, 'vue3-compat')
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  fs.symlinkSync(path.dirname(require.resolve('vue3/package.json')), path.join(root, 'node_modules/vue'), 'dir')
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, types: [], target: 'es2020', module: 'esnext', moduleResolution: 'node' },
    include: ['*.vue']
  }))
  const childText = `<script setup lang="ts">
interface Props { /** Display mode. */ mode?: 'edit' | 'view' }
withDefaults(defineProps<Props>(), { mode: 'view' })
defineEmits<{ /** Saved value. */ saved: [value: number] }>()
const model = defineModel<number>({ required: true })
const count = defineModel<number>('count', { default: 0 })
</script>`
  const childFile = path.join(root, 'Child.vue')
  fs.writeFileSync(childFile, childText)
  const text = `<template>
<Child :mode="'view'" @saved="save" />
<Child @update:modelValue="save" />
<Child v-model="value" v-model:count="value" />
{{ value.toFixed(2) }}
</template>
<script setup lang="ts">
import { ref } from 'vue'
import Child from './Child.vue'
const value = ref(1)
function save(value: number) { return value }
</script>`
  const file = path.join(root, 'Parent.vue')
  fs.writeFileSync(file, text)
  const document = await vscode.workspace.openTextDocument(file)
  await vscode.window.showTextDocument(document)
  const command = (name, marker, ...args) => {
    const offset = document.getText().indexOf(marker)
    assert.ok(offset >= 0, marker)
    return vscode.commands.executeCommand(name, document.uri, document.positionAt(offset + marker.length), ...args)
  }
  const hints = await vscode.commands.executeCommand('vscode.executeInlayHintProvider', document.uri,
    new vscode.Range(document.positionAt(0), document.positionAt(text.length)))
  assert.deepEqual(hints.map(hint => hint.label), ['model-value!', 'model-value!'])
  const table = await command('vscode.executeHoverProvider', '<Chi')
  const summary = table.flatMap(item => item.contents).map(item => item.value || item).join('\n')
  assert.match(summary, /\*\*Props\*\*/)
  assert.match(summary, /update:modelValue/)
  assert.match(summary, /Saved value/)
  const values = await command('vscode.executeCompletionItemProvider', ':mode="')
  assert.ok(values.items.some(item => item.label === "'edit'"))
  const hover = await command('vscode.executeHoverProvider', ':mo')
  assert.match(hover.flatMap(item => item.contents).map(item => item.value || item).join('\n'), /= 'view'/)
  const events = await command('vscode.executeCompletionItemProvider', '@sa')
  assert.ok(events.items.some(item => item.label === 'saved' && /Saved value/.test(item.documentation?.value || '')))
  const modelEvents = await command('vscode.executeCompletionItemProvider', '@update:mod')
  const modelEvent = modelEvents.items.find(item => item.label === 'update:modelValue')
  assert.ok(modelEvent)
  const eventRange = modelEvent.range instanceof vscode.Range ? modelEvent.range : modelEvent.range.replacing
  assert.equal(document.getText(eventRange), 'update:modelValue')
  for (const [marker, expected] of [['v-mode', 'defineModel'], ['v-model:coun', "'count'"]]) {
    const definitions = await command('vscode.executeDefinitionProvider', marker)
    const child = await vscode.workspace.openTextDocument(childFile)
    assert.ok(definitions.some(hit => hit.uri.fsPath === childFile && child.getText(hit.range) === expected), marker)
  }
  const numeric = await command('vscode.executeHoverProvider', '{{ valu')
  assert.match(numeric.flatMap(item => item.contents).map(item => item.value || item).join('\n'), /number/)

  const child = await vscode.workspace.openTextDocument(childFile)
  const edit = new vscode.WorkspaceEdit()
  edit.replace(child.uri, new vscode.Range(child.positionAt(0), child.positionAt(child.getText().length)),
    childText.replace("mode: 'view'", "mode: 'edit'").replace('saved: [value: number]', 'confirmed: [value: number]'))
  assert.equal(await vscode.workspace.applyEdit(edit), true)
  const refreshed = await command('vscode.executeHoverProvider', ':mo')
  assert.match(refreshed.flatMap(item => item.contents).map(item => item.value || item).join('\n'), /= 'edit'/)
  const updatedEvents = await command('vscode.executeCompletionItemProvider', '@sa')
  assert.ok(updatedEvents.items.some(item => item.label === 'confirmed'))
  assert.ok(!updatedEvents.items.some(item => item.label === 'saved'))

  const settings = vscode.workspace.getConfiguration('vueClick', document.uri)
  await settings.update('languageService.enabled', false, vscode.ConfigurationTarget.WorkspaceFolder)
  try {
    const definitions = await command('vscode.executeDefinitionProvider', 'v-model:coun')
    assert.ok(definitions.some(hit => hit.uri.fsPath === childFile && child.getText(hit.range) === "'count'"),
      'model definitions must also work with the project language service disabled')
  } finally {
    await settings.update('languageService.enabled', undefined, vscode.ConfigurationTarget.WorkspaceFolder)
  }
  for (const [prefix, expected] of [['vue3', '<script setup>'], ['vue3ts', '<script setup lang="ts">']]) {
    const untitled = await vscode.workspace.openTextDocument({ language: 'vue', content: prefix })
    const snippets = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', untitled.uri, untitled.positionAt(prefix.length))
    const snippet = snippets.items.find(item => item.label === prefix)
    assert.ok(snippet?.insertText instanceof vscode.SnippetString)
    const editor = await vscode.window.showTextDocument(untitled)
    assert.equal(await editor.insertSnippet(snippet.insertText, snippet.range), true)
    assert.ok(untitled.getText().includes(expected))
    assert.ok(!untitled.getText().includes('${'))
  }
  console.log(`Vue 3 macro, model navigation, unsaved contract and snippet checks passed on VS Code ${vscode.version}`)
}

module.exports = { runVue3Compat }
