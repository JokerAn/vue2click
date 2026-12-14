# 组件契约与元数据

VueClick 使用通用解析读取业务组件和组件库的信息。定义跳转、补全与悬停按请求读取数据，不执行项目代码，不在打开文件时预热所有组件。

## 在父模板里使用子组件

把鼠标移到标签名上，可查看组件来源和 Props、Events、Slots 表格。移到单个属性或事件上仍显示它自己的签名和注释。每张表最多显示 30 行，长文本会截断。开启语言服务时还可以查看静态全局注册与组件库元数据。

如果 `OrderDetail` 要求传入 `orderId`、`userId`，写下 `<OrderDetail :order-id="row.id" />` 时，组件名后会出现 `user-id!`。提示不写入源码。把光标放在开始标签内，按 `Ctrl/Cmd + .` 选择「补齐必填属性」，得到以下代码。

```vue
<OrderDetail :order-id="row.id" :user-id="userId" />
```

`userId` 是可编辑的占位值，不保证父组件已声明该变量。用 `Tab` 切换到下一个值，一次撤销可还原整个标签。保留已有属性、引号和换行。执行前会重新读取子组件，父文件版本发生变化后需重新调用快速修复。

- 行内提示和补齐不依赖诊断或项目语言服务。只处理能静态定位的本地注册组件及 `script setup` 导入组件，支持未保存的子文件。单次请求读取未打开的源码每份最多 512 KiB，总计最多 2 MiB。
- 按声明的必填标记检查，识别静态属性、`v-bind:prop`、`:prop.sync`、Vue 2 `model.prop` 及 Vue 3 默认和具名 `v-model`。同名事件不当成传入的属性。
- 遇到对象形式的 `v-bind`、动态绑定参数、动态模型参数、动态组件、`v-pre` 或未完成的开始标签时跳过。最多显示三个缺失名称，其余以数量标记，悬停提示可查看完整列表。
- 可将 `vueClick.inlayHints.missingProps` 设为 `false` 隐藏提示。VS Code 的 `editor.inlayHints.enabled` 也会影响显示。手动补齐仍可使用。

## 源码优先

当前文件明确注册的组件优先；随后尝试静态全局注册，最后查找元数据。源码中的运行时 props、默认值、JSDoc、静态事件以及 mixin/extends 继续支持。

类型契约支持同文件类型别名、接口继承、无冲突交叉类型、普通和 type-only 导入、导入别名、命名转导出及无歧义的 export-star。属性字面量别名可以跨文件提供候选值。解析每次最多 256 步、24 层，遇到循环、冲突或无法确定的交叉分支时停止推断，不靠执行代码获取结果。

泛型实例化、utility/mapped/conditional 类型仍不参与静态展开。这里描述的是独立静态契约解析，不是 TypeScript 语义服务的完整支持范围。

## Vue 3 常用宏

仅识别真实 `<script setup>` 块中的直接宏声明，不把注释、普通脚本、对象同名方法或嵌套函数中的调用当作组件契约。

- `withDefaults(defineProps<Props>(), { ... })` 显示默认值的源码文本，保留 `false`、`0`、空字符串及工厂函数，并保留 Props 原本的必填标记。默认值对象包含展开或动态键时不推断最终默认值。
- `defineEmits` 支持字符串数组、运行时对象、TypeScript 字面量调用签名、函数类型，以及 `saved: [value: string]` 命名元组。明确的导入类型和接口继承遵循同一解析上限。
- `defineModel()` / `defineModel({ ... })` 提供 `modelValue`，`defineModel('count', { ... })` 提供具名模型；类型、必填、默认值和对应 `update:` 事件参与提示。`v-model` 定义跳转定位宏声明。
- `@update:modelValue` / `v-on:update:modelValue` 支持完整事件名补全，光标后的旧名称一并替换，`.once` 等修饰符保留；camel/kebab 写法的已绑定事件会去重，同名 prop 单独处理。

模型名需为直接字符串字面量；复杂宏泛型、动态模型名、运行时计算事件名、宏内部转换器及自动生成的 modifiers 属性不在静态契约范围内。`defineModel` 对应 Vue 3.4+ 语法；类型分析使用项目实际安装的 Vue 版本，Vue 2 仍使用原有依赖与配置。

## 复用组件库的数据

已安装依赖可以在自己的 `package.json` 声明：

```json
{
  "vetur": {
    "tags": "metadata/tags.json",
    "attributes": "metadata/attributes.json"
  }
}
```

业务项目也可以用同一格式声明元数据。例如：

```json
{
  "acme-card": {
    "description": "业务卡片。",
    "attributes": ["mode", "enabled", "saved"]
  }
}
```

对应属性文件：

```json
{
  "acme-card/mode": {
    "type": "string",
    "options": ["edit", "view"]
  },
  "acme-card/enabled": {
    "type": "boolean",
    "options": [true, false]
  },
  "acme-card/saved": {
    "type": "event",
    "description": "保存成功后触发。"
  }
}
```

`type: "event"` 进入事件提示，不混在 props 中。选项的 JSON 原始类型保留：`false` 与 `"false"` 的表达式文本不同。静态字符串属性只提供字符串选项。属性文件也支持全局属性键；按 Vetur 格式，全局键优先于 `组件名/属性名`。

相同组件的元数据优先级为项目声明、已安装包自带数据、内置基础兜底，按整个组件条目覆盖。损坏 JSON 或异常条目不会影响其它健康组件。不同库的同名组件仍建议用项目声明明确选择，不能靠名字猜来源。

## 缓存与刷新

元数据首次需要时读取并缓存，不在连续补全中重读所有依赖清单。项目内 JSON 文件通过文件变化通知刷新；使用其它扩展名的元数据在编辑器保存后刷新。依赖安装升级、工作区外文件修改或外部工具改写非 JSON 元数据后，可运行 **VueClick: 重启语言服务**。

组件源码契约最多缓存 64 个结果，任意相关项目版本变化都会重新读取。内置 Element UI 2 和 Vue Router 3 是有限兜底；不会因本项目使用某个库而在扩展中不断新增手工 API 表。
