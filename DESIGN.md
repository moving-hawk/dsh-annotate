# dsh-annotate 重构设计 · v0.17.3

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
| [rich](<src/rich.js>) | 官方 MarkdownText 挂载、换行保持、按需判定、ErrorBoundary、渲染器缓存 |
| [userrich](<src/userrich.js>) | 用户气泡富渲染状态机、原生控件守卫、DOM 容器契约与自愈 |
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
2. 否则宽容回退 `locateLooseRow`：以指定 `!id!` token 所在位置严格锚定为前缀（不向后跨越同 id 后续引用），在紧邻的 4000 字符内用**空白归一化**的 quote 模式匹配；跳过空白、可选的 `”`、长度 <200 的 `（…）` 历史段，返回 comment 起点；未匹配则返回 -1。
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
- 代码块（局部片段或整块代码）由 `codeBlockContent` 统一处理：输出逐字纯文本，不再添加三个反引号代码围栏与语言标记；若代码位于列表项或引用块内，首行保留完整容器前缀（如 `> 1. `），续行按容器规则续接（`blockquote` 每行前缀 `> `，有序列表项续行缩进 3 格 `   `，无序列表项缩进 2 格 `  `），以维持合法的 Markdown 块级嵌套结构。批注引用（`anchor.quote`）与剪贴板复制共用该投影，因此复制代码同样是无围栏纯文本。
- 独立公式自成一个块（带块前缀），局部选中仍输出整式；行内公式保持原子。
- `exact` 始终是 `map.raw` 的切片，不添加围栏/标记；reader 高亮与定位用它。

## 6. 装饰与聚类

装饰器维护文本节点与 mark 的映射，处理单条与重叠选区。

- 同一选区同时有笔记与追问时，笔记用背景色/边框，追问用虚线/高亮；避免后者覆盖前者。
- 连续文本内的标记按整块范围聚类；跨内联元素的标记（如粗体/公式切割）在展示时合并为同一交互 cluster，hover 浮窗按 cluster 包围盒居中。
- 点击与右键事件由祖先委托捕获，派发至目标 item。

## 7. Reader 原文阅读浮窗

- 原文预览复用宿主 `MarkdownText`，仅挂载当前会话 snapshot 中对应的助手文本块。
- 预览窗口根据宿主布局与输入框高度进行自适应避让，优先在视口空闲区域展开。
- 支持拖动定位并按会话及来源记忆位置，重开时自动恢复并钳制在可视面板内。
- 按 `Esc`、再次右键相同条目或在浮窗内右键即可关闭。

## 8. 草稿集成与 Codec

- 追问创建只打标记，不修改草稿。
- 输入框支持手打 `!n-m!` 单条或批量语法（`!all!`、`!2-*!`、`!2-[1,3]!`、`!2-[1-3]!`），由 input adapter 扫描并转换为 chip 节点。
- 笔记索引 `!Nn-m!` 在输入框解析为当前轮追问副本，原笔记内容自动作为 comment 填入。
- 删除未发送追问时，组内编号与草稿中的 token 同步重排。

## 9. 快捷键

- `dsh-annotate.history` 注册为全局动作，提供同键开关（Toggle）逻辑。
- 平台键位映射：macOS 为 `Cmd+Alt+Shift+A`，Windows/Linux 桌面为 `Ctrl+Alt+Shift+A`，Web·Linux 为 `Ctrl+Shift+.`。
- 与其他扩展（如 `dsh-experimental-inspector`）发生默认键冲突时需提示用户手动改绑。

## 10. 用户消息与富文本渲染

宿主对已发送用户消息（`[data-chat-flow-kind="user"]`）通过 `conversation.user.text` 工厂 slot 渲染为纯文本节点（`primitives.UserMessageBubble`），且不带独立 wrapper span。本节描述插件将用户消息、侧栏及浮窗按 Markdown 渲染的设计契约与生命周期。

### 10.1 为什么采用 DOM 后处理而不是替换 Factory
宿主对 factory slot 采用严格的排他性注册策略：`slots.registerFactory` 对已被宿主注册的同名 slot 抛出 `"already has a definition"` 异常，插件在运行时无法覆盖或接管 `conversation.user.text`。因此，插件采用与正文标记一致的 DOM 后处理方案：保留宿主原生 bubble 作为权威纯文本底座，在其旁边注入插件托管的兄弟容器挂载官方渲染器。

### 10.2 数据来源：严格读取 Chat Snapshot
用户消息的原始 Markdown 文本**严禁从 DOM 的 `textContent` 读取**。因为插件在初次挂载后已将文本中的 `!n-m!` 标记替换为 `span.dshAnnoUserTag` 元素，渲染后的 DOM 结构不再可逆。因此，文本必须通过 `uiConversation.binding(sid).target('chat').getSnapshot()`（封装为 `chatSnapshot()`）获取会话快照，再经纯函数 `userNodeText(snapshot, key)` 读取原始节点数据。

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

## 11. 已知边界

- **正文选中代码复制为纯文本**：正文选中代码不再包裹代码围栏与语言标记，与批注 quote 共用逐字纯文本投影（列表/引用前缀保留），属于产品设计决策。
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

## 12. 安全验证约束

本轮仅在工作区的合成 fixture 与隔离宿主中验证。静态 server 不是 DSH server，没有生产鉴权或真实 session；CSP 禁止连接网络。官方 shell 在共享模块创建入口被预期截断。严格 fake input 验证 TokenSpan 的必填字段、边界与 draftRev。

不读取生产 profile，不运行旧 GUI 脚本，不对 `3080` 真实会话写入，不安装/切换全局插件。截图、缓存、profile 均是被忽略的本地测试产物，不进入提交。
