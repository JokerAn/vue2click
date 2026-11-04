'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildIndex } = require('../src/resolver')
const { componentInfo } = require('../src/component-info')
const { componentProps, findComponentDefinition } = require('../src/components')
const { metadataCompletions, metadataHover } = require('../src/template-editing')
const { completionContext } = require('../src/completion')

function fixture(child, template = '<Child />', extra = {}) {
  const text = `<template>${template}</template>
<script>import Child from './Child.vue'; export default { components: { Child } }</script>`
  const files = { '/app/Parent.vue': text, '/app/Child.vue': child, ...extra }
  const index = buildIndex(text, 'vue', '/app/Parent.vue')
  const context = {
    async resolveModule(specifier, from) {
      const base = path.resolve(path.dirname(from), specifier)
      return [base, base + '.ts', base + '.vue'].find(file => Object.hasOwn(files, file)) || null
    },
    async loadIndex(file) {
      return Object.hasOwn(files, file) ? buildIndex(files[file], file.endsWith('.vue') ? 'vue' : 'typescript', file) : null
    }
  }
  return { text, index, context, info: () => componentInfo(index, 'Child', context) }
}

test('script setup runtime emits expose names, payload signatures and documentation', async () => {
  const array = await fixture(`<script setup>const emit = defineEmits(['saved', 'update:modelValue'])</script>`).info()
  assert.deepEqual(array.events.map(event => event.name), ['saved', 'update:modelValue'])
  const object = await fixture(`<script setup lang="ts">
    const emit = defineEmits({
      /** Saved invoice. */ saved(value: string) { return true },
      closed: (reason: number) => true
    })
  </script>`).info()
  assert.equal(object.events[0].signature, 'saved(value: string)')
  assert.match(object.events[0].documentation, /Saved invoice/)
  assert.equal(object.events[1].signature, 'closed(reason: number)')
})

test('typed emits read literal overloads and function aliases without guessing dynamic events', async () => {
  for (const declaration of [
    `{ /** Save or close. */ (event: 'saved' | 'closed', value: string): void; (event: string): void }`,
    `((event: 'saved' | 'closed', value: string) => void)`
  ]) {
    const info = await fixture(`<script setup lang="ts">
      type Events = ${declaration}
      const emit = defineEmits<Events>()
    </script>`).info()
    assert.deepEqual(info.events.map(event => event.name), ['saved', 'closed'])
    assert.equal(info.events[0].signature, 'saved(value: string)')
  }
})

test('named tuple emits follow imported contracts and keep declaration documentation', async () => {
  const info = await fixture(`<script setup lang="ts">
    import type { Events } from './events'
    defineEmits<Events>()
  </script>`, '<Child />', {
    '/app/events.ts': `interface Base { /** Close dialog. */ closed: [] }
      export interface Events extends Base {
        /** Saved invoice. */ saved: [id: number, note?: string]
        'update:modelValue': [value: string]
      }`
  }).info()
  assert.deepEqual(info.events.map(event => event.name).sort(), ['closed', 'saved', 'update:modelValue'])
  assert.equal(info.events.find(event => event.name === 'saved').signature, 'saved(id: number, note?: string)')
  assert.match(info.events.find(event => event.name === 'closed').documentation, /Close dialog/)
})

test('withDefaults displays literal and factory defaults while preserving parent required flags', async () => {
  const info = await fixture(`<script setup lang="ts">
    import type { Props } from './props'
    const props = withDefaults(defineProps<Props>(), {
      mode: 'view', enabled: false, count: 0, label: '', items: () => []
    })
  </script>`, '<Child />', {
    '/app/props.ts': `export interface Props {
      /** Display mode. */ mode?: 'edit' | 'view'; enabled?: boolean;
      count: number; label?: string; items?: string[]
    }`
  }).info()
  const props = Object.fromEntries(info.props.map(prop => [prop.name, prop]))
  assert.equal(props.mode.default, "'view'")
  assert.equal(props.mode.required, false)
  assert.equal(props.enabled.default, 'false')
  assert.equal(props.count.default, '0')
  assert.equal(props.count.required, true)
  assert.equal(props.label.default, "''")
  assert.equal(props.items.default, '() => []')
  assert.match(props.mode.documentation, /Display mode/)
  assert.deepEqual(props.mode.values.map(value => value.value), ['edit', 'view'])
})

