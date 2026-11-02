# dsh-annotate 重构设计 · v0.16.7

本文件描述当前实现，替代旧版本逐节叠加的设计稿；操作说明见 [README](<README.md>)，验证状态见 [SUMMARY](<SUMMARY.md>)。

## 1. 边界与模块

零新增构建依赖。[构建脚本](<scripts/build.mjs>) 按固定顺序拼接源码，输出与原模块 loader 兼容的 [浏览器 bundle](<lib/client.js>)。`--check` 比较生成结果，防止源码与产物漂移。

| 模块 | 职责 |
|---|---|
| [core](<src/core.js>) | 类型与编号、store 与重排、引用块格式、snapshot 用户消息关联 |
| [styles](<src/styles.js>) | 插件自己的细边框/标记/浮层/chip × 样式 |
| [selection](<src/selection.js>) | canonical 文本投影、DOM→Markdown、TeX 原子与代码围栏、锚点 |
| [decorations](<src/decorations.js>) | 定位、重叠聚类、两类并存、标记拆装与用户消息引用 |
| [reader](<src/reader.js>) | snapshot 正文、官方 Markdown、窗口与资源生命周期 |
| [app](<src/app.js>) | 选择动作、侧栏、草稿 chip、发送/回填、历史、跳转、快捷键 |
| [client](<src/client.js>) | loader 导出与 apply/dispose 接线 |

宿主半侧 [入口](<index.mjs>) 仅注册静态引用提示词，不把私人笔记上传或写入宿主会话。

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
- 其他键：reader 窗口位置 `dsh-annotate/v2/reader-positions`，fork 切点 `dsh-annotate/v1/fork-cuts`。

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

两种格式都以换行结束，用户在输入框写的文字自然成为下一行，即该追问的 comment。

`extractSentComment(messageText, item)`：

1. 先按 `annotationRowText(item)` 原样定位；命中则从行尾之后解析。
2. 否则宽容回退 `locateLooseRow`：找 `!id!` token，再在其后 4000 字符内用**空白归一化**的 quote 模式匹配；跳过空白、可选的 `”`、长度 <200 的 `（…）` 历史段，返回 comment 起点。
3. `commentAfter` 从起点截取，终止于 `/ {2,}(?=\n|$)/`（行尾两个以上连续空格）、下一个 `/!\d+-\d+!/` 或消息末尾；终止空格不计入，结果 `trim()`。
4. 笔记、找不到引用块或空消息返回 `''`。

`parseSentComments(messageText, items)` 只收集非空 comment，返回 `{id: comment}`，调用方用真值判断。

## 5. 选择、复制与锚点

投影包含 prose/code 文本节点，公式作为一个原子：从 KaTeX MathML 的 TeX annotation 取整式，行内加 `$`，独立公式为 `$$\n…\n$$`；不从屏幕拼接上下标碎字，也不重复计入隐藏 MathML。`<pre>` 只遍历 `code` 内容，不收集复制按钮/语言工具栏。canonical 文本折叠空白，`map` 记录 canonical 下标 → raw 偏移；DOM 结束边界视为排他，取 lower bound。

`resolveInMap` 用 `exact || quote` 的全部命中，按「前缀/后缀上下文不符数 → 与 `offset` 距离」排序；并列或既错位又错上下文时返回 `null`，宁可失败也不跳到另一处相同文字。

`anchorFromRange` 产出 `quote`（复制/发送）与 `exact`（canonical 切片）：

- 未选中代码时裁掉首尾空白；`kind` 为 math / code / text；`prefix`/`suffix` 各取 30 个 canonical 字符；`offset` 为 canonical 起点。

**DOM→Markdown 规则**（`selectionContent`，与 canonical 偏移无关）：

