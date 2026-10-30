# dsh-annotate 重构设计 · v0.15.0

本文件描述当前实现，替代旧版本逐节叠加的设计稿；操作说明见 [README](<README.md>)，验证状态见 [SUMMARY](<SUMMARY.md>)。

## 1. 边界与模块

零新增构建依赖。[构建脚本](<scripts/build.mjs>) 按固定顺序拼接源码，输出与原模块 loader 兼容的 [浏览器 bundle](<lib/client.js>)。`--check` 比较生成结果，防止源码与产物漂移。

| 模块 | 职责 |
|---|---|
| [core](<src/core.js>) | 类型、编号、store、迁移、追问格式与 snapshot 历史关联 |
| [styles](<src/styles.js>) | 插件自己的细边框/标记/浮层样式 |
| [selection](<src/selection.js>) | canonical 文本投影、原始选区、TeX 原子与代码围栏 |
| [decorations](<src/decorations.js>) | 定位、重叠聚类、两类并存、拆装与消息引用 |
| [reader](<src/reader.js>) | snapshot 正文、官方 Markdown、窗口与资源生命周期 |
| [app](<src/app.js>) | 选择动作、编辑/修订、侧栏、草稿引用、历史、跳转 |
| [client](<src/client.js>) | loader 导出与 apply/dispose 接线 |

宿主半侧 [入口](<index.mjs>) 仅注册静态引用提示词，不把私人笔记上传或写入宿主会话。

## 2. 两种记录不是同一种发送状态

持久化键仍为 `dsh-annotate/v1/<sessionId>`，保存的结构版本为 2；旧 `tNcM` / 数字编号且缺少 `type` 的记录迁移为 question；`N` 前缀即使缺少 `type` 也按 note fail-closed，避免误发。兼容沿用键不表示格式仍是第一版。

```javascript
{
  id: '2-1',              // note 为 N1-1
  type: 'question',      // 或 note
  turn: 2, c: 1,
  note: '注释内容',
  sentAt: null,
  previousTags: [],
  anchor: {
    messageKey: 'source-1', sourceTurn: 1, role: 'assistant',
    quote: '$x^2$',       // 可直接用于引用/复制的保格式文本
    exact: '$x^2$',       // canonical 定位内容，不含额外代码围栏
    kind: 'math', offset: 12, prefix: '前文', suffix: '后文'
  }
}
```

- Question 分配到当前提问轮；笔记分配到来源回复轮，各有独立计数器。
- `pending`、`markSent`、`renumber`、批量表达式、引用芯片与 codec 均限定 question。
- 笔记删除后保留计数高水位，不复用同轮编号；追问创建也采用高水位，但未发送 question 迁往下一轮时允许重排。
- 笔记的显式「追问」是复制，不是转型：保留原 note，新增当前轮 question，并插入草稿。
- 已发送 question 修订同样生成新记录并插入草稿；旧记录与历史引用链不变。未发送 question 原地编辑，不重复插入。

## 3. 选择、复制与锚点

投影包含 prose/code 文本节点，公式作为一个原子：从 KaTeX MathML 的 TeX annotation 取整式，添加 `$` 或 `$$`。不从屏幕上拼接上下标碎字，不把隐藏 MathML 与可见 HTML 重复计入。

定位 offsets 使用折叠空白的 canonical 流；`quote` 保留用于复制/发送的空白与代码围栏，`exact` 用于回到原始片段。代码只遍历内容，不收集复制按钮/语言工具栏；语言优先读属性，官方 Shiki 无语言属性时读相邻 banner 的独立 infostring。

`copy` 监听只接管助手正文、或同一个 reader source 内的有效选择；textarea/contenteditable 保持宿主默认行为。正文工具条的「复制」使用浏览器 Clipboard API，快捷键走真实 `copy` 事件；二者不可互相替代作为测试证据。

锚点匹配采用 message key + 内容/前后缀/offset。歧义或源消息不可用时允许失败，不静默跳到另一处相同文字。装饰 stamp 用于减少浮窗引发的无意义重建；切换历史版本必须同时变更 pick revision。