test('unresolved default spreads do not claim a known final default', async () => {
  const info = await fixture(`<script setup lang="ts">
    withDefaults(defineProps<{ mode?: 'edit' | 'view' }>(), { mode: 'view', ...defaults })
  </script>`).info()
  assert.equal(info.props[0].default, undefined)
  assert.deepEqual(info.props[0].values.map(value => value.value), ['edit', 'view'])
})

test('inherited setup defaults keep offsets in the file that declares them', async () => {
  const info = await fixture(`<script>import Base from './Base.vue'; export default { extends: Base }</script>`,
    '<Child />', {
      '/app/Base.vue': `<script setup lang="ts">
        withDefaults(defineProps<{ mode?: string; items?: string[] }>(), {
          mode: 'inherited', items() { return [] }
        })
      </script>`
    }).info()
  assert.equal(info.props.find(prop => prop.name === 'mode').default, "'inherited'")
  assert.equal(info.props.find(prop => prop.name === 'items').default, 'items() { return [] }')
})

test('model type hints preserve string literal spelling and TypeScript generic names', async () => {
  const info = await fixture(`<script setup lang="ts">
    defineModel<'String' | 'Boolean'>()
    defineModel<Array<string>>('items')
  </script>`).info()
  assert.equal(info.props[0].type, "'String' | 'Boolean'")
  assert.equal(info.props[1].type, 'Array<string>')
})

test('cancellation during an imported model type does not return a partial model contract', async () => {
  const f = fixture(`<script setup lang="ts">
    import type { Status } from './status'
    defineModel<Status>()
  </script>`, '<Child />', { '/app/status.ts': `export type Status = 'draft' | 'ready'` })
  let cancelled = false
  const info = await componentInfo(f.index, 'Child', {
    ...f.context,
    isCancelled: () => cancelled,
    async loadIndex(file) {
      const index = await f.context.loadIndex(file)
      if (file === '/app/status.ts') {
        cancelled = true
      }
      return index
    }
  })
  assert.deepEqual(info.props, [])
  assert.deepEqual(info.events, [])
})

test('defineModel exposes default and named props with their update events', async () => {
  const info = await fixture(`<script setup lang="ts">
    /** Current status. */
    const model = defineModel<'draft' | 'ready'>({ default: 'draft' })
    const amount = defineModel<number>('count', { required: true, default: 0 })
    const active = defineModel('enabled', { type: Boolean, default: false })
  </script>`).info()
  const props = Object.fromEntries(info.props.map(prop => [prop.name, prop]))
  assert.deepEqual(Object.keys(props), ['modelValue', 'count', 'enabled'])
  assert.equal(props.modelValue.type, "'draft' | 'ready'")
  assert.equal(props.modelValue.default, "'draft'")
  assert.match(props.modelValue.documentation, /Current status/)
  assert.deepEqual(props.modelValue.values.map(value => value.value), ['draft', 'ready'])
  assert.equal(props.count.type, 'number')
  assert.equal(props.count.required, true)
  assert.equal(props.count.default, '0')
  assert.equal(props.enabled.type, 'boolean')
  assert.equal(props.enabled.default, 'false')
  assert.deepEqual(info.events.map(event => event.name), ['update:modelValue', 'update:count', 'update:enabled'])
})

test('model prop completion and v-model definitions target the actual macro declarations', async () => {
  const child = `<script setup lang="ts">
    const model = defineModel<string>()
    const amount = defineModel<number>('count')
    defineProps<{ label?: string }>()
  </script>`
  const f = fixture(child, '<Child v-model="value" v-model:count="amount" />')
  assert.deepEqual((await componentProps(f.index, 'Child', f.context)).sort(), ['count', 'label', 'modelValue'])
  for (const [marker, expected] of [['v-model=', 'defineModel'], ['v-model:count', "'count'"]]) {
    const offset = f.text.indexOf(marker) + (marker.includes(':') ? 'v-model:'.length : 1)
    const hit = await findComponentDefinition(f.index, offset, f.context)
    assert.ok(hit, marker)
    assert.equal(hit.fileName, '/app/Child.vue')
    assert.equal(child.slice(hit.start, hit.end), expected)
  }
})