- 行内：`<strong>/<b>`→`**`，`<em>/<i>`→`*`，`<del>/<s>/<strike>`→`~~`，行内 `<code>`→反引号（数量=内容最长连续反引号+1，最少 1；code 内为字面量），`<a href>`→`[文字](href)`。标记来自选区祖先，按外层→内层嵌套；相同包装的相邻片段合并，避免 `**a****b**`；只选中半句也补全成对标记。
- 块级前缀按外层→内层拼接：每层 `blockquote` 加 `> `，最近 `li` 加 `- `（父节点为 `ol` 时 `1. `），最近 `h1-h6` 加 `#`×level 加空格。
- 块之间空行分隔；同一父列表的相邻紧排 `li` 用单换行。`<br>` 造成的文本间隙输出换行。
- 代码块复制选中部分时按原文逐字保留，围栏长度 `max(3, 内容最长反引号+1)`；语言依次取 `code.language-*`/`lang-*`、`pre[data-language|data-lang]`、官方 banner 的 infostring，取不到则省略。
- 独立公式自成一个块（带块前缀），局部选中仍输出整式；行内公式保持原子。
- `exact` 始终是 `map.raw` 的切片，不添加围栏/标记；reader 高亮与定位用它。

`copy` 捕获监听只接管同一条助手消息内的选区、或完全位于单个 `[data-dsh-anno-reader-source]` 内的选区；`input/textarea/[contenteditable]` 保持宿主默认。它把 `anchor.quote` 写入 `text/plain` 并阻止宿主默认处理。工具条「复制」走 `navigator.clipboard.writeText(anchor.quote)`，失败提示改用 `Ctrl/Cmd+C`。两条路径（快捷键事件 / Clipboard API）证明力不同，不能互相替代。

## 6. 装饰与聚类

`decorateRow` 先拆掉旧标记，再在同一 canonical map 上解析该行记录；同一段可能同时有 note 与 question，二者**分别**聚类并各选一个可见版本：

- 每个类型内按起点排序，重叠区间并入同一 cluster；cluster 内按 `createdAt` 降序、`c` 降序，默认取最新，用户可用 `clusterPicks` 切换。
- cluster key 为 `rowKey + '|' + 排序后的 id 列表`；`clusterMembers` / `clusterOfAnno` 供右键历史列表与跳转使用。
- 文本节点按边界切分并包一层 `span.dshAnnoMark`；KaTeX 原子不拆内部节点，只加类与右上角 `sup` 标签；display 公式的标签放进外层 `.dshAnnoDisplayTags`，避免被 `overflow-y:hidden` 裁切。
- 行 stamp 由 decorate epoch、picksVersion、store.version、记录数、node key、文本摘要组成；未变化的行直接跳过，减少浮窗引发的重建闪烁。
- 用户消息里的 `!n-m!` 只对存在的 question 记录转成 span（`data-dsh-anno-user-tag`）；回复与用户消息的 span 都可由 `unwrap*` 还原为纯文本，供 dispose 使用。

跳转：编号标签 → `jumpTo`，找不到时就地展开步骤、点「加载更早」、滚到顶等最多 8 次重试，仍失败则 toast 出 `locationText`。原文上标左键跳最近的消息引用；没有消息引用时，笔记打开编辑，追问提示「在输入框输入 !n-m!」。右键上标/下划线按 cluster 打开历史列表（可切换、可删除未发送与笔记）；右键消息引用、草稿 chip 打开 reader。悬停标记只显示该记录自己的文字（笔记正文或已发送追问的 comment），不重复整条用户消息。

悬停浮窗按标注范围合并：一条标注被行内代码/链接/公式/强调拆成多段 `span.dshAnnoMark` 时，浮窗身份取 `data-dsh-anno-cluster`（缺失时取 tags），只创建一个浮窗，位置在全部段落的包围盒上方居中；指针在同一 key 的各段间移动只取消隐藏计时器，不重建、不闪烁；上方放不下翻到下方；横向钳在视口内，纵向避开 `[data-composer-seat]`。下划线本身仍按段绘制，不合并 DOM。

