# dsh-annotate 重构设计 · v0.18.2

本文件描述当前实现，替代旧版本逐节叠加的设计稿；操作说明见 [README](<README.md>)，验证状态见 [SUMMARY](<SUMMARY.md>)。

## 1. 边界与模块

零外部构建依赖。[构建脚本](<scripts/build.mjs>) 按固定顺序直接拼接 `src/*.js` 源码（`core` → `styles` → `selection` → `decorations` → `reader` → `rich` → `userrich` → `app-lifetime` → `app-host` → `app-composer` → `app-session` → `app-chip-dock` → `app-overlays` → `app-history` → `app-staging` → `app-picker` → `app-outline` → `app-settings` → `app` → `client`），输出与原模块 loader 兼容的 [浏览器 bundle](<lib/client.js>)。`--check` 比较生成结果，防止源码与产物漂移。

| 模块 | 职责 |
|---|---|
| [core](<src/core.js>) | 类型与编号、store 与重排、引用块格式、草稿作用域解析、snapshot 用户消息关联、行间公式提取与 DOM 注册表 |
| [styles](<src/styles.js>) | 插件自己的细边框/标记/浮层/侧栏/chip ×/托盘/补全/大纲样式 |
| [selection](<src/selection.js>) | canonical 文本投影、DOM→纯文本、TeX 原子与行间公式局部选区、锚点 |
| [decorations](<src/decorations.js>) | 定位、重叠聚类、两类并存、标记拆装、用户消息引用与公式角标/引用胶囊 |
| [reader](<src/reader.js>) | snapshot 正文、官方 Markdown、窗口定位/显式关闭与资源生命周期 |
| [rich](<src/rich.js>) | 官方 MarkdownText 挂载、换行保持、按需判定、ErrorBoundary、渲染器缓存 |
| [userrich](<src/userrich.js>) | 用户气泡富渲染状态机、原生控件守卫、DOM 容器契约与自愈 |
| [app-lifetime](<src/app-lifetime.js>) | 挂载级与会话级异步资源托管（计时器、rAF、事件监听、Observer）与统一清理 |
| [app-host](<src/app-host.js>) | 宿主服务适配、会话作用域 DOM 查询、Chat/Session/Input 快照与草稿投影、公式投影订阅、slot/快捷键/source 注册 |
| [app-composer](<src/app-composer.js>) | `!n-m!`/批量表达式/笔记转追问扫描、reference codec、按 occurrence 精准解绑与重排改写 |
| [app-session](<src/app-session.js>) | 会话绑定、发送收据检测与每 id 独立回填、900ms 轮询自愈、可逆 `sessions.fork` hook 与继承 |
| [app-chip-dock](<src/app-chip-dock.js>) | body 级固定浮层 chip `×` 按钮，按 `occurrenceId` 绑定并同步位置，不侵入 Lexical DOM |
| [app-overlays](<src/app-overlays.js>) | 笔记编辑器（含同会话内存草稿暂存）、悬停气泡、350ms 公式悬停预览、重叠集群选择器与 toast 提示 |
| [app-history](<src/app-history.js>) | 三 Tab 批注历史侧栏、本地搜索、复制编号、显式读原文按钮、批量微提示与快捷键注册 |
| [app-staging](<src/app-staging.js>) | 原生 `conversation.input.dock` 待引用托盘（`dsh-annotate.staging`）、已引用标记、去重批量插入与草稿作用域实时微预览 |
| [app-picker](<src/app-picker.js>) | 输入框 `!` 触发式内联补全（`detectBangTrigger` / `filterPickerCandidates`）、公式候选、body 浮层、IME 避让与修订安全替换 |
| [app-outline](<src/app-outline.js>) | 左侧极简悬浮导航轨（刻度轨与三色批注点、展开态增强大纲树、过滤/图钉与官方 `TurnNavigator` 可逆隐藏开关） |
| [app-settings](<src/app-settings.js>) | 原生插件设置页（挂载至 `plugins.bundle.config` slot，分组展示 9 项用户可调参数与一键恢复默认） |
| [app](<src/app.js>) | 组合根，串联选择交互 surface、正文装饰/导航、公式跳转与折叠展开、双击歧义判定与生命周期启停 |
| [client](<src/client.js>) | loader 导出、`apply(ctx)` 挂载/异常回滚与 `dispose` 接线、`__internals` 暴露 |

宿主半侧 [入口](<index.mjs>) 注册静态引用提示词与公式 Clip 规则，并用 `annotateFormulas` 会话投影折叠全部 `assistant/message` 文本块的 `$$…$$` 公式；只有会话里出现过公式时才向当步提示词注入按需动态上下文，私人笔记从不上传。

### 生命周期与运行时加固

- **epoch 级生命周期与计时器清理**：`createLifetime()` 将异步资源分为挂载级与会话级；切换会话或同 id 重绑（DOM root 变更）时调用 `resetSession()` 取消全部待执行 timer/rAF 并释放会话级监听，同时递增 `state.decorateEpoch` 屏蔽过期重绘；`dispose()` 按逆序释放全部挂载级资源。
- **批量表达式容错与进度门控**：`app-composer` 的 `scanChips` 单轮受 `CHIP_BUDGET = 32` 限制；无效或未命中的批量表达式不会阻塞后续普通 `!n-m!` / `!Nn-m!` 扫描；以 `[draftRev, phase, draft, store.version()]` 为进度键，同一快照连续无进展超过 `CHIP_RETRIES = 3` 后停止重试，冻结阶段（`adjudicating`/`submitting`/`sending`）跳过改写。
- **chip `×` 按 `occurrenceId` 精准解绑**：`app-chip-dock` 优先以 `occurrence.occurrenceId` 作为按钮键（缺失时回退 `ref#index`），点击时将对应 `occurrence` 传给 `unlinkOccurrence`；当 DOM chip 数与快照不一致且存在重复 id 时暂缓配对避免误删；若草稿中仍有同 id 其他引用，仅解绑该 occurrence，不删除记录。
- **每 id 独立收据回填**：`app-session` 的 `checkReceipts` 按 `pendingSubmissions` → durable chat snapshot → 用户行 DOM 顺序定位精确引用行，将每条待发送追问独立写入 `commentBackfill` Map（各自计数 `BACKFILL_RETRIES = 4`、`BACKFILL_DELAY = 600ms` 退避），互不覆盖。
- **可逆 `sessions.fork` hook**：`patchFork` 预先记录 `Object.getOwnPropertyDescriptor(service, 'fork')`，注销时置 `active = false`，且仅当 `service.fork === wrapper` 时恢复原描述符或删除自有属性，不破坏后续包装者。
- **`apply(ctx)` 启动异常回滚**：`src/client.js` 在 `apply(ctx)` 中捕获 `app.start()` 或 `ctx.effect` 注册异常，清空 `mounted` 并尽力执行 `app.dispose()` 后再抛出，避免半初始化泄漏。

