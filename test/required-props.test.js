'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildIndex } = require('../src/resolver')
const { componentInfo } = require('../src/component-info')
const { metadataHover } = require('../src/template-editing')
const { missingProps, insertion, registerRequiredProps } = require('../src/required-props')

const child = `<template><div><slot/><slot name="row" :item="item"/></div></template>
<script>
/** Order details. */
export default {
  model: { prop: 'checked', event: 'change' },
  props: {
    /** Order identifier. */ orderId: { type: [String, Number], required: true },
    checked: { type: Boolean, required: true },
    mode: { type: String, default: 'view' },
    price: { type: Number, default: 0 },
    disabled: { type: Boolean, default: false }
  },
  methods: { save(id) { this.$emit('saved', id) } }
}
</script>`

function fixture(template, source = child) {
  const text = `<template>${template}</template>
<script>import OrderCard from './OrderCard.vue'; export default { components: { OrderCard } }</script>`
  const index = buildIndex(text, 'vue', '/app/Page.vue')
  const context = {
    resolveModule: async () => '/app/OrderCard.vue',
    loadIndex: async file => buildIndex(source, 'vue', file)
  }
  return { index, text, context, info: () => componentInfo(index, 'OrderCard', context) }
}

test('missing bindings recognize kebab, camel, static, shorthand, sync and custom model names', async () => {
  const { index, info } = fixture(`<order-card order-id="a" v-model.trim="checked"/>
    <OrderCard :orderId.sync="id" checked/>
    <OrderCard v-bind:order-id="id" @checked="save"/>
    <OrderCard :checked title=":order-id"/>
    <OrderCard @order-id="save" #checked/>
    <OrderCard :order-id="a > b ? c : d" v-if="ok"/>`)
  const contract = await info()
  assert.deepEqual(index.tags.map(tag => missingProps(tag, contract).map(prop => prop.name)),
    [[], [], ['checked'], ['orderId'], ['orderId', 'checked'], ['checked']])
})

test('unknown bindings and unfinished tags never produce an unsafe fill', async () => {
  const contract = await fixture('<OrderCard/>').info()
  for (const template of ['<OrderCard v-bind="props"/>', '<OrderCard :[field]="value"/>',
    '<OrderCard v-model:[field]="v"/>', '<OrderCard :is="other"/>', '<OrderCard : />',
    '<OrderCard :label="', '<OrderCard :label=', '<OrderCard', '<div v-pre><OrderCard/></div>', '<!-- <OrderCard/> -->']) {
    const { index } = fixture(template)
    assert.ok(index.tags.every(tag => missingProps(tag, contract).length === 0), template)
  }
  const { index, info } = fixture('<OrderCard v-model="v"/>', child.replace("prop: 'checked'", 'prop: field'))
  assert.deepEqual(missingProps(index.tags[0], await info()), [])
})

test('Vue 2 default model and Vue 3 default/named models bind their own props', async () => {
  const vue2 = fixture('<OrderCard v-model="value"/>',
    '<script>export default { props: { value: { type: String, required: true } } }</script>')
  assert.deepEqual(missingProps(vue2.index.tags[0], await vue2.info()), [])
  const { index, info } = fixture('<OrderCard v-model="val" v-model:row-id.number="id"/><OrderCard/>',
    `<script setup lang="ts">
      withDefaults(defineProps<{ page?: number; title: string }>(), { page: 0 })
      defineModel<boolean>({ required: true })
      defineModel<number>('rowId', { required: true })
    </script>`)
  const contract = await info()
  assert.deepEqual(index.tags.map(tag => missingProps(tag, contract).map(prop => prop.name)),
    [['title'], ['title', 'modelValue', 'rowId']])
})

test('the edit inserts only missing bindings and keeps the original closing tag, quotes and layout', async () => {
  const contract = await fixture('<OrderCard/>').info()
  for (const [input, expected] of [
    ['<OrderCard/>', '<OrderCard :order-id="orderId" :checked="checked"/>'],
    ["<OrderCard v-if='n > 1' v-model='val'>text</OrderCard>",
      "<OrderCard v-if='n > 1' v-model='val' :order-id='orderId'>text</OrderCard>"],
    ['<OrderCard\r\n\t:checked="flag"\r\n/>', '<OrderCard\r\n\t:checked="flag"\r\n\t:order-id="orderId"\r\n/>'],
    ['\n  <OrderCard\n  />', '\n  <OrderCard\n    :order-id="orderId"\n    :checked="checked"\n  />']
  ]) {
    const { index, text } = fixture(input)
    const tag = index.tags[0]
    const { offset, bindings } = insertion(index, tag, missingProps(tag, contract), '  ')
    const indentation = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset))[0]
    const insert = bindings.map(binding => binding.prefix + binding.value + binding.suffix).join('')
      .replaceAll('\n', (text.includes('\r\n') ? '\r\n' : '\n') + indentation)
    assert.equal(text.slice(0, offset) + insert + text.slice(offset), text.replace(input, expected))
    assert.deepEqual(missingProps(fixture(expected).index.tags[0], contract), [])
  }
})