双击下划线删除：候选为该处 note 与未发送 question；优先删除 `data-dsh-anno-id` 指向的可见记录，唯一候选时直接删除；多个候选且可见记录不在其中时 toast「该处有多个批注，请在侧栏删除」；只有已发送 question 时 toast「已发送追问不能双击删除」，不删除任何记录。删除复用 `deleteAnno`，编号与草稿 token 一并重排。

reply tag 自愈：宿主在回答 settle 时用 memo 重提交 Markdown 子树，可能把已渲染的 `span.dshAnnoReplyTag` 冲掉，且不留下被判定为外部变更的 mutation。为此增加四层兜底：

- `mergeSplitTokens` 只在同一父级的相邻文本节点之间、且确有 `!n-m!` 真正跨节点时才合并这些节点（渲染文本不变）；不跨内联元素边界合并。
- `decorateAll` 的跳过判定加入 `hasUntaggedReply()`：行内仍有已知追问的字面 token、却没有对应 reply span 时，即使 stamp 相同也强制重装饰。
- `tick`（900ms）调用 `maintainAssistantRows()`，只检查最近 3 个助手行；settle 转变、digest 变化（`data-dsh-anno-digest` 与当前 `textDigest(textContent)` 比较）或仍有无标签 token 时，丢弃 stamp 并调度一次重装饰。
- 每 5 个 tick（约 4.5s）无条件 `scheduleDecorate()` 作为安全网；`data-dsh-anno-stamp` 继续承担普通去抖，digest 让周期检查不必解析 stamp 字符串。

未覆盖：token 被拆到不同内联元素（如 `<strong>!2</strong>-1!`）时，相邻文本节点合并不了，可能仍需刷新页面。

提示气泡：`toast(message, anchorEl, anchorRect)` 在带触发元素时贴在其旁边——优先上方，其次下方，要求完整在视口内且与 `[data-composer-seat]` 不相交；两侧都被挡住时停在输入框上方；横向以锚点中点居中并钳在视口内。滚动、resize、tick 都会重新定位；`pointer-events:none`，不拦截下层标记的 hover/点击。无锚点的通用提示仍底部居中，底边取 `min(innerHeight-96, composer.top-12)`，最后再强制不遮输入框。气泡 2600ms 后自动消失；调用方可在元素被移除后传 `anchorRect` 固定位置（如删除 chip 的提示）。

## 7. 输入框契约

输入框通过公开快照操作：`shell.state.getSnapshot()` 返回 `{draft, occurrences, draftRev, phase}`。`draft` 是剪贴板文本，`occurrences[i]` 形如 `{source, ref, offset, length, occurrenceId?}`；一个 chip 在 detect 坐标里只占 **1** 个单位。