**安装/卸载工具**：`scripts/build.mjs` 只负责生成 bundle；安装与卸载由 `scripts/install.mjs` / `scripts/uninstall.mjs` 完成（纯 Node ≥22、零依赖，既可 `import` 也可直接运行 CLI）。`install.mjs` 解析 profile（`--profile <p>` / `--profile=<p>` / `DSH_PROFILE` / 默认 `web`），通过 `DSH_BIN` 或 PATH 定位 `dsh`（Windows 识别 `.exe/.cmd/.bat`），执行 `dsh plugin --profile <p> add link:<checkout>`，再调用 `selectBundle()` 把 `dsh-annotate` 写入 `<DSH_HOME>/profiles/<p>/package.json` 的 `dsh.profile.bundles`。`uninstall.mjs` 先取消 bundle（profile manifest 缺失时直接报错），再 best-effort 执行 `dsh plugin remove dsh-annotate`。`select-bundle.mjs` 导出 `profileManifestPath` / `selectBundle`，直接运行时保留 `node scripts/select-bundle.mjs <profile> [--remove]` CLI。`install.sh` / `uninstall.sh` 是 `exec node ... "$@"` 的 bash 薄封装；`package.json` 暴露 `install:plugin` / `uninstall:plugin`。参数默认按数组传递；只有 Windows `.cmd/.bat` shim 经 cmd.exe，并对引号与 `%` 做显式校验，因此 Windows 不需要 Git Bash/WSL。

## 2. 记录、存储与兼容

持久化键仍为 `dsh-annotate/v1/<sessionId>`，保存结构为 `{version: 2, items, counters}`。`load()` 只接受 canonical 编号 `N?\d+-\d+` 且通过 `isValidItem` 的记录；`type` 缺失时按编号前缀判定（`N` 前缀即 note，fail-closed）。旧 `tNcM` / 纯数字编号、v1→v2 迁移与旧「批注 block」草稿清理均已删除：canonical 编号的旧记录按新规则直接读取、没有迁移，非 canonical 编号在 `load` 时被过滤。键名保留 `v1` 只是沿用，不代表格式仍是第一版。

```javascript
{
  id: '2-1',              // note 为 N1-1；id = (note ? 'N' : '') + turn + '-' + c
  type: 'question',       // 'question' | 'note'
  turn: 2, c: 1,          // 追问=提问轮；笔记=来源回复轮
  createdAt: 1730000000000,
  updatedAt: 1730000000000,
  sentAt: null,           // 仅追问使用；非空表示已随消息发送
  note: '',               // 笔记文案；追问为发送后回填的 comment
  previousTags: [],       // 旧编号链，用于「重新引用已发送追问」
  anchor: {
    messageKey: 'source-1', sourceTurn: 1, role: 'assistant',
    quote: '**重渲染**之后…',   // 复制/发送引用的 Markdown 文本
    exact: '重渲染之后…',       // canonical 原文切片，用于定位与 reader 高亮
    kind: 'text', offset: 12, prefix: '前文', suffix: '后文'
  }
}
```

- `counters` 键为 `Q<turn>` / `N<turn>`，保存当前分配基准；`add`、创建时的 `nextTag` 都取现有最大 `c` 与计数器的较大值。
- 重排后计数器被下调为**该轮实际最大 c**（无记录则删除），因此下一次分配重新连续，不会为已删除编号留洞。
- 每次 load 或持久化变更都递增 `rev`；装饰器用它区分「真实变更」与自己的重绘。
- 其他键：reader 窗口位置 `dsh-annotate/v2/reader-positions`，fork 切点 `dsh-annotate/v1/fork-cuts`，官方轮次预览隐藏开关 `dsh-annotate/v1/hide-official-outline`，统一插件设置 `dsh-annotate/v1/settings`（9 项面向用户的可调参数：`hoverDelayMs`、`hoverContextLimit`、`enableFormulaHover`、`outlineCollapseThreshold`、`enableOutlineHover`、`outlineResponseLimit`、`pickerFormulaLimit`、`readerMaxWidth`、`readerMaxHeightVh`；其中 `hoverContextLimit` 与旧键 `dsh-annotate/v1/hover-context-limit` 双向兼容同步）。

## 3. store 契约

排序基准 `byCreation`：`createdAt`、`c`、`id` 字符串依次比较。

| API | 语义与返回值 |
|---|---|
| `load(sessionId)` | 重置并读取；过滤非法记录、重算计数器、`rev+1` 并通知订阅者 |
| `sessionId()` / `version()` | 当前会话 / 单调递增 rev |
| `list()` / `get(id)` | 数组浅拷贝 / 记录本身（live 对象）；未知 id 为 `null` |
| `pending()` | 全部未发送追问（question 且 `!sentAt`）的 live 对象数组 |
| `nextTag(turn, type)` | `{turn, c, id}`，只计算不落库 |
| `add(entry)` | 规范化 `type`、抬高计数器、写入并提交；返回该记录 |
| `updateNote(id, note)` | 写 `note`/`updatedAt` 并提交；返回布尔 |
| `markSent(ids)` | 仅对 question 且未发送者设置 `sentAt=Date.now()`；返回是否有变更 |
| `remove(id)` | 未知 id 返回 `false`；删除成功返回重排映射 `{oldId:newId}`，未发生改号时为 `{}`。删除笔记 → 重排该来源轮笔记；删除未发送追问 → 重排该提问轮的未发送追问。**store 不判断已发送**，已发送追问的删除入口在 app 层屏蔽，绕过会直接删记录且不重排 |
| `renumberTurn(turn, type)` | 不删除、只重排；`type='note'` 重排该轮全部笔记，`type='question'` 只重排未发送追问（已发送编号不动）。有变化返回 `{oldId:newId}`，否则 `false` |
| `movePendingTo(turn)` | 把全部未发送追问迁到 `turn`，按 `createdAt` 连续编号，起点在**该轮已发送追问的最大 c 之后**；已发送记录不动。无 pending 或全部无需变更返回 `false`，否则 `{oldId:newId}` |
| `subscribe(fn)` | 返回取消订阅函数 |

所有重排都在组内按 `createdAt` 顺序执行，并保持 `id === turn/c` 一致。`remove`/`renumberTurn`/`movePendingTo` 的映射由 app 用于一次性改写草稿 token。

## 4. 引用块格式与 comment 提取

`annotationRowText(item)` 是发送 codec 与 comment 提取共用的**唯一**格式来源；笔记返回 `''`。`history` 为 `previousTags` 生成的 `（历史批注：!2-1!、!1-1!）`，无历史时为空。

```javascript
// 单行原文（quote 不含换行）
'!' + id + '! “' + quote + '”' + history + '\n'
// 多行原文（TeX/代码；quote 自身含换行）
'!' + id + '!' + (history ? ' ' + history : '') + '\n\n' + quote + '\n\n'
```

