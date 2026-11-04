'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createProjectService } = require('../src/project-service')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vueclick-vue3-'))
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.symlinkSync(path.dirname(require.resolve('vue3/package.json')), path.join(root, 'node_modules/vue'), 'dir')
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, types: [], target: 'es2020', module: 'esnext', moduleResolution: 'node' },
    include: ['*.vue', '*.ts']
  }))
  const child = `<script setup lang="ts">
import type { Props } from './types'
const props = withDefaults(defineProps<Props>(), { mode: 'view' })
const emit = defineEmits<{ /** Saved value. */ saved: [value: number]; 'update:title': [value: string] }>()
const model = defineModel<number>({ required: true })
const count = defineModel<number>('count', { default: 0 })
</script>
<template><span>{{ props.mode }} {{ model }} {{ count }}</span></template>`
  const text = `<template>
<Child :mode="mode" v-model="total" @saved="save" @update:title="setTitle" />
{{ total.toFixed(2) }}
</template>
<script setup lang="ts">
import { ref } from 'vue'
import Child from './Child.vue'
const total = ref(1)
const mode = 'edit'
function save(value: number) { return value }
function setTitle(value: string) { return value }
</script>`
  fs.writeFileSync(path.join(root, 'types.ts'), `export interface Props { /** Display mode. */ mode?: 'edit' | 'view' }`)
  fs.writeFileSync(path.join(root, 'Child.vue'), child)
  const file = path.join(root, 'Parent.vue')
  fs.writeFileSync(file, text)
  const service = createProjectService(root, file)
  t.after(() => { service.dispose(); fs.rmSync(root, { recursive: true, force: true }) })
  service.sync([{ fileName: file, version: 1, text }])
  return { root, file, service, text, child }
}

test('Vue 3 projects retain ref template types, navigation and compiler macro diagnostics', async t => {
  const { root, file, service, text } = fixture(t)
  const info = await service.run('quickInfo', file, text.indexOf('total.toFixed') + 1)
  assert.match(info?.text || '', /number/)
  const definitions = await service.run('definitions', file, text.indexOf('total.toFixed') + 1)
  assert.ok(definitions.some(hit => hit.fileName === file &&
    text.slice(hit.textSpan.start, hit.textSpan.start + hit.textSpan.length) === 'total'))
  assert.deepEqual(await service.run('diagnostics', file, 0), { entries: [], config: [] })
  assert.deepEqual(await service.run('diagnostics', path.join(root, 'Child.vue'), 0), { entries: [], config: [] })
})

test('Vue 3 component hints and events refresh from unsaved child macro declarations', async t => {
  const { root, file, service, text, child } = fixture(t)
  const valueOffset = text.indexOf(':mode="') + ':mode="'.length
  assert.deepEqual((await service.run('templateCompletions', file, valueOffset)).map(item => item.name), ["'edit'", "'view'"])
  const hover = await service.run('componentHover', file, text.indexOf(':mode') + 2)
  assert.match(hover.text, /= 'view'/)
  assert.match(hover.documentation, /Display mode/)
  const eventHover = await service.run('componentHover', file, text.indexOf('update:title') + 2)
  assert.equal(eventHover.text, 'update:title(value: string)')
  const eventPosition = text.indexOf('@saved') + 1
  assert.ok((await service.run('templateCompletions', file, eventPosition)).some(item =>
    item.name === 'saved' && /Saved value/.test(item.documentation)))
  service.sync([{ fileName: file, version: 1 }, {
    fileName: path.join(root, 'Child.vue'), version: 1,
    text: child.replace("mode: 'view'", "mode: 'edit'").replace('saved: [value: number]', 'confirmed: [value: number]')
  }])
  assert.match((await service.run('componentHover', file, text.indexOf(':mode') + 2)).text, /= 'edit'/)
  const updated = await service.run('templateCompletions', file, eventPosition)
  assert.ok(updated.some(item => item.name === 'confirmed'))
  assert.ok(!updated.some(item => item.name === 'saved'))
})