- **识别 chip**：`scanChips` 扫描草稿里的 `!n-m!` 与 `!Nn-m!`，冻结阶段直接返回。`span` 由 `draftSpanToDetect` 计算：起点前每个 occurrence 按 `length-1` 累加位移。question 在该位置还没有自己的 occurrence 时调用 `shell.insertReference({source:'annotate', ref, label:id, appearance:'session', clipboardText:'!id!'}, span)`，并检查返回 `true`；失败重试 3 次后留下纯文本，成功后再扫一遍以消费批量展开的剩余 token。note 走 `copyNoteReference`：`copyNoteToCurrentTurn` 按同一 anchor 新建当前提问轮 question（发送重试期间用 `noteCodecCopies` 复用，避免重复副本），把 `!Nn-m!` 换成新 question 的 chip，并把笔记正文插到 chip 后作为 comment；原笔记记录不变。
- **批量表达式**：`!all!`（全部 pending）、`!n-*!`（该提问轮全部追问）、`!n-[1,3]!` / `!n-[1-3]!` 先解析成 id 列表，再把整个表达式替换为空格分隔的 `!id!`，通过 `sessions.scope(sid).bail('slash/input-insert-text', {text, span})` 执行并要求返回 `true`；随后由普通扫描转 chip。
- **引用入口**：侧栏不提供「引用」动作；重新引用已发送追问只能手打旧编号，引用笔记只能手打 `!Nn-m!`。
- **chip ×**：Lexical 持有 contenteditable，按钮不进入编辑器。一个 `body` 级 fixed 层按 chip 的 `getBoundingClientRect()` 放置小圆按钮，key 优先用 `occurrence.occurrenceId`；只有按钮接收指针事件，因此不打断光标与撤销。输入、滚动、resize、tick 都会重排；冻结阶段、无 chip、chip 不在可视/输入框区域或 `elementFromPoint` 命不中时隐藏。
- **删除**：`deleteAnno(id)` 是侧栏 ×、双击下划线与右键历史列表共用的入口。记录不存在时只移除草稿 token；已发送追问只移除草稿引用、保留记录并 toast；其余先 `store.remove(id)`，再**一次** `setDraft`：删掉该 token（保留其它已输入文字，可选丢弃一个多余分隔空格），用返回的映射改写其它 token，然后重建 chip 并 `decorateAll`。因此删除/重排不是原子的多 chip 编辑：光标会落到末尾，宿主可能把相邻引用节点重建为纯文本；冻结阶段跳过改写。
- **发送**：`inputTriggers.registerSource({trigger:'@', name:'annotate', ...})` 提供 `clipboardText` 与 `serialize`。`serializeAnnotation(ref)`：未发送 question 直接序列化；已发送 question 先 `requoteToCurrentTurn(ref)` 生成当前提问轮副本再用**新编号**序列化；若 codec 收到的 ref 是 note（扫描前发送的兜底），先 `noteCodecCopy(note)` 生成或复用当前提问轮副本，再输出 `' ' + annotationRowText(copy) + 笔记正文 + '\n'`，笔记正文因此成为 comment。question 的返回值为 `' ' + annotationRowText(item)`。
- **旧编号**：`requoteToCurrentTurn(id)` 用 `lastTurn()+1` 分配新编号、深拷贝 anchor、`previousTags = [旧id, ...旧 previousTags]`；若已存在 pending 副本（`previousTags[0]` 相同）则复用，保证一次发送只建一个副本。该副本只用于 codec 输出，不插入草稿；草稿里手打的仍是旧编号 token。
- **发送回执**：`tick` 观察到提问轮增加后，检查最近至多 4 条用户消息的文本与 `data-dsh-anno-user-tag` span，命中 pending id 即 `markSent`。comment 回填只读 snapshot 中用户节点的原始 text blocks（装饰后的 DOM 已不可还原），节点未到齐时最多重试 4 次、间隔 600ms；取到后用 `extractSentComment` 写 `note`，再刷新 hover、用户标记与 chip 层。

发送前 pending 不写 `note`：侧栏只显示编号与原文，hover 只显示「待发送」。

## 8. 侧栏、快捷键与会话生命周期

**侧栏**：`sidebarRightTabs.register({id:'dsh-annotate/history', kind:'dsh-annotate-history', priority:'extension', title, guide})` 声明 tab 类型，`slots.register` 注入 `sidebar.right.pane.tab` 的 React 组件。

- `当前轮次` = 全部 pending 追问 + `turn === lastTurn()` 的笔记；按升序展示，先「本轮笔记 · 第 N 轮」，后「待发送追问」。
- `全部追问历史` = 已发送追问，按提问轮升序（小轮在上）；`全部笔记` = 全部笔记，按来源回复轮升序。组内按 `c` 升序。
- 折叠状态按 tab+turn 记在一个 map 里；切换 tab 保留，切换会话重置到 `当前轮次`。
- 条目：编号标签跳原文；笔记有编辑与删除，未发送追问有删除，已发送追问两者都没有；显示原文摘录与（仅 notes/已发送）comment、待发送标记、时间、重叠批注编号。条目右键直接 `toggleReader` 预览原文（container 为侧栏、`posKey: 'side:' + id`），**没有右键菜单**；重新引用已发送追问只能手打旧编号。