两种格式都以换行结束，用户在输入框写的文字自然成为下一行，即该追问的 comment。宿主 `serializeDraftPrompt()` 会对整条消息执行 `trimEnd()`，因此消息末尾的行会丢失尾随换行；`annotationRowExact(item)` 提供去掉末尾换行的同一行文本，供精确匹配回退，多批注连续位于末尾且无 comment 时仍能逐条定位。

`extractSentComment(messageText, item)`：

1. 先按 `annotationRowText(item)` 原样定位；命中则从行尾之后解析。
2. 否则宽容回退 `locateLooseRow`：以指定 `!id!` token 所在位置严格锚定为前缀（不向后跨越同 id 后续引用），在紧邻的 4000 字符内用**空白归一化**的 quote 模式匹配；跳过空白、可选的 `”`、长度 <200 的 `（…）` 历史段，返回 comment 起点；未匹配则返回 -1。
3. `commentAfter` 从起点截取，通过 `annotationCommentBoundary` 计算边界：在保留 `/ {2,}(?=\n|$)/`（行尾两个以上连续空格）与下一个 `/!\d+-\d+!/`（或消息末尾）终止规则的同时，新增**空行**（跳过前导空白 `/^\s*/` 后匹配 `/\r?\n[ \t]*\r?\n/`）作为自然结束边界；终止分隔符不计入，结果 `trim()`。
4. 笔记、找不到引用块或空消息返回 `''`。

`parseSentComments(messageText, items)` 只收集非空 comment，返回 `{id: comment}`，调用方用真值判断。

草稿侧作用域解析复用同一边界规则：纯函数 `parseDraftScopes(draft, itemFor)` 扫描草稿中的 `!(N?\d+-\d+)!` token，仅将 `itemFor(id, start, end)` 命中的已知记录记为有效引用（未识别 token 保持字面文本，不截断前一条作用域）；每条记录的 `comment` 截取至下一个有效引用或 `annotationCommentBoundary`（行尾双空格或空行），最后一条引用边界之后的剩余非空文本归入 `trailingText`，返回 `{entries, trailingText}`。`composerDraftScopes(draft, itemFor, units)` 在此基础上排除外来原子节点（引用卡片、已认领命令等）内部的字面文本，供待引用托盘微预览与补全候选状态共用。

## 5. 选择、复制与锚点

投影包含 prose/code 文本节点，公式作为一个原子：从 KaTeX MathML 的 TeX annotation 取整式，行内加 `$`，独立公式为 `$$\n…\n$$`；不从屏幕拼接上下标碎字，也不重复计入隐藏 MathML。`<pre>` 只遍历 `code` 内容，不收集复制按钮/语言工具栏。canonical 文本折叠空白，`map` 记录 canonical 下标 → raw 偏移；DOM 结束边界视为排他，取 lower bound。

`resolveInMap` 用 `exact || quote` 的全部命中，按「前缀/后缀上下文不符数 → 与 `offset` 距离」排序；并列或既错位又错上下文时返回 `null`，宁可失败也不跳到另一处相同文字。

`anchorFromRange` 产出 `quote`（复制/发送）与 `exact`（canonical 切片）：

- 未选中代码时裁掉首尾空白；`kind` 为 math / code / text；`prefix`/`suffix` 各取 30 个 canonical 字符；`offset` 为 canonical 起点。

**DOM→纯文本规则**（`selectionContent`，与 canonical 偏移无关）：

- 只保留公式定界符 `$` / `$$`。行内元素 `<strong>/<b>`、`<em>/<i>`、`<del>/<s>/<strike>`、行内 `<code>`、`<a href>` 均只输出其文本内容，不再包裹 Markdown 标记；标题、列表项、引用块前缀也全部去除。
- 块之间用空行分隔；同一父列表的相邻紧排 `li` 用单换行。`<br>` 造成的文本间隙输出换行。
- 代码块（局部片段或整块代码）逐字输出纯文本，不添加代码围栏、语言标记或列表/引用容器前缀。批注引用（`anchor.quote`）与剪贴板复制共用该投影。
- 行内公式（`.katex` 且不在 `.katex-display` 内）始终是原子：即使只在可见文本上拖选一个字符，也输出完整 `$…$`。
- 行间公式（`.katex-display`）整条选中时自成一个块并输出 `$$\n…\n$$`；当 Range 边界落在公式内部且只覆盖部分可见文本时，`partialFormulaText` 把 `.katex-html` 的选中字形映射回 `annotation` 中的 TeX 源码。映射先按 KaTeX 可见顺序（分式分母→分子、表格行优先，`.tag` / 0.18 起的 `.katex-tag` 编号单独跳过）把 DOM 字形逐个对齐到语法树叶节点，并核对每个叶节点应有的可见字形；字符数相等但字形不匹配时视为无法映射。选中内容再由 `extractTexSelection` 按 AST 重组：完整子树保留原切片，部分子树围绕被选子项重建，`aligned`/`cases`/矩阵只保留被选中的 cell 并补成独立环境（用空 cell 保留列位），不会用 min/max 源码跨度夹带未选中的 `&`、`\\` 或相邻 cell。控制词相邻时补空格，避免 `\alpha`+`x` 拼成 `\alphax`。
- `exact` 始终是 `map.raw` 的切片，不添加围栏/标记；reader 高亮与定位用它。

### 文本交互 surface 的接入

宿主 `conversation.chat.text-interaction` 是一个 keyed、单 active id 的 slot；`ConversationInteractionRegistry.dispatch` 按注册顺序把 selection/contextmenu 手势交给第一个调用 `request.open()` 的 consumer。内置 `@deepseek-ai/dsh-message-quotes` 对任意有效 selection 都 open，且其 client entry 固定早于插件，因此插件**不注册 selection**（否则永远拿不到 dispatch，还会关闭自己的旧 fallback），而是注册 **contextmenu**：

- `onInteraction` 只接受 `trigger === 'contextmenu'`、`hasSelection === true` 且 `readSelection()` 在同一条 assistant/assistant-step 内的手势；
- 只在 `anchorFromRange` 产出有效 anchor 后调用 `request.preventDefault()` 和 `request.open()`；其余右键不拦截，交给浏览器原生菜单；
- 复用官方 slot 渲染「追问/笔记/复制」，不修改 `registry.definitions`、不注册/禁用 Quote、不改 host；
- 没有 `uiConversation.interactions`/`slots` 的环境保留原有 `onMouseUp → showBar` 拖选工具条 fallback。

## 6. 装饰与聚类

装饰器维护文本节点与 mark 的映射，处理单条与重叠选区。

