'use strict'

const { isHTMLTag, isSVGTag, isMathMLTag } = require('@vue/shared')
const path = require('node:path')
const { camel, kebab, propDetail } = require('./component-info')

function templateContext(index, offset) {
  const block = index.blocks.find(block => block.tag === 'template' && !block.external &&
    (!block.lang || block.lang === 'html') && offset >= block.start && offset <= block.end)
  if (!block) {
    return null
  }
  const parsedTag = index.tags.find(tag => offset >= tag.start && offset <= tag.end)
  const start = parsedTag?.start ?? index.text.lastIndexOf('<', offset - 1)
  if (start < block.start) {
    return null
  }
  const before = index.text.slice(start, offset)
  let quote
  for (let at = 1; at < before.length; at++) {
    const character = before[at]
    if (quote) {
      if (character === quote) {
        quote = undefined
      }
    } else if (character === '"' || character === "'") {
      quote = character
    } else if (character === '>' || character === '<') {
      return null
    }
  }
  if (!parsedTag && (index.text.slice(block.start, start).lastIndexOf('<!--') >
    index.text.slice(block.start, start).lastIndexOf('-->') ||
    !index.templateTexts.some(node => start >= node.start && start <= node.end))) {
    return null
  }
  if (/^<[\w-]*$/.test(before)) {
    const suffix = /^[\w-]*/.exec(index.text.slice(offset))[0]
    return { kind: 'tag', prefix: before.slice(1), start: start + 1, end: offset + suffix.length }
  }
  const match = /^<([\w-]+)\s/.exec(before)
  if (!match || isHTMLTag(match[1]) || isSVGTag(match[1]) || isMathMLTag(match[1])) {
    return null
  }
  if (parsedTag?.dynamic) {
    return null
  }
  const value = /\s((?:v-bind:|v-on:|[:@])?[\w-]+)(?:\.[\w-]+)*\s*=\s*(?:"([^"]*)|'([^']*))$/.exec(before)
  if (value) {
    if (/^(?:@|v-on:)/.test(value[1])) {
      return null
    }
    const content = value[2] ?? value[3]
    const quote = value[2] !== undefined ? '"' : "'"
    const closing = index.text.indexOf(quote, offset)
    return { kind: 'value', tag: match[1], name: value[1].replace(/^(?:v-bind:|:)/, ''), bound: /^(?:v-bind:|:)/.test(value[1]),
      prefix: content, start: offset - content.length, end: closing >= offset ? closing : offset }
  }
  const attribute = /(?:\s|^)(@|v-on:|:|v-bind:)?([\w:-]*)$/.exec(before)
  if (!attribute) {
    return null
  }
  return { kind: attribute[1] === '@' || attribute[1] === 'v-on:' ? 'event' : 'prop', tag: match[1],
    prefix: attribute[2], start: offset - attribute[2].length,
    end: offset + /^[\w:-]*/.exec(index.text.slice(offset))[0].length }
}

function metadataCompletions(index, offset, info, context = templateContext(index, offset)) {
  if (!context || !info) {
    return []
  }
  const replacementSpan = { start: context.start, length: context.end - context.start }
  if (context.kind === 'value') {
    const prop = info.props.find(prop => camel(prop.name) === camel(context.name))
    return (prop?.values || []).filter(value => context.bound || value.string).map(value => ({
      name: context.bound ? value.text : value.value, kind: 'property', replacementSpan,
      documentation: prop.documentation, detail: propDetail(prop)
    }))
  }
  const entries = context.kind === 'event' ? info.events : info.props
  const tag = index.tags.find(tag => offset >= tag.start && offset <= tag.end)
  const used = new Set(index.templateReferences.filter(reference => reference.kind === context.kind &&
    reference.start >= tag?.start && reference.end <= tag?.end &&
    (offset < reference.start || offset > reference.end)).map(reference => kebab(reference.name)))
  return entries.filter(entry => !used.has(kebab(entry.name))).map(entry => ({
    name: context.kind === 'event' ? entry.name : kebab(entry.name), kind: context.kind === 'event' ? 'method' : 'property',
    detail: context.kind === 'event' ? entry.signature || entry.name : propDetail(entry), documentation: entry.documentation,
    replacementSpan
  }))
}

// Source text (including JSDoc and union types) must stay inside its Markdown cell.
function cell(value) {
  if (value === undefined || value === '') {
    return '—'
  }
  const text = (typeof value === 'object' ? JSON.stringify(value) : String(value)).replace(/\s+/g, ' ').trim()
  const short = text.length > 160 ? text.slice(0, 159) + '…' : text
  return short.replace(/[&<>|\\`*_[\]~]/g, c => `&#${c.charCodeAt(0)};`)
}

function componentTable(index, tag, info) {
  const source = info.fileName ? path.relative(path.dirname(index.fileName), info.fileName).replace(/\\/g, '/') : info.source
  const parts = [`**${cell(tag)}**` + (source ? ` · ${cell(source)}` : '')]
  if (info.documentation) {
    parts.push(cell(info.documentation))
  }
  function table(title, headers, rows, format) {
    if (!rows?.length) {
      return
    }
    const line = cells => `| ${cells.map(cell).join(' | ')} |`
    const content = [line(headers), line(headers.map(() => '---')), ...rows.slice(0, 30).map(row => line(format(row)))]
    parts.push(`**${title}**`, content.join('\n'))
    if (rows.length > 30) {
      parts.push(`另有 ${rows.length - 30} 项，跳转到组件查看。`)
    }
  }
  table('Props', ['属性', '类型', '必填', '默认值', '说明'], info.props, prop =>
    [prop.name, prop.type, prop.required ? '是' : '否', prop.default, prop.documentation])
  table('Events', ['事件签名', '说明'], info.events, event => [event.signature || event.name, event.documentation])
  table('Slots', ['插槽', '插槽参数'], info.slots, slot => [slot.name, slot.props.map(prop => prop.name).join(', ')])
  return parts.join('\n\n')
}

function metadataHover(index, offset, info) {
  const reference = index.templateReferences.find(reference => offset >= reference.start && offset < reference.end)
  if (!reference || !info) {
    return null
  }
  const span = { start: reference.start, length: reference.end - reference.start }
  if (reference.kind === 'component') {
    return { markdown: componentTable(index, reference.tag, info), span }
  }
  const entry = reference.kind === 'event' ? info.events.find(event => kebab(event.name) === kebab(reference.name)) :
    info.props.find(prop => camel(prop.name) === camel(reference.name || ''))
  if (!entry) {
    return null
  }
  return { text: reference.kind === 'event' ? entry.signature || entry.name : propDetail(entry),
    documentation: entry.documentation, span }
}

module.exports = { templateContext, metadataCompletions, metadataHover }