**快捷键**：`ctx.inject(['shortcuts'])` 动态注入后注册 `{id:'dsh-annotate.history', label, aliases:['annotations','批注'], regions:['page','editable','terminal'], modals:[], defaults, resolve}`。只注册一次；被宿主拒绝（保留键/冲突/不支持）时 `console.warn` 一次并静默继续，插件其他功能不受影响。`resolve` 用 `sidebarRight.commandTarget(target)` 取目标，取不到返回 `blocked('当前会话不可用')`，否则 `handled` 并 `openTabFromTarget(kind, target)`。默认键：

| 平台 | 默认 |
|---|---|
| `desktop:macos` / `desktop:windows` / `desktop:linux` | `{code:'KeyA', modifiers:['primary','alt','shift']}` |
| `web:macos` / `web:windows` | 同上 |
| `web:linux` | `{code:'Period', modifiers:['primary','shift']}` |

Web·Linux 只接受 `Ctrl+/`、`Ctrl+Shift+,`、`Ctrl+Shift+.`，且 `Ctrl+/` 是宿主自己的 `shortcuts.open`；`Ctrl+Alt+A` 与宿主 session.archive/保留规则冲突。可选实验包 `dsh-experimental-inspector` 若占用 `Ctrl+Shift+.`，该平台将没有默认键，只能由用户在 **设置 → 快捷键** 改绑。

**会话生命周期**：会话 id 优先取 `[data-conversation-session]`，退回 `uiSession` adapter 快照，再退回 `dsh.sessions.current`。变化时清空 cluster、`store.load`、记录 `lastTurn()`，并把已属于旧提问轮的 pending 迁到 `lastTurn()+1`，然后重绘。900ms `tick` + MutationObserver 负责会话切换、新轮次与 fork 探测。

**fork**：包装 `sessions.fork` 记录 `{parentId, cutTurn}` 到 `dsh-annotate/v1/fork-cuts`；子会话首次绑定后继承 `turn <= cutTurn` 的记录（标记 `inheritedFrom`），subagent 子会话不算 fork。切点由 `patchFork` 在 fork 发起时写入，避免绑定过晚丢记录。

## 9. Reader 的数据与生命周期

`createAnnotationReader({ctx, React, require})` 返回 `show/toggle/hide/dispose`。由公开 `uiConversation.binding(sid).target('chat').getSnapshot()` 获取 source key 与来源轮节点：

1. 仅接受助手节点、settled 正文 `kind:'text'` blocks；排除 reasoning、user 与 running。
2. 必须包含被引用的原 source key；原文未加载/删除时显示不可用，不从旧 DOM 文本猜测 Markdown。
3. 共享官方 React、`react-dom/client.createRoot` 与 `MarkdownText`；原始 Markdown 作为 props 原样传入，KaTeX/code 由官方实现处理。
4. 在独立 source wrapper 内使用相同 canonical map 定位（`exact`），并以 CSS Highlight 绘制主题业务蓝的虚线下划线（`text-decoration-color:var(--dsw-alias-state-business-primary,#5686fe)`；浅色 #7aaaff / 深色 #4176e6；`1.5px`、`text-underline-offset:2px`），无背景填充；不往官方 React 树中塞 `<mark>`。原文标记、上标、引用 tag 等其他强调色仍用插件 accent 色，未改。
5. 真实 Shiki 会异步替换文本 DOM。仅观察当前 source 的文本/子树变化，rAF 去抖重建 Range，不反复抢滚动位置。

几何与定位：