test('only direct compiler macros in the real script setup block contribute contracts', async () => {
  for (const child of [
    `<script>function defineEmits() {}; defineEmits(['fake']); export default {}</script>`,
    `<script setup>
      function nested() { defineEmits(['fake']); defineProps({ fake: String }); defineModel('fake') }
      const helper = { defineEmits() {} }; helper.defineEmits(['fake'])
      const model = defineModel(modelName)
    </script>`,
    `<script>function defineProps() {}; defineProps({ fake: String }); defineEmits(['fake'])</script>
      <script setup>const real = 1</script>`,
    `<!-- <script setup>defineEmits(['fake'])</script> --><script>export default {}</script>`
  ]) {
    const info = await fixture(child).info()
    assert.deepEqual(info.props, [], child)
    assert.deepEqual(info.events, [], child)
  }
})

test('event completion replaces colon event names completely, including the text after the cursor', () => {
  const info = { props: [], events: [{ name: 'update:modelValue', signature: 'update:modelValue(value: string)' }] }
  for (const template of ['<Child @update:mod|elValue="set" />', '<Child v-on:update:|modelValue.once="set" />']) {
    const offset = template.indexOf('|')
    const text = '<template>' + template.replace('|', '') + '</template>'
    const position = offset + '<template>'.length
    const items = metadataCompletions(buildIndex(text, 'vue'), position, info)
    const item = items.find(item => item.name === 'update:modelValue')
    assert.ok(item, template)
    assert.equal(text.slice(item.replacementSpan.start, item.replacementSpan.start + item.replacementSpan.length), 'update:modelValue')
    assert.ok(item.replacementSpan.start <= position)
  }
})

test('used events are parsed as attributes and normalized without borrowing handler strings or props', () => {
  const info = { props: [{ name: 'saved', type: 'string' }],
    events: [{ name: 'saved' }, { name: 'update:modelValue' }, { name: 'closed' }] }
  const text = `<template><Child title="text @closed" :saved="value" @saved="run" @update:model-value.once="set" @ /></template>`
  const index = buildIndex(text, 'vue')
  const items = metadataCompletions(index, text.indexOf(' @ />') + 2, info)
  assert.deepEqual(items.map(item => item.name), ['closed'])
  const propText = '<template><Child @saved="run" sa /></template>'
  assert.deepEqual(metadataCompletions(buildIndex(propText, 'vue'), propText.indexOf(' sa ') + 3, info)
    .map(item => item.name), ['saved'])
})

test('event hover matches the kebab spelling of a camel event declaration', () => {
  const text = '<template><Child @update:model-value="set" /></template>'
  const info = { props: [], events: [{ name: 'update:modelValue', signature: 'update:modelValue(value: string)' }] }
  const hover = metadataHover(buildIndex(text, 'vue'), text.indexOf('model-value') + 1, info)
  assert.equal(hover?.text, 'update:modelValue(value: string)')
})

test('Vue 3 snippets are available at the root and Options snippets stay out of script setup', () => {
  for (const [prefix, expected] of [['vue3', '<script setup>'], ['vue3ts', '<script setup lang="ts">']]) {
    const index = buildIndex(prefix, 'vue')
    const item = completionContext(index, prefix, prefix.length).items.find(item => item.name === prefix)
    assert.ok(item, prefix)
    assert.ok(item.insertText.includes(expected))
  }
  for (const [opening, shouldOffer] of [['<script setup>', false], ['<script lang="ts" setup>', false], ['<script>', true]]) {
    const text = `${opening}\nvdata\n</script>`
    const items = completionContext(buildIndex(text, 'vue'), text, text.indexOf('vdata') + 5).items
    assert.equal(items.some(item => item.name === 'vdata'), shouldOffer, opening)
  }
  const mixed = '<script>\nvdata\n</script><script setup>const x = 1</script>'
  assert.ok(completionContext(buildIndex(mixed, 'vue'), mixed, mixed.indexOf('vdata') + 5).items
    .some(item => item.name === 'vdata'))
})