- 同一选区同时有笔记与追问时，笔记用背景色/边框，追问用虚线/高亮；避免后者覆盖前者。
- **公式批注外观**：普通文字保留 `1.5px` 虚线底边；被批注的公式不画逐字形基线，也不使用任何色块高亮（无 `background`、无 `outline`、无左侧竖条），而是把外层包成单个 `inline-block`，用 `::after` 在整个公式**最低处**画一条统一、平直的 `1.5px dashed` 虚线下划线——行内公式（`.dshAnnoMark.dshAnnoAtomic.katex`）挂在 `.katex::after`（`bottom: -2px`）；由于 DSH 宿主对 `.katex-display` 设置了 `overflow-y: hidden`，行间公式外层统一加 `padding-bottom: 3px` 预留容器内部底边空间，并将 `::after` 改在 `bottom: 0` 绘制（无原生 `\tag` 时挂在收窄到公式自身宽度的 `.katex-display:not(:has(.tag)) > .katex::after`，有原生 `\tag` 时（`.tag` 或 KaTeX 0.18 的 `.katex-tag`）挂在 `.katex-display:has(...)::after` 以保留 `\tag` 右对齐，`.katex` 保持 `display: block`），确保虚线完全落在可见盒内部不被裁切。hover 仅保留与普通文字批注一致的极淡底色。原因：基线虚线下划线会沿 KaTeX 每个字形盒分别绘制，分式的分子、分母与上下标因此得到高低错落的碎短线；单条 `::after` 线保证分子/分母/上下标内部绝不出现断裂短线。
- 连续文本内的标记按整块范围聚类；跨内联元素的标记（如粗体/公式切割）在展示时合并为同一交互 cluster，hover 浮窗按 cluster 包围盒居中。
- 点击与右键事件由祖先委托捕获，派发至目标 item。
- **行间公式装饰**：公式角标（`sup.dshAnnoFormulaTag`）与正文引用胶囊（`.dshAnnoFormulaRef`）同样由可逆装饰写入，不替换 `.katex-display` 内部结构；编号、悬停、跳转与折叠展开契约见 §11。
- **重叠双击歧义处理**：`pickDoubleClickAction` 在双击原文下划线时从不盲猜——仅有一条可删记录（笔记或待发送追问）或命中可删首选时直接删除；存在两条及以上可删记录且无明确可删首选时，就地打开集群选择器（chooser）供用户指定操作；仅有已发送追问时仅提示不能双击删除。

## 7. Reader 原文阅读浮窗

- 原文预览复用宿主 `MarkdownText`，仅挂载当前会话 snapshot 中对应的助手文本块。
- **定位高亮分工**：散文与代码继续用 `::highlight(dsh-annotate-reader)` 虚线下划线；公式原子（`.katex` / `.katex-display`）不进入 CSS Highlight，改为在外层容器设置 `data-dsh-anno-reader-math`，并使用完全同构的「最低处单条虚线下划线」：行内公式在外层 `.katex::after` 画 `1.5px dashed`（`bottom: -2px`），行间公式外层容器同样加 `padding-bottom: 3px` 并将 `::after` 置于 `bottom: 0`（无原生 `\tag` 时在收窄的 `.katex-display:not(:has(.tag)) > .katex::after`、有原生 `\tag` 时（`.tag` / `.katex-tag`）在 `.katex-display:has(...)::after` 画线）以防被宿主 `.katex-display { overflow-y: hidden }` 裁切，颜色统一用 Reader 专用令牌 `--dsw-alias-state-business-primary`，且不再有任何底色/描边/竖条色块。这样分式、上下标不会被逐字形画成碎短下划线，也不会出现断裂短线。散文区间按「中间未跨过公式」合并，因此纯散文仍只有 1 个 `Range`，而「散文 + 行内公式 + 散文」得到 2 个散文 `Range` 夹住一个用 `::after` 画线的公式；关闭浮窗或重建时逐一移除标记，卸载无残留。
- 预览窗口根据宿主布局与输入框高度进行自适应避让，优先在视口空闲区域展开。
- 支持拖动定位（`.dshAnnoReaderGrip`）并按会话及来源记忆位置，重开时自动恢复并钳制在可视面板内。
- 头部提供显式关闭按钮（`[data-dsh-anno-reader-close]`，`×`，阻止冒泡与拖拽触发），同时保留按 `Esc`、再次右键相同条目或在浮窗内右键关闭。

## 8. 草稿集成、侧栏与笔记编辑交互契约

- 追问创建只打标记，不修改草稿。
- 输入框支持手打 `!n-m!` 单条或批量语法（`!all!`、`!2-*!`、`!2-[1,3]!`、`!2-[1-3]!`），由 `app-composer` 扫描并转换为 chip 节点。
- 笔记索引 `!Nn-m!` 在输入框解析为当前轮追问副本，原笔记内容自动作为 comment 填入。
- 删除未发送追问时，组内编号与草稿中的 token 同步重排。
- **侧栏易用性契约**（`src/app-history.js`）：
  - **一键复制编号**（`[data-dsh-anno-copy-tag]`）：仅写入剪贴板（Clipboard API 失败时降级 `textarea + execCommand('copy')`）并弹出 toast，**绝不修改输入框草稿或抢占焦点**。
  - **显式读原文按钮**（`[data-dsh-anno-read-source]`）：与右键条目等效，用于打开/切换侧栏并排 Reader。
  - **本地只读搜索**（`[data-dsh-anno-search]`、`filterHistoryItems`）：按编号（忽略 `!`、大小写不敏感）、精确轮次、原文 `quote`/`exact` 或笔记正文过滤；空查询保持原排序、分组与折叠状态，支持 `Esc` 与清除按钮（`[data-dsh-anno-search-clear]`）清空，切换会话时自动重置。
  - **悬停上下文长度偏好**（`.dshAnnoSbPref`）：位于侧栏头部下方，提供 `80` / `180` / `360` 三档紧凑切换按钮（`data-dsh-anno-hover-limit`、`aria-pressed`），经 `writeHoverContextLimit` 与统一设置 `dsh-annotate/v1/settings` 及旧键 `dsh-annotate/v1/hover-context-limit` 双向同步（默认 `180`），并订阅 `subscribePluginSettings` 与插件设置页实时联动。
  - **原生插件设置页**（`src/app-settings.js`、`host.registerPluginSettings`）：通过 `plugins.bundle.config` slot（`key: 'dsh-annotate'`）在「侧栏 → 插件 → `dsh-annotate`」中原生呈现 3 组共 9 项可调参数（悬停预览 / Navigator 导览 / 补全与阅读器）及一键「恢复默认」按钮；无 `ctx.slots` 的精简宿主安全降级不报错。
  - **当前轮次批量微提示**（`.dshAnnoSbHint`）：提示 `!2-1!` / `!all!` / `!2-*!` / `!2-[1-3]!` / `!N1-1!`；存在待发送追问时显示「复制 `!all!`」按钮（`[data-dsh-anno-copy-all]`），同样仅写剪贴板。