- 宽度上限 640px，并受容器/视口限制：`min(640, 视口宽-16, 容器宽-16)`；高度上限 `min(30vh, 可用空间)`（原半屏的 3/5）。
- **正文模式**（无 `container`）：边界为视口内缩 8px；真实高度已知后，围绕锚点按「右→左→下→上」选第一个完整落在视口内、且不与 `[data-composer-seat]` 相交的位置；全不 fit 时钳到输入框上方安全区（`seat.top-8`），必要时缩小高度。拖动、重开、resize 都经同一布局函数，因此强制不遮输入框。
- **侧栏模式**（`container` 为侧栏面板）：边界为面板内缩 8px，不读输入框；水平居中（拖动或记住位置后保留左边缘），垂直优先条目下方 8px，放不下翻到条目上方，再不行钳在面板内；高度上限 `min(30vh, 面板高-16)`。
- 位置按 `[sessionId, posKey]` 存在 `dsh-annotate/v2/reader-positions`（正文 `doc:id`，侧栏 `side:id`）。首次自动定位；记住的位置在重开时沿用并重新钳制；侧栏未拖动时 resize 保持水平居中，拖动后与正文一样保持左边缘。
- 移出不关闭；Esc、再次右键同一来源、浮窗内右键关闭。hide/dispose 必须 unmount React root、移除键盘/resize/drag listener、disconnect 局部 observer、cancel rAF，并清除 CSS Highlight；dispose 同时释放样式。

## 10. 已知边界

- **comment 只能在发送后回填**：宿主没有发送前拦截/提交钩子。pending 不显示 comment（侧栏只列编号与原文，hover 显示「待发送」），发送前写的文字不会进入记录；回填依赖用户消息节点进入 snapshot，最坏情况重试后仍为空。
- **删除/重排依赖整份草稿重写**：`setDraft` 会让光标落到末尾，并把 chip 当普通引用重建；宿主可能把引用节点降级为纯文本，无法保留自定义格式。冻结阶段（`adjudicating`/`submitting`/`sending`）跳过草稿改写，此时从侧栏或双击下划线删除记录可能留下不再成 chip 的纯文本 token。
- **不兼容旧编号**：只识别 canonical 编号，旧 `tNcM`/纯数字编号记录被 `load` 过滤，没有迁移；旧「批注 block」草稿也不再清理。canonical 编号的旧记录按新规则读取。
- **已发送追问无删除/编辑**：侧栏没有入口，双击下划线也不删除（只提示）；重新引用只能手打旧编号，生成当前轮新记录，旧记录与其编号保持不变。
- **笔记复制是快照**：手打 `!Nn-m!` 时按当时的 anchor 与正文创建独立 question 副本；之后编辑原笔记不会更新已复制的追问，反之亦然。
- **快捷键可能静默缺失**：注册被宿主拒绝时只 `console.warn` 一次，需用户到「设置 → 快捷键」改绑；Web·Linux 与可选 `dsh-experimental-inspector` 冲突时该平台无默认键。
- **侧栏/快捷键依赖宿主公开服务**：没有 `sidebarRightTabs` / `sidebarRight` / `slots` 或 `shortcuts` 时，对应入口不存在，其余功能继续工作。
- **reader 只读已加载 snapshot**：未加载分页或已删除来源显示不可用；异步 Shiki 重建只覆盖当前 source。
- **测试边界**：fixture 是合成 host（严格 fake ctx 与最小宿主服务桩、静态白名单 server），不能证明真实 Lexical/IME/光标、真实多插件 owner 仲裁、分页/折叠、RPC、模型响应或生产 profile 安装；不是 `3080` 的端到端验收。

## 11. 安全验证约束

本轮仅在工作区的合成 fixture 中加载官方共享模块。静态 server 不是 DSH server，没有生产鉴权或真实 session；CSP 禁止连接网络，fetch/XHR/WebSocket/EventSource 额外拒绝并记录。官方 shell 在共享模块创建入口被预期 `FixtureStop` 截断，其余异常与该预期停止分别记账。

严格 fake input 验证 TokenSpan 的必填字段、边界与 draftRev；缺 span、过期版本必须拒绝。但它不是 Lexical，本轮不能据此断言真实 composer 的光标、IME、撤销和生命周期全部正确。

不读取生产 profile，不运行旧 GUI 脚本，不对 `3080` 真实会话写入，不安装/切换全局插件。截图、缓存、profile 均是被忽略的本地测试产物，不应进入提交。