test('component hover lists source, docs, props, events and slot parameters on both tags', async () => {
  const { index, text, info } = fixture('<OrderCard :order-id="id"></OrderCard>')
  const contract = await info()
  for (const start of [text.indexOf('OrderCard'), text.indexOf('</OrderCard') + 2]) {
    const result = metadataHover(index, start + 1, contract)
    assert.deepEqual(result.span, { start, length: 'OrderCard'.length })
    for (const value of ['OrderCard.vue', 'Order details.', '**Props**', 'Order identifier.',
      'orderId | string &#124; number | 是', 'price | number | 否 | 0', 'disabled | boolean | 否 | false',
      '**Events**', 'saved(id)', '**Slots**', 'default', 'row | item']) {
      assert.ok(result.markdown.includes(value), value)
    }
  }
  assert.match(metadataHover(index, text.indexOf('order-id'), contract).text, /orderId: string \| number \(required\)/)
})

test('library hover keeps markdown, HTML, multiline values and large tables bounded', () => {
  const { index, text } = fixture('<OrderCard/>')
  const props = Array.from({ length: 31 }, (_, i) => ({ name: 'field' + i, type: 'Array<T> | undefined',
    documentation: '[Run](command:example)\n| `x` <img src="file:x">', default: false }))
  const { markdown } = metadataHover(index, text.indexOf('OrderCard'), { source: 'example@1', props, events: [] })
  assert.match(markdown, /example@1/)
  assert.doesNotMatch(markdown, /\[Run\]|<img|`x`|field30|\*\*Slots\*\*/)
  assert.ok(markdown.split('\n').filter(line => line.startsWith('|')).every(line => line.split('|').length === 7))
  assert.match(markdown, /另有 1 项/)
})

test('hints are range scoped, share component reads and drop cancelled or stale results', async () => {
  const { index, context } = fixture('<OrderCard/> <OrderCard/> <OrderCard v-bind="all"/>')
  const token = { isCancellationRequested: false }
  const doc = { fileName: index.fileName, offsetAt: n => n, positionAt: n => n, version: 1 }
  let calls = 0, stale = false, enabled = true, refreshes = 0, provider
  const vscode = {
    EventEmitter: class { fire() { refreshes++ } },
    InlayHint: class { constructor(position, label) { this.position = position; this.label = label } },
    workspace: { getConfiguration: () => ({ get: () => enabled }) },
    window: { visibleTextEditors: [{ document: doc }] },
    commands: { registerCommand() {} },
    languages: { registerInlayHintsProvider(selector, value) { provider = value } }
  }
  const feature = registerRequiredProps(vscode, { subscriptions: [] }, [], () => index, () => ({
    ...context, isCancelled: () => stale || token.isCancellationRequested,
    loadedIndexes: new Map([['/app/OrderCard.vue', null]]),
    loadIndex: async file => { calls++; return context.loadIndex(file) }
  }))
  const run = (start = 0, end = index.text.length) => provider.provideInlayHints(doc, { start, end }, token)
  const hints = await run()
  assert.equal(calls, 1)
  assert.deepEqual(hints.map(h => h.label), ['order-id! checked!', 'order-id! checked!'])
  assert.equal(hints[0].position, index.text.indexOf('/>'))
  assert.equal((await run(index.tags[1].start)).length, 1)
  assert.deepEqual(await run(index.tags[2].start), [])
  feature.refresh('/app/Unrelated.vue')
  feature.refresh('/app/OrderCard.vue')
  assert.equal(refreshes, 1)
  enabled = false
  assert.deepEqual(await run(), [])
  enabled = true
  token.isCancellationRequested = true
  assert.deepEqual(await run(), [])
  assert.equal(calls, 2)
  token.isCancellationRequested = false
  stale = true
  assert.deepEqual(await run(), [])
})