- **笔记同会话内存草稿暂存**（`src/app-overlays.js`）：
  - 新建或编辑笔记时点击编辑器外部，若存在非空且异于初始值的文本，则暂存到组件内 `noteDrafts` Map（按笔记 `id` 或新建锚点 `messageKey:offset:exact` 索引）并提示「已暂存笔记草稿，再次打开可继续」。
  - **严格仅存内存**：不写入 `localStorage` 或 `store`；显式点击「取消」、按 `Esc`、保存、清空/还原文本、切换会话（`reset()`）或插件注销时即刻清空。
- **原生 `conversation.input.dock` 待引用托盘**（`src/app-staging.js`）：
  - 通过 `host.registerInputDock({id: 'dsh-annotate.staging', order: 25}, StagingDockComponent)` 挂载到宿主原生 `conversation.input.dock` slot，不直接读写输入框 DOM（旧宿主缺失该 slot 时静默降级）。
  - 仅在当前会话存在本轮待发送追问或草稿中存在已解析批注引用时展示；支持点击头部切换折叠态（`.is-collapsed`，切换会话时重置为展开）。
  - 列出当前提问轮待发送追问胶囊（含编号、截断摘录、右键呼出 Reader 与 `×` 删除按钮）；已在草稿中被引用的条目显示 `✓` 已引用标记（`.is-used`）。单击胶囊在光标处插入 `!id! `，点击「全部插入」自动去重、仅批量插入尚未出现在草稿中的待发送追问（经 `host.insertText` 携带 `draftRev` 写入并触发扫描，冻结阶段或草稿投影不可用时禁用）。
  - 底部提供作用域实时微预览（`.dshAnnoStagingPreview`）：基于 `composerDraftScopes` / `parseDraftScopes` 实时呈现各引用的归属说明（`id → “摘录”` 或 `无补充说明`），若末尾存在经空行或行尾双空格切分出的独立正文则追加 `+ 独立正文` 标识。
- **输入框 `!` 触发式内联补全**（`src/app-picker.js`）：
  - 纯函数 `detectBangTrigger(text, caretOffset)` 仅在折叠光标前存在独立未闭合 `!query` 时触发：`!` 位于文本起点或紧跟在 `\n`/`\r` 行首时直接生效；非行首必须在其前面有真正的空白（空格/Tab 等 `\s`），紧贴普通文字、标点或原子芯片 `\uFFFC` 的 `!` 一律不触发（`\uFFFC!` 无效、`\uFFFC !` 有效）；query 不含空白、`!` 或 `\uFFFC`，光标紧邻字符不为 `!`。手打闭合 `!id!` 时自动关闭且零干扰。
  - 纯函数 `filterPickerCandidates(items, query, opts)` 的编号类查询一律按 ID 前缀严格过滤，不做正文/TeX 模糊匹配：`f`/`f3`/`f3-`/`f3-2` 只返回公式（`f3` 先把精确第 3 轮的 `F3-*` 排在 `F30-*` 等更长轮次前缀之前），`n`/`n3`/`n3-1` 只返回 ID 前缀匹配的笔记，`2`/`2-`/`2-1` 只按追问、笔记与公式的编号前缀匹配；只有真正的关键词查询才继续对原文 `quote`/`exact`、笔记正文、公式 `lead`/TeX 做子串/子序列模糊匹配。结果按「待发送追问 →（≥2 条待发送追问时）`!all!` 批量项 → 私人笔记（标注 `私人笔记 · 选中转为追问`）→ 公式」排序，并对已在草稿中的条目附加 `✓ 已在草稿中` 提示。
  - 浮层以 body portal（`.dshAnnoBangPicker`，`position: fixed`）渲染并按光标/编辑器位置自适应向上或向下避让；支持 `ArrowUp`/`ArrowDown`、`Enter`/`Tab`、`Esc` 与鼠标点击。
  - **防抖与锚定**：同一触发周期（相同会话/编辑器/`!` 起点/query/draft 快照）内重复的 `input`/`selectionchange`/`keyup` 刷新直接返回，不重建行或重挂 KaTeX；行按稳定 key 缓存在 `rowCache` 中复用，只有真正离开候选列表的行才卸载公式根；浮窗位置锁定在打开该浮层的 `!` 处，后续输入只增长 query 而不再让 `left` 随光标右跳，仅在滚动/缩放或新 `!` 时重新测量。
  - **IME 避让与修订安全替换**：监听 `compositionstart`/`compositionend` 与 `event.isComposing` / `keyCode === 229`，输入法组字期间关闭且不拦截按键；选中候选时通过 `sameTrigger` 核验会话、编辑器、shell、`draftRev`、`draft` 与触发区间无漂移，再经 `host.insertText` 按精确 `{start, end, draftRev}` 替换为 `!id! ` 并调度 chip 扫描。
- **左侧极简悬浮导航轨**（`src/app-outline.js`）：
  - 以 body 级固定定位 portal（`.dshAnnoOutline`，`data-dsh-anno-outline`）贴附对话滚动容器左侧并自适应避开底部输入框，不侵入正文 DOM。
  - **收起态（`14px` 刻度轨）**：由 `computeRailTicks` 映射各轮次刻度（随滚动同步高亮当前活跃轮次）与三色批注点（蓝色待发送追问 `pending`、绿色已发送追问 `sent`、琥珀色私人笔记 `note`）；点击刻度/批注点直达目标，右键批注点呼出 Reader。
  - **展开态（`260px` 增强大纲树）**：悬停轨道或点击把手展开，由 `buildOutlineTree` 构造 `轮次（首行摘要）→ 助手 H1/H2/H3 标题 → 批注` 三级树及分类计数徽章；同一节点下批注达到 `OUTLINE_COLLAPSE_THRESHOLD = 12` 条时默认折叠为计数徽章展开开关（11 条及以下保持平铺）；批注 pill 移除原生 `title` 属性并接入 `app-overlays` 的 350ms 延迟悬停预览（`.dshAnnoTip.is-outline-preview`，无冗余 ID/轮次标题行，按用户偏好经 `truncateMathSafe` 安全裁剪原文/公式并在下方以分隔线展示非空笔记/追问，鼠标移入浮窗时暂缓关闭大纲卡片，点击/右键/关闭卡片时立即关闭并卸载 React 根）；提供「全部 / 仅批注」过滤切换与图钉固定按钮（「固定 / 已固定」，未固定时移出延迟 `180ms` 收起），点击节点平滑滚动定位、右键批注呼出 Reader。
  - **官方 `TurnNavigator` 可逆隐藏开关**：通过纯函数 `findOfficialTurnRail(root)` 定位宿主官方轮次导航（`<nav>` 内含 `button[data-index]`，排除插件自身、侧栏、正文流与输入框等区域），隐藏时仅设置可逆属性 `data-dsh-anno-hidden-rail="1"`；默认开启隐藏并持久化于 `localStorage` 键 `dsh-annotate/v1/hide-official-outline`（`1`/`0`），大纲头部提供切换开关（「恢复官方预览 / 隐藏官方预览」），切换会话或插件注销时清除该属性。

## 9. 快捷键

