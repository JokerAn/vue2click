# 0.23.0 实用性优化与 Vue 3 轻量兼容

日期：2026-11-05。继续以 Vue 2 日常开发为主，补齐 Vue 3 常用 `script setup` 的组件提示，版本从 0.22.2 调整为 0.23.0。

## 新增与改进

| 功能 | 使用后的变化 |
| --- | --- |
| Vue 3 事件声明 | 子组件的 `defineEmits` 进入父模板事件补全和悬停，显示参数类型及 JSDoc |
| props 默认值 | `withDefaults` 显示默认值，保留 `false`、`0`、空字符串和工厂函数，继续区分原本的必填/可选属性 |
| 双向绑定模型 | `defineModel` 提供 `modelValue` 或具名模型属性、字面量选项以及对应的 `update:` 事件 |
| 模型定义跳转 | 在父组件的 `v-model` / `v-model:count` 按 F12，定位子组件的模型宏声明，关闭项目语言服务后仍可用 |
| 事件输入体验 | `@update:modelValue`、`v-on:update:modelValue` 补全完整事件名，替换光标后的旧名称并保留 `.once` 等修饰符 |
| 事件去重与悬停 | camel/kebab 写法统一匹配已绑定事件；同名 prop 和属性字符串里的 `@` 不会误伤事件提示 |
| Vue 3 组件片段 | 空 Vue 文件输入 `vue3` / `vbase3` 创建 JavaScript setup 骨架，`vue3ts` / `vbase3ts` 创建 TypeScript 版本 |
| 片段上下文 | setup 脚本中不再提示 `data()`、`methods` 等 Options API 片段；普通脚本继续提供 |
| 宏识别准确性 | 只读取真实 setup 块的直接宏声明，排除注释、嵌套函数、普通脚本和对象同名方法 |
| 提示文本准确性 | 继承组件默认值使用声明文件的源码位置；类型中的字符串字面量和 `Array<T>` 等名称保持原样 |
| 取消过期请求 | 读取导入模型类型期间取消请求后，不再回传只解析了一部分的模型契约 |

## 使用示例

子组件：

```vue
<script setup lang="ts">
interface Props {
  /** 展示模式。 */
  mode?: 'edit' | 'view'
}

withDefaults(defineProps<Props>(), { mode: 'view' })

defineEmits<{
  /** 保存后的记录编号。 */
  saved: [id: number]
}>()

const model = defineModel<string>()
const count = defineModel<number>('count', { default: 0 })
</script>
```

父组件：

```vue
<template>
  <Child
    mode="view"
    v-model="text"
    v-model:count="count"
    @saved="save"
    @update:modelValue="onUpdate"
  />
</template>
```

在 `mode` 上悬停能看到类型、默认值和注释；输入 `@` 可提示 `saved`、`update:modelValue` 和 `update:count`；在模型指令上可直接跳到声明。组件契约继续读取未保存的子组件内容。

`defineEmits` 同时支持运行时字符串数组、运行时对象、字面量事件调用签名、函数类型及命名元组；明确的导入类型和接口继承复用现有的有界解析。

## 兼容范围

- Vue 2 的开发依赖仍为 2.7.16。新增 `vue3` 开发依赖别名固定为 Vue 3.5.43，用于真实项目和编辑器宿主测试，不增加扩展运行时依赖。
- Vue 3 项目需要安装自己的 Vue 依赖；项目类型分析继续读取实际安装版本和 tsconfig/jsconfig。
- `defineModel` 是 Vue 3.4+ 语法。静态模型名需为直接字符串；模型转换器、自动生成的 modifiers 属性和复杂宏泛型未扩展。
- 默认值对象含展开或动态键时，保留已有 props 类型，但不声称知道最终默认值。
- 泛型实例化、utility/mapped/conditional 类型、运行时计算事件名和完整 Vue 3 语言服务兼容不属于本版承诺。

## 验证

验证环境为 macOS Apple Silicon、Node v24.21.0、本机 VS Code 1.144.0，Vue 2.7.16 与 Vue 3.5.43 分别作为项目依赖测试。

`npm run package` 已通过：320 项测试中 315 项通过、0 项失败、5 项跳过；随后完成构建、入口注册、打包工作线程的 Vue 2 / DOM / Array / Promise 类型校验及 VSIX 打包。5 项跳过均依赖本机未提供的外部业务项目样例。

新增定向用例 17 项全部通过，覆盖宏语法、默认值来源、模型跳转、事件名称替换、去重、注释和函数误识别、请求取消、片段上下文，以及真实 Vue 3 项目的模板类型、定义映射、零诊断和未保存契约刷新。86 份 JavaScript 文件通过语法检查，JSON、版本同步及 `git diff --check` 通过。

真实 VS Code 的 Vue 3 专项已通过，覆盖补全、悬停、模型跳转、关闭项目语言服务后的静态模型跳转、未保存内容刷新，以及实际展开 JavaScript/TypeScript 组件片段。

原有真实编辑器只读专项也通过，覆盖悬停、独立样式、TSX 跳转去重、跨 Vue 导入及分支/Promise 折叠。

以下检查有明确限制：

- 完整键盘/操作套件在开始执行前被“测试窗口未获得焦点”的断言拦住，未将其记为通过；本机缺少可用的桌面控制工具来恢复测试焦点。
- 额外路径 API 套件在 VS Code 1.144.0 上出现原生 JavaScript 目录候选缺失。使用未修改的 0.22.2（提交 `715e753`）在独立临时目录重新构建、执行同一检查，也在 `test/vscode/path-consistency.js:71` 以相同断言失败，确认是已有问题。本次未扩展修改这条路径。
- 未在 Windows/Linux 或最低支持的 VS Code 1.90 上重新运行真实编辑器；未声称完整 Vue 3 生态兼容。
- 项目未配置独立的 ESLint/typecheck 脚本，使用现有测试、JavaScript 语法检查和实际构建验证。
- npm 依赖审计为 10 项已有告警（1 low、5 moderate、4 high）。原始锁文件的审计数量相同，本次没有新增告警，也没有改动既有依赖的版本；未在本次兼容改动中升级 Vue 2 或发布工具链。

复现命令：

```sh
npm ci
node --test test/vue3-compat.test.js test/vue3-service.test.js
npm run package
```

单独运行 Vue 3 编辑器专项：

```sh
VSCODE_EXECUTABLE_PATH='/Applications/Visual Studio Code.app/Contents/MacOS/Code' \
VUECLICK_VUE3_TEST_ONLY=1 npm run test:vscode
```

原有只读编辑器专项：

```sh
VSCODE_EXECUTABLE_PATH='/Applications/Visual Studio Code.app/Contents/MacOS/Code' \
VUECLICK_READ_TEST_ONLY=1 npm run test:vscode
```

在测试窗口能获得真实焦点的桌面环境中，可不设置专项变量，直接运行 `npm run test:vscode` 执行完整操作套件。