同段 question/note 分别选出可见版本，标记并存。数学不拆入 KaTeX 内部节点；display 标签组位于公式外层右上，避免破坏排版。代码选择不压缩空白。

## 4. 宿主交互与草稿契约

有公开 `uiConversation.interactions` 时，注册选择 owner 与 keyed `conversation.chat.text-interaction` slot；该分支禁用插件旧的 document mouseup 工具条。不可用时才走 fallback。这减少双菜单风险，但静态 fixture 不能证明真实多插件 owner 仲裁结果。

一键插入调用公开 `shell.insertReference(reference, span)`，span 包含 `start/end/draftRev`。坐标采用引用压成单字符后的 detect projection，而不是直接用 clipboard 文本长度。必须检查 applied 返回值；不能把触发事件成功当成编辑成功。批量文本插入同样提供 TokenSpan，并检查公开 bail 的 `true` 回执。

只有 question 的 `!n-m!` 能转 chip；发送 codec 保留引文 TeX/代码格式。私人笔记不能靠伪造 `Nn-m` 通过 codec 序列化。

## 5. 历史与双向导航

- 引用左键：定位原文，必要时切换同类可见历史版本，并刷新装饰 revision。
- 原文上标左键：当前会话中按消息轮次、同轮 DOM 顺序逆序找最近引用；草稿不参与候选。
- 原文与引用右键分别承担历史列表和 reader。
- Hover 历史从公开 snapshot 的 user 节点关联完整提问，而不依赖已被装饰改写的用户 DOM。注释仍按当前具体记录归属，不借用同段另一类记录的注释。

翻页/折叠的有界重试仍依赖宿主 DOM 与消息加载情况，隔离 fixture 不等于真实超长会话验证。

## 6. Reader 的数据与生命周期

`createAnnotationReader({ctx, React, require})` 返回 `show/toggle/hide/dispose`。由公开 `uiConversation.binding(sid).target('chat').getSnapshot()` 获取 source key 与来源轮节点：

1. 仅接受助手节点、settled 正文 `kind:'text'` blocks；排除 reasoning、user 与 running。
2. 必须包含被引用的原 source key；原文未加载/删除时显示不可用，不从旧 DOM 文本猜测 Markdown。
3. 共享官方 React、`react-dom/client.createRoot` 与 `MarkdownText`；原始 Markdown 作为 props 原样传入。KaTeX/code 由官方实现处理。
4. 在独立 source wrapper 内使用相同 canonical map 定位，并以 CSS Highlight 绘制，不往官方 React 树中塞 `<mark>`。
5. 真实 Shiki 会异步替换文本 DOM。仅观察当前 source 的文本/子树变化，rAF 去抖重建 Range，不反复抢滚动位置。

默认宽约 640px，高度上限 50vh，夹到视口与 composer 上方；侧栏 container 限制宽度。拖动保存「会话 + 来源位置」坐标。移出不关闭；Esc/右键关闭。hide/dispose 必须 unmount React root、移除键盘/resize/drag listener、disconnect 局部 observer、cancel rAF，并清除 CSS Highlight；dispose 同时释放样式。

## 7. 安全验证约束

本轮仅在工作区的合成 fixture 中加载官方共享模块。静态 server 不是 DSH server，没有生产鉴权或真实 session；CSP 禁止连接网络，fetch/XHR/WebSocket/EventSource 额外拒绝并记录。官方 shell 在共享模块创建入口被预期 `FixtureStop` 截断，其余异常与该预期停止分别记账。

严格 fake input 验证 TokenSpan 的必填字段、边界与 draftRev；缺 span、过期版本必须拒绝。但它不是 Lexical，本轮不能据此断言真实 composer 的光标、IME、撤销和生命周期全部正确。

不读取生产 profile，不运行旧 GUI 脚本，不对 `3080` 真实会话写入，不安装/切换全局插件。截图、缓存、profile 均是被忽略的本地测试产物，不应进入提交。