- `dsh-annotate.history` 注册为全局动作，提供同键开关（Toggle）逻辑。
- 平台键位映射：macOS 为 `Cmd+Alt+Shift+A`，Windows/Linux 桌面为 `Ctrl+Alt+Shift+A`，Web·Linux 为 `Ctrl+Shift+.`。
- 与其他扩展（如 `dsh-experimental-inspector`）发生默认键冲突时需提示用户手动改绑。

## 10. 用户消息与富文本渲染

宿主对已发送用户消息（`[data-chat-flow-kind="user"]`）通过 `conversation.user.text` 工厂 slot 渲染为纯文本节点（`primitives.UserMessageBubble`），且不带独立 wrapper span。本节描述插件将用户消息、侧栏及浮窗按 Markdown 渲染的设计契约与生命周期。

### 10.1 为什么采用 DOM 后处理而不是替换 Factory
宿主对 factory slot 采用严格的排他性注册策略：`slots.registerFactory` 对已被宿主注册的同名 slot 抛出 `"already has a definition"` 异常，插件在运行时无法覆盖或接管 `conversation.user.text`。因此，插件采用与正文标记一致的 DOM 后处理方案：保留宿主原生 bubble 作为权威纯文本底座，在其旁边注入插件托管的兄弟容器挂载官方渲染器。

### 10.2 数据来源：严格读取 Chat Snapshot
用户消息的原始 Markdown 文本**严禁从 DOM 的 `textContent` 读取**。因为插件在初次挂载后已将文本中的 `!n-m!` 标记替换为 `span.dshAnnoUserTag` 元素，渲染后的 DOM 结构不再可逆。因此，文本必须通过 `uiConversation.binding(sid).target('chat').getSnapshot()`（封装为 `chatSnapshot()`）获取会话快照，再经纯函数 `userNodeText(snapshot, key)` 读取原始节点数据。节点类型同时接受 `kind: 'user'` 与 `kind: 'steering'`（轮次进行中发送的消息），`location.turn` 既支持数字也支持新版 `TurnLocation` 对象（`{turn: {turn: n}}`）。

### 10.3 容器契约、分段规划与原生交互优先

1. **原生交互控件优先（退避守卫 `userRichHasNativeContent`）**：
   - 宿主原生消息气泡中可能包含原生的会话引用卡片（如 `@` 选中的会话 chip，带有 `[data-ref-chip]`）、按钮（`button`、`[role="button"]`，如气泡内附加块 extraBlocks 的折叠/交互按钮）等控件。
   - 若原生气泡内部包含上述原生控件，富渲染状态机执行**主动退避守卫**：清理已挂载的富文本容器，完整保留宿主原生纯文本气泡展示。
   - 该取舍用于保留宿主原生控件及其交互能力；此类消息不接管 Markdown 与追问引用块渲染。
   - 结构边界：气泡外部同级的附件列表（attachments）位于原生 bubble 之外；气泡内部的附加块（extraBlocks）位于 bubble 之内。当前通过对原生按钮与 chip 的检测动态恢复气泡，未构建真实复杂 JSON 附加块的端到端用例。
2. **隐藏原生气泡与富文本容器**：
   - 在不含原生交互控件的常规消息中，定位原气泡 `bubble = row.querySelector('[data-message-bubble]:not([data-dsh-anno-rich])')`，备份原 `style` 属性后设置 `bubble.style.display = 'none'`，并标记 `data-dsh-anno-rich-hidden=""`。
   - 在原气泡后插入同级富文本兄弟容器：
     ```html
     <div class="dshAnnoRich <原 bubble.className 完整复制>"
          data-dsh-annotate=""
          data-dsh-anno-rich=""
          data-dsh-anno-rich-for="<nodeKey>"
          data-text-interaction-source="">
     </div>
     ```
3. **分段规划与未识别编号安全隔离（`planUserRich`）**：
   - `planUserRich(raw, itemFor)` 扫描消息中的 `!(\d+-\d+)!`。
   - 维护独立的输出边界 `cursor` 与正则游标 `scan`：若遇未识别编号（未在 store 登记）、非追问编号或引用定位失败时，仅推进扫描游标，**输出游标 `cursor` 保持不动**，未识别 token 完整作为普通字面文本保留，绝不提前跳过或吞没前文；
   - 针对匹配成功的有效追问行，将前文作为普通文本段输出后，生成独立的引用块（`div.dshAnnoQuoteBlock`），由弱化色原文容器与正文色注释容器组成；多引用间保持正确分段。

### 10.4 换行保留与文本预处理（`markdownKeepBreaks`）
- CRLF 归一化后优先进入 `normalizeLegacyFences`，规范化历史版本遗留的列表与围栏同行畸形。
- 保护代码块、公式块、缩进块与表格，其内部内容严格保持不变。
- 普通正文行末自动补充双空格硬换行，并对普通文本中孤立的 `<` 符号进行转义防止被 XSS 过滤器吞没。

### 10.5 渲染器挂载与生命周期
- 通过官方 `MarkdownText` 与独立 React 根挂载各文本段与引用块。
- 遇到渲染异常时由 `RichBoundary` 兜底降级为 `.dshAnnoRichFallback` 纯文本展示。
- 结合会话切换、插件注销进行 React root 释放与原生气泡恢复。

## 11. 公式 Clip（`!Fn-m!`）

助手回复中的行间公式自动获得稳定编号，模型与用户都可用 `!F{轮次}-{序号}!` 回指。编号在 Host 投影与前端 DOM 两侧必须逐条一致。

### 11.1 Host：`annotateFormulas` 投影、静态规则与按需上下文

- **提取器**：`extractDisplayFormulas` 与客户端 `src/core.js` 的实现字节级一致，只识别成对且未转义的 `$$` / `\[`，跳过行内代码与围栏代码；每条输出 `{tex, lead}`，`lead` 是公式前最近一段正文摘要（经 `truncateMathSafe` 安全截断至 ≤360 字，绝不劈开 `$...$` / `\(...\)` 行内公式）。
- **会话投影**：`annotateFormulasProjection`（key `annotateFormulas`，`stateVersion: 3`）按事件折叠——`turn/start` 记录该轮分页 `seq`；`assistant/message` 按 `data.turn` 对每个 `text` 块依次编号，`seq` 用于未加载轮次的分页定位，`messageSeq` 记录消息事件位点。无公式时返回同一 state 引用，wire 视图不抖动；`stateSchema` 与 `wire.viewSchema` 严格校验 id、位置与文本。
- **静态提示词段**（order 9000，`interpolate: false`）：说明 `!FTURN-INDEX!` 语法；数学推导/证明/定量分析应使用独立 `$$…$$` 以便被编号；回指旧公式必须直接写 `!Fn-m!`，不得用「由上式」等无锚点措辞；禁止伪造编号或把编号包进代码/链接。
- **按需动态上下文**（order 9050，`dsh-annotate:formula-clips`）：只有会话存在公式时才输出 `Available formula clips…`，覆盖最近 60 条以及用户最近 5 条消息中显式引用且仍存在的 id；TeX 空白折叠、截断 140 字符；无公式时返回空串，零 token 成本。DSH 0.2.2 把 `systemPrompt.context` 投影进当步 runtime-context 用户消息（`<system-reminder>`）而非 system 正文，验证以实际投递位置为准。
- 宿主缺少该投影时客户端退化为纯 DOM 编号，功能不中断。

### 11.2 客户端注册表：投影与 DOM 合并

- `collectDomFormulas` 只扫描已 settle 的助手行（`[data-chat-flow-kind="assistant"|"assistant-step"]`，带 `data-chat-node-key`/`data-chat-turn`），按轮次内文档顺序编号。
- 排除集 `FORMULA_EXCLUDE_SELECTOR` 覆盖 `[data-variant="think"]`、`[data-chat-group-part="reasoning"]`、`[data-chat-flow-kind="tool"]` 与插件自己的 `.dshAnnoQuoteBlock`/`.dshAnnoTip`/`.dshAnnoReader`。**不排除 `[data-step-process]` 容器本身**：折叠布局中若中间步骤正文落在其中，它仍是 Host 统计的助手正文；思考链与工具输出由上述精确选择器单独排除。DSH 0.2.2 实测把助手回复渲染为 `groupPart="response"` 的独立行（不在 `[data-step-process]` 内），该规则保证两种布局下编号口径一致。
- `buildFormulaMap` 合并 Host 投影与 DOM：投影提供全量 `seq`/`lead`（未加载轮次也能解析），DOM 提供实时 `element`、`messageKey` 与当前渲染 TeX；同 id 以 DOM TeX 为准，投影 `seq`/`lead` 保留。
- 角标：`decorateRowFormulas` 给 `.katex-display` 写入 `data-dsh-anno-formula-id`、`dshAnnoFormulaHost` 与可逆 `sup.dshAnnoFormulaTag`；所有行间公式的 `.dshAnnoDisplayTags` 角标组均统一固定在公式容器左上角内部（`left: 0; top: 0;`），视觉位置完全一致，天然避开右侧 `\tag{}` 编号且不会被宿主 `.katex-display { overflow-y: hidden }` 裁切（检测到 `.katex-tag`/`.tag` 时仍为容器标记 `has-katex-tag` 并保持左上角 `top: 0; left: 0; right: auto;`）。流式行跳过，settle 后补齐。

### 11.3 悬停、跳转与 Reader（方案 C）

- **悬停**：`mouseover` 委托识别正文胶囊、源角标与输入框 chip；驻留 350ms 后打开 `.dshAnnoTip.is-formula`，去除重复的 `公式 Fn-m · 第 N 轮` 标题行：当存在 `lead` 上下文时按用户偏好（`readHoverContextLimit()`，默认 180 字）经 `truncateMathSafe` 安全裁剪后渲染紧凑 `.dshAnnoTipLead` 块（支持行内公式/Markdown 紧凑渲染），无 `lead` 时不渲染空头部容器；下方紧接正文用宿主官方 Markdown/KaTeX 渲染 `$$…$$`，渲染失败降级为纯 TeX；提前移出、点击、滚动、`Esc` 或切换到另一条都会取消/关闭，指针进入浮窗本身保持打开。
- **左键跳转**：先关闭预览。`createFormulaJump` 优先找实时 `[data-dsh-anno-formula-id]`：可见则 `scrollIntoView` + 1.4s 闪烁；若目标无盒（折叠的 `[data-step-process-body]` 或 `[data-turn-process-hidden]` 行），先点击其 disclosure（步骤组 `button[aria-expanded="false"]` 或 `button[data-turn-process="N"]`），每 300ms 重试、最多 8 轮，再落位闪烁；目标尚未挂载时用投影 `seq` 调 `loadThrough(seq)` 分页，装饰后落位。展开只点一次，已展开的 header 不会被切换关闭。
- **右键 Reader**：`formulaReaderItem` 生成围栏 TeX 锚点（`kind: math`、`formula: true`）交给 Reader，未加载轮次用投影 TeX 兜底；与批注条目共用 `Esc`、显式关闭按钮与再次右键关闭的契约。
- **反向入口**：源角标左键跳到最近一次在输入框中引用该公式的位置；右键直接打开 Reader。

### 11.4 输入框 `!` 补全与发送 codec

- `!` 补全候选在批注之后追加公式：`f`/`f3`/`f3-2` 等 ID 前缀只按公式编号严格匹配（`f3` 中 `F3-*` 先于 `F30-*`），普通关键词才按 id、轮次、`lead` 与 TeX 模糊匹配；插入后成为原生化 chip（`data-composer-chip="annotate"`），与追问引用共用插入、去重与删除链路。公式候选在浮层内另外渲染行间公式预览（见 11.5）。
- 发送时 codec 只写回 `!Fn-m!` 原文，不展开 TeX；未知或失效 id 保持字面文本，不生成死链。

### 11.5 `!` / `!F` 补全中的行间公式与原生输入芯片

- **输入栏保持原生短芯片**：`[data-composer-chip="annotate"]` 内不挂载任何插件容器，也不写 `data-dsh-anno-formula-chip`；`createChipDock(host, lifetime, removeOccurrence)` 只负责按 `occurrenceId` 定位 body 级 `×` 按钮，并通过外层属性 `data-dsh-anno-chip-kind="formula"`（在 `refreshChipDock` 与 `stripTitles` 中同步，零触碰宿主 React Portal 子树）配合 CSS 隐藏默认会话 SVG 图标、用 `::before` 展示 `∑` 数学符号与公式青蓝色（`var(--dshAnnoFormula)`），以区分普通批注芯片。芯片编号从原生文本以 `/(F\d+-\d+|N?\d+-\d+)/` 解析（修复旧实现不认 `F` 前缀的问题），公式芯片删除按钮的 `aria-label` 为「移除这条公式引用」。
- **浮层内行间公式**：候选 `kind === 'formula'` 且 `item.tex` 非空时，左侧第 1 列仍是 `span.dshAnnoBangPickerToken`（`!Fn-m!`），第 2 列渲染 `div.dshAnnoBangPickerFormula[data-dsh-anno-picker-formula="1"]`，通过宿主官方 Markdown/KaTeX 调用 `markdownMount(el, '$$\n' + tex + '\n$$', {variant: 'compact'})`；返回 `false` 或渲染器缺失时降级为纯文本 label，仍可辨认。含公式候选的弹窗加 `.has-formula`，宽度放宽到 `420px`（仍受 `calc(100vw - 16px)` 约束）。
- **提示行**：`candidate.inDraft` 时显示 `✓ 已在草稿中`（有 `lead` 时拼接 ` · lead`），否则显示 `item.lead`，都没有时显示「行间公式」。
- **版式与横向滚动**：`.dshAnnoBangPickerFormula` 左对齐、`min-width: 0`、`overflow-x: auto`、`overflow-y: hidden`、`scrollbar-width: thin`，超长公式出现 4px 细滚动条（`::-webkit-scrollbar-thumb` 取公式主题色 35% 混合）；同时用 `!important` 消除 KaTeX `.katex-display` 的居中/外边距（`margin/padding: 0`、`text-align: left`）并令 `.katex`/`.katex-html` 左对齐，公式贴左且无左侧多余 margin。该滚动条区域不拦截 `mousedown` 默认行为，且拖动期间的 `focusout` 不关闭浮层；其余区域继续 `preventDefault` 以保住输入框焦点与光标。
- **零闪烁的行复用与锚点锁定**：候选行以 `kind:token:inDraft:tex|label` 为 key 缓存在 `rowCache`，`show(context)` 优先复用命中行的现成 DOM 节点（已渲染的 KaTeX 子树原地保留，不重新 `markdownMount`）；本次不再出现的旧缓存行才 `markdownUnmount` 并移出缓存，`close()`/`dispose()` 统一卸载全部剩余公式根。行监听器每行只绑定一次，复用时更新 `entry.candidate`/`entry.index`，不重复挂载事件。`update()` 在 `popup && sameTrigger(displayed, context)` 时直接返回，`input`/`selectionchange`/`keyup` 的重复刷新不会销毁重建 DOM。浮窗首次打开时记录 `anchorRect` 与 `anchorOrigin`（会话、编辑器、`!` 起点），同一触发周期只增长 query 不再重测光标，因此 `left` 不随输入右跳；只有新 `!`、`scroll` 或 `resize` 才重新测量并在 `close()` 时清空锚点。键盘 ↑/↓、Enter/Tab 插入与鼠标悬停/左键选中行为不变。

## 12. 已知边界

- **非公式定界符不进入复制结果**：正文选中粗体/斜体/删除线/行内代码/链接/标题/列表/引用时只输出纯文本；代码不再包裹围栏、语言或容器前缀，与批注 quote 共用同一投影，属于产品设计决策。
- **公式局部复制仅限行间公式**：行内公式保持原子（拖选一个字符即复制整式），只有 `.katex-display` 的部分拖选才输出局部可见文本。
- **工具条手势**：左拖选区由宿主 Quote text 消费；插件菜单在有效助手选区的右键上出现。无选区、跨消息或非助手正文的右键不接管，保持浏览器默认菜单。官方 interaction registry 缺失时回退为拖选后的插件自有工具条。
- **公式局部复制的映射边界**：宿主使用 KaTeX 0.18 系（编号元素为 `.katex-tag`，旧版为 `.tag`，两者都跳过）。只支持能由有限字形表核对的命令与结构（常见希腊字母、运算符、上下标、分式、根式、`aligned`/`cases`/矩阵等）；`array`/`alignedat`/`alignat`（列格式未保留）、未知命令、或 DOM 字形与 TeX 叶节点不匹配时，不猜测局部源码：复制完整公式并由复制入口弹出「已复制完整公式」提示。`\tag{}` 编号不属于数学子式，局部复制不包含它；完整公式复制仍保留 `\tag{}` 源码。该能力不是完整 LaTeX 引擎，不承诺任意 KaTeX 公式都可局部映射。
- **原生交互控件优先导致的渲染降级**：包含原生按钮、`[role="button"]`、气泡内 extraBlocks 交互按钮或 `@` 会话引用卡片（`[data-ref-chip]`）的用户消息，为优先保障宿主原生控件，不进行 Markdown 与引用块富文本接管；此类消息保持宿主原生纯文本气泡展示。附件列表（attachments，位于 bubble 外部）与气泡内 extraBlocks 在真实环境下的共存排版尚未经过全面端到端验证。
- **历史畸形围栏处理范围**：`normalizeLegacyFences` 仅针对列表标记与代码围栏同行的畸形进行规范化，引用块同行的历史畸形不在规范化范围内。
- **未识别编号呈现**：手打的未识别 token 或尚未从持久层读取完毕的编号，按字面纯文本呈现，不会生成引用块；待数据加载或更新触发签名变更后，通过自愈周期平滑升级为引用块。
- **渲染器依赖宿主环境**：公式（KaTeX）与代码块高亮（Shiki）依赖宿主 `@deepseek-ai/dsh-client-ui-primitives` 模块。在缺少该模块的环境中，插件自动降级为保留换行的纯文本容器（`.dshAnnoRichFallback`）。
- **自愈延迟**：宿主完全重渲染或重挂 bubble 后的自愈依赖 900ms 的周期 `tick`，最长自愈延迟在 ≤1 个 tick 周期内。
- **comment 只能在发送后回填**：宿主没有发送前拦截/提交钩子。pending 不显示 comment（侧栏只列编号与原文，hover 显示「待发送」），发送前写的文字不会进入记录；回填依赖用户消息节点进入 snapshot。
- **删除/重排依赖整份草稿重写**：`setDraft` 会让光标落到末尾，并把 chip 当普通引用重建；宿主可能把引用节点降级为纯文本，无法保留自定义格式。
- **不兼容旧编号**：只识别 canonical 编号，旧 `tNcM`/纯数字编号记录被 `load` 过滤，没有迁移；旧「批注 block」草稿也不再清理。
- **已发送追问无删除/编辑**：侧栏没有入口，双击下划线也不删除（只提示）；重新引用只能手打旧编号，生成当前轮新记录，旧记录与其编号保持不变。
- **笔记复制是快照**：手打 `!Nn-m!` 时按当时的 anchor 与正文创建独立 question 副本；之后编辑原笔记不会更新已复制的追问，反之亦然。
- **快捷键可能静默缺失**：注册被宿主拒绝时只 `console.warn` 一次，需用户到「设置 → 快捷键」改绑；Web·Linux 与可选 `dsh-experimental-inspector` 冲突时该平台无默认键。
- **reader 只读已加载 snapshot**：未加载分页或已删除来源显示不可用；异步 Shiki 重建只覆盖当前 source。
- **测试边界**：fixture 是合成 host（严格 fake ctx 与最小宿主服务桩、静态白名单 server），不能证明真实 Lexical/IME/光标、真实多插件 owner 仲裁、分页/折叠、RPC、模型响应或生产 profile 安装；不是 `3080` 的端到端验收。

## 13. 安全验证约束

本轮仅在工作区的合成 fixture 与隔离宿主中验证。静态 server 不是 DSH server，没有生产鉴权或真实 session；CSP 禁止连接网络。官方 shell 在共享模块创建入口被预期截断。严格 fake input 验证 TokenSpan 的必填字段、边界与 draftRev。

不读取生产 profile，不运行旧 GUI 脚本，不对 `3080` 真实会话写入，不安装/切换全局插件。截图、缓存、profile 均是被忽略的本地测试产物，不进入提交。
