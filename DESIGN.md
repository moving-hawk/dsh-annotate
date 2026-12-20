# dsh-annotate 架构设计与交互契约（v0.18.3）

本文档为 `dsh-annotate` 的权威架构设计、模块职责、交互契约、9 项用户设置参考、性能机制及已知边界；使用说明见 [README](<README.md>)，验证基线与历史审计归档见 [SUMMARY](<SUMMARY.md>)。当前目标与验证基线为 DSH `0.3.0-rc.4`，兼容范围由 `package.json` 的 `engines.dsh`（`>=0.3.0-0 <0.4.0`）声明。

## 1. 边界与模块

零外部构建依赖。[构建脚本](<scripts/build.mjs>) 按固定顺序直接拼接 `src/*.js` 源码（`i18n` → `core` → `styles` → `selection` → `decorations` → `reader` → `rich` → `userrich` → `app-lifetime` → `app-host` → `app-composer` → `app-session` → `app-chip-dock` → `app-overlays` → `app-history` → `app-staging` → `app-picker` → `app-outline` → `app-settings` → `app` → `client`，共享类型声明见 [types.d.ts](<src/types.d.ts>)），输出与宿主模块加载器兼容的 [浏览器 bundle](<lib/client.js>)。`--check` 比较生成结果，防止源码与产物漂移。

| 模块 | 职责 |
|---|---|
| [i18n](<src/i18n.js>) | 零依赖中英文案字典（`zh`/`en` 同键集）、`t(key, vars)` 插值与 `en` 回退、语言检测（`ctx.locale` → `<html lang>` → `navigator.languages`）、`subscribeLocale` 实时热切换与 `bindHostLocale` 生命周期托管 |
| [core](<src/core.js>) | 类型与编号、store 与重排、引用块格式、草稿作用域解析、snapshot 用户消息关联、行间公式提取/DOM 注册表与插件偏好设置存储 |
| [styles](<src/styles.js>) | 插件自己的细边框/标记/统一虚线层/浮层/侧栏/chip ×/胶囊暂存条/补全/Navigator/设置页样式 |
| [selection](<src/selection.js>) | canonical 文本投影、DOM→纯文本、TeX 原子与行间公式局部选区、锚点 |
| [decorations](<src/decorations.js>) | TreeWalker 剪枝定位、重叠聚类、两类并存、统一底缘虚线层（`.dshAnnoUnderlineLayer`）、公式角标（CSS Grid 左栏 `leqno` 纯文字角标）与正文引用 |
| [reader](<src/reader.js>) | snapshot 正文（未加载公式支持 `fallbackMarkdown`）、官方 Markdown、可配置尺寸、窗口定位/显式关闭与资源生命周期 |
| [rich](<src/rich.js>) | 官方 MarkdownText 挂载、换行保持、按需判定、ErrorBoundary、渲染器缓存 |
| [userrich](<src/userrich.js>) | 用户气泡富渲染状态机、原生控件守卫、DOM 容器契约与自愈 |
| [app-lifetime](<src/app-lifetime.js>) | 挂载级与会话级异步资源托管（计时器、rAF、事件监听、Observer）与统一清理 |
| [app-host](<src/app-host.js>) | 宿主服务适配、会话作用域 DOM 查询、Chat/Session/Input 快照与草稿投影、公式投影订阅、slot/快捷键/source 注册 |
| [app-composer](<src/app-composer.js>) | `!n-m!`/批量表达式/笔记转追问扫描、reference codec（未知公式 ID 原文保留）、按 occurrence 精准解绑（仅移除输入栏胶囊）与重排改写 |
| [app-session](<src/app-session.js>) | 会话绑定、发送收据检测与每 id 独立回填、用户行即时微任务渲染、900ms 轮询自愈、可逆 `sessions.fork` hook 与继承 |
| [app-chip-dock](<src/app-chip-dock.js>) | body 级固定浮层 chip `×` 按钮，按 `occurrenceId` 绑定并同步位置，不侵入 Lexical DOM |
| [app-overlays](<src/app-overlays.js>) | 笔记编辑器（同会话内存草稿暂存）、悬停气泡、四向零重叠 `placeTip` + `ResizeObserver` 公式/Navigator 悬停预览、重叠集群选择器与静默 toast 提示 |
| [app-history](<src/app-history.js>) | 三 Tab 批注历史侧栏、本地搜索、复制编号、显式读原文按钮、批量微提示与快捷键注册 |
| [app-staging](<src/app-staging.js>) | 原生 `conversation.input.dock` 无外框透明胶囊条（`dsh-annotate.staging`，待发送蓝/已插入绿、单击插入、右键 Reader、`×` 删除） |
| [app-picker](<src/app-picker.js>) | 输入框 `!` 触发式内联补全（行首或空白后触发、`detectBangTrigger` / `filterPickerCandidates`）、行内数学与公式横向滚动、IME 避让与 `sameTrigger && sameCandidates` 校验 |
| [app-outline](<src/app-outline.js>) | 左侧悬浮 Navigator（`40px` 轨道锚定 `[data-conversation-content]` + `280px` 浮窗、轮次星标、未加载轮次加载跳转、`humanInputs` 穿插、内嵌回复、悬停预览、12 条折叠与官方 `TurnNavigator` 可逆隐藏） |
| [app-settings](<src/app-settings.js>) | 原生插件设置页（挂载至 `plugins.bundle.config` slot，`key` 为 bundle 包名 `'@moving-hawk/dsh-annotate'`，3 组共 9 项用户可调参数与一键恢复默认） |
| [app](<src/app.js>) | 组合根，串联选择交互 surface、正文装饰/稳态 O(1) 守卫、共享折叠展开与 `jumpEpoch` 跳转、双击歧义判定与生命周期启停 |
| [client](<src/client.js>) | loader 导出、`apply(ctx)` 挂载/异常回滚与 `dispose` 接线、`__internals` 暴露 |

宿主半侧 [入口](<index.mjs>) 注册静态引用提示词与公式 Clip 规则，并用 `annotateFormulas` 会话投影折叠全部 `assistant/message` 文本块的 `$$…$$` 公式；只有会话里出现过公式时才向当步提示词注入按需动态上下文，私人笔记从不上传。

`annotateFormulas` 使用 `sessionProjections.register` 同时提供宿主折叠状态和客户端视图。宿主通过 `handle.stateOf` 读取，投影不可用时回退到会话日志；客户端收到发布通知后重读快照，不假设每条事件对应一次通知。仅注册 `sessionData` 不会提供所需的客户端视图。

### 运行时生命周期与状态守卫

- **主会话定位**：优先选择 `data-conversation-variant="main"` 的会话根，旧版未标记 variant 时按文档顺序选择首根。会话 ID 与根节点同源；主根缺席时通过 `uiSession.adapter.current.getSnapshot().key` 获取主会话标识。公开快照为空时不读取旧缓存，仅在无法取得该接口时读取 `dsh.sessions.current`。会话查询同时检查根节点身份与已绑定的会话 ID，排除同 ID 的嵌入视图和切换期间尚未完成重绑的新根。用户气泡富渲染、Navigator、滚动定位和输入栏定位均不以嵌入会话为主根。会话切换和同一会话的 DOM 重挂由属性变化监听与周期检查共同处理。

- **epoch 级生命周期与计时器清理**：`createLifetime()` 将异步资源分为挂载级与会话级；切换会话或同 id 重绑（DOM root 变更）时调用 `resetSession()` 取消全部待执行 timer/rAF 并释放会话级监听，同时递增 `state.decorateEpoch` 屏蔽过期重绘；`dispose()` 按逆序释放全部挂载级资源。
- **批量表达式容错与进度门控**：`app-composer` 的 `scanChips` 单轮受 `CHIP_BUDGET = 32` 限制；无效或未命中的批量表达式不会阻塞后续普通 `!n-m!` / `!Nn-m!` 扫描；以 `[draftRev, phase, draft, store.version()]` 为进度键，同一快照连续无进展超过 `CHIP_RETRIES = 3` 后停止重试，冻结阶段（`adjudicating`/`submitting`/`sending`）跳过改写。
- **chip `×` 按 `occurrenceId` 精准解绑**：`app-chip-dock` 优先以 `occurrence.occurrenceId` 作为按钮键（缺失时回退 `ref#index`），点击时将对应 `occurrence` 传给 `unlinkOccurrence`；当 DOM chip 数与快照不一致且存在重复 id 时暂缓配对避免误删；点击输入栏 chip `×`（带 `occurrence`）**只解绑输入栏引用、绝不删除 `store` 中的追问或笔记记录**（无论已发送还是待发送、是否仍有其他引用），记录删除通过双击正文下划线、侧栏、托盘胶囊或右键 chooser 执行。
- **每 id 独立收据回填与发送轮次**：`app-session` 的 `checkReceipts` 按 `pendingSubmissions` → durable chat snapshot → 用户行 DOM 顺序定位精确引用行，将每条待发送追问独立写入 `commentBackfill` Map（各自计数 `BACKFILL_RETRIES = 4`、`BACKFILL_DELAY = 600ms` 退避），互不覆盖。命中的 durable 节点用 `location.turn`、用户行用 `[data-chat-turn]` 提供实际发送轮次；只有同时拿到有效 1-based `turn` 的匹配才结算并写入 `sentTurn`——durable 行可能先于轮次坐标发布，此时保留回填任务继续按退避重读三类来源，超出重试上限仍无轮次才维持缺失（交给 Fork 兜底规则）。绑定会话时及来源变化时另有一次 gap 补齐扫描：从 durable/dom 源为「已有 `sentAt`、缺 `sentTurn`」的追问回填轮次（进度键为来源签名 + gap id 集合，静默会话不重复扫描），覆盖「只命中本地回显 → 切走 → 回到父会话」导致回填任务已被清空的情况。
- **可逆 `sessions.fork` hook 与继承**：`patchFork` 预先记录 `Object.getOwnPropertyDescriptor(service, 'fork')`，注销时置 `active = false`，且仅当 `service.fork === wrapper` 时恢复原描述符或删除自有属性，不破坏后续包装者。`fork(options)` 调用起点即同步捕获父会话的 `cut`、chat snapshot 与遗留发送证据（`onCreated` 执行时视图可能已切到子会话，捕获后不再读宿主）。`cut` 遵循宿主契约：传入 `options.atSeq`（inclusive event seq）时用 `snapshot.timeline.turns` 中 `turn.end.seq <= atSeq` 的最大轮次解析（timeline 不可用时退回节点 `anchorSeq`/`seq` 兜底）；`atSeq` 无法解析出轮次时记 `cutTurn: null`，交由子会话已渲染行决定；未传 `atSeq` 时取 `host.lastTurn()`。子会话绑定时 `inheritFork` 以 `cut` 为截断点：全部记录先按 `item.turn <= cut` 截断，笔记与未发送追问直接继承；已发送追问另需 `sentTurn <= cut`，排除「正文在第 `cut` 轮及以前、但在 `cut` 之后的用户提问里才发送」的记录（其 `sentAt` 非空，继承进子会话后无法删除）。截断点还会向下收敛：`domCut > 0` 且记录的 `cutTurn > domCut` 时取 `domCut`（`cutKnown` 显式空转录除外），防止过期记录或读不到的宿主字段造成超继承。缺失 `sentTurn` 的旧记录回退到 `patchFork` 捕获的逐 id 最早发送轮次（`sentTurns` / `sentCovered`），其引用行用与收据相同的 `receiptOffset` 定位，正文里裸 `!N-M!` 提及不算发送；证据覆盖父会话用户消息时，未出现在 `1..cut` 轮用户消息中的已发送追问同样不继承，证据缺失（snapshot 为空或未投影用户轮次）时保持旧的 `turn` 规则。全部继承经 `store.add` 重算 `counters`。
- **`apply(ctx)` 启动异常回滚**：`src/client.js` 在 `apply(ctx)` 中捕获 `app.start()` 或 `ctx.effect` 注册异常，清空 `mounted` 并尽力执行 `app.dispose()` 后再抛出，避免半初始化泄漏。

**安装/卸载工具**：`scripts/build.mjs` 只负责生成 bundle（客户端模块 id `@moving-hawk/dsh-annotate` 与 npm 包名一致，供 `dsh-client-modules` 按包名匹配）；安装与卸载由 `scripts/install.mjs` / `scripts/uninstall.mjs` 完成（纯 Node ≥22、零依赖，既可 `import` 也可直接运行 CLI）。`install.mjs` 解析 profile（`--profile <p>` / `--profile=<p>` / `DSH_PROFILE` / 默认 `web`），通过 `DSH_BIN` 或 PATH 定位 `dsh`（Windows 识别 `.exe/.cmd/.bat`），执行 `dsh plugin --profile <p> add link:<checkout>`，再调用 `selectBundle()` 把 `@moving-hawk/dsh-annotate` 写入 `<DSH_HOME>/profiles/<p>/package.json` 的 `dsh.profile.bundles`。`uninstall.mjs` 先取消 bundle（profile manifest 缺失时直接报错），再 best-effort 执行 `dsh plugin remove @moving-hawk/dsh-annotate`。`select-bundle.mjs` 导出 `BUNDLE_NAME` / `profileManifestPath` / `selectBundle`，直接运行时保留 `node scripts/select-bundle.mjs <profile> [--remove]` CLI；`dsh.profile.bundles` 存在但不是数组时直接报错而不覆盖既有配置，目标 bundle 已处于期望状态（已选中或无需移除）时直接返回、不重写 manifest。`package.json` 暴露 `install:plugin` / `uninstall:plugin`，它们仅适用于源码 checkout（`scripts/` 不在 npm 包内）；npm 包名为 `@moving-hawk/dsh-annotate`（GitHub 仓库名为 `dsh-annotate`），npm 安装入口为 `dsh plugin --profile <p> add @moving-hawk/dsh-annotate`。参数默认按数组传递；只有 Windows `.cmd/.bat` shim 经 cmd.exe，并对引号与 `%` 做显式校验，因此 Windows 不需要 Git Bash/WSL。

## 2. 记录、存储与兼容

持久化键为 `dsh-annotate/v1/<sessionId>`（`v1` 为历史沿用键名前缀），保存结构为 `{version: 2, items, counters}`。`load()` 仅接受符合 canonical 格式 `N?\d+-\d+` 且通过 `isValidItem` 校验的记录，非 canonical 记录在读取时直接过滤且不提供自动迁移；`type` 缺失时按编号前缀判定（`N` 前缀即 `note`，fail-closed）。`sentTurn` 是增量可选字段：`isValidItem` 不因其缺失或存在而拒绝记录，`load()` 只丢弃非正整数等非法值。

```javascript
{
  id: '1-1',              // note 为 N1-1；id = (note ? 'N' : '') + turn + '-' + c
  type: 'question',       // 'question' | 'note'
  turn: 1, c: 1,          // 追问与笔记均统一取来源回复轮（anchor.sourceTurn）
  createdAt: 1730000000000,
  updatedAt: 1730000000000,
  sentAt: null,           // 仅追问使用；非空表示已随消息发送
  sentTurn: null,         // 仅已发送追问：实际发送所在的用户轮次（1-based），可晚于 turn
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
- **写入成功才发布**：`persist()` 返回布尔，所有变更（`add`/`updateNote`/`remove`/`renumberTurn`/`markSent`/`restoreData`）都经 `commit()` 执行——先留内存快照，写入失败（配额耗尽、隐私模式、抛错的存储桩）时回滚内存、不递增 `rev`、不通知订阅者，并向调用方返回 `false`。`add` 失败返回 `false`（不再返回记录），调用方必须据此判定「已保存」：笔记编辑器与侧栏内联编辑保留输入与打开状态并提示 `editor.saveFailed`，发送 codec 不再序列化没有记录可支撑的编号，fork 继承在被拒写时不写 `done` 以便下一轮重试。
- **读不到草稿时拒绝任何记录删除**：`shellOf`/`readSnapshot` 在宿主重绑或读取异常时可返回 `null`，那是「不可读」而不是「空草稿」；被释放的编号会立刻被 `nextTag` 交给新记录，所以此时**所有记录删除**都拒绝（`draft.unreadable`），不只改号的那些；解绑单个 token（chip `×`）不受影响。
- **删除时先重排草稿，再删记录**：删除会改号、且草稿里确实引用了受影响编号时，`deleteAnno` 先按 `predictedRenumberChanges` 的映射经 `rewriteDraftTags` 把草稿中受影响的 `!oldId!` 改写为新编号，**改写成功后**才执行 `store.remove`，随即同步调用一次 `scanChips()` 把刚写回的纯文本升回原生 chip。两条失败路径都保持两侧一致：`rewriteDraftTags` 返回 `false`（投影中途丢失、`insertText` 被拒，多条改写则由 `editDraft` 自行还原已写入片段）时不动 store 并提示 `draft.detachFirst`；`store.remove` 返回 `false`（写盘被拒，内存与磁盘均未变）时用交换键值的反向映射再做一次 `rewriteDraftTags` 尽力把草稿恢复成删除前的编号。草稿直接引用了被删项本身、草稿处于冻结阶段或 `draftProjection()` 不可用时仍 fail-closed 拒绝（`draft.detachFirst`），由用户先在草稿里删掉相关编号。
- **同一会话的草稿可能跨切换存活**：`composer.reset()` 覆盖切会话与同 id 重绑，所以插件不在内存里保留「有歧义的编号」这类跨切换防错状态；它靠「编号重排与记录删除要么同时完成、要么都不发生」从根上避免产生歧义。
- **并发写入仍未解决**：`localStorage` 无事务，两个标签页各持一份内存快照时后写覆盖先写；本轮只让写入失败可见，跨标签页并发覆盖仍是已知缺口（需要 Web Locks 或 IndexedDB 事务）。
- `sentTurn` 缺失代表「发送轮次未知」（旧记录，或只命中本地回显且 snapshot 未补齐）；`pending()` 与重排只依赖 `sentAt`，Fork 继承对缺失 `sentTurn` 的已发送追问使用父会话用户消息证据兜底。
- 其他键：reader 窗口位置 `dsh-annotate/v2/reader-positions`，fork 切点 `dsh-annotate/v1/fork-cuts`（逐子会话 `{parentId, cutTurn, at, cutKnown?, done?, inherited?, sentCovered?, sentTurns?}`；`cutTurn` 为 `null` 表示宿主 `atSeq` 无法解析成轮次、由子会话已渲染行决定，`cutKnown` 标记显式记录的空转录切点，`sentTurns` 是 fork 时父会话用户消息给出的逐 id 最早发送轮次），官方轮次预览隐藏开关 `dsh-annotate/v1/hide-official-outline`，轮次收藏星标 `dsh-annotate/v1/starred-turns/<sessionId>`，统一插件设置 `dsh-annotate/v1/settings`（与兼容键 `dsh-annotate/v1/hover-context-limit` 双向同步）。

### 2.1 插件偏好设置与原生设置页（`core.js` / `app-settings.js`）

插件在 `src/core.js` 中维护统一设置读写、校验与订阅机制，并通过 `src/app-settings.js` 挂载至宿主原生设置槽位 `plugins.bundle.config`（`key` 为 bundle 包名 `'@moving-hawk/dsh-annotate'`）：

- **持久化与兼容键同步**：主存储键为 `dsh-annotate/v1/settings`（JSON 对象）。读取时若新键缺失 `hoverContextLimit` 字段，则回退读取兼容键 `dsh-annotate/v1/hover-context-limit`；调用 `updatePluginSettings`、`resetPluginSettings` 或 `writeHoverContextLimit` 时同步写入两键，保证侧栏 `.dshAnnoSbPref` 偏好条与原生设置页实时双向同步。
- **校验与热更新**：`normalizePluginSettings` 对布尔值严格校验 `typeof val === 'boolean'`，对整数按 `[min, max]` 夹紧并 `Math.round` 取整；遇到损坏 JSON、数组或非法类型时静默回退默认值。`subscribePluginSettings` 在每次更新/重置后向所有订阅者广播最新配置快照，浮层、Navigator、Picker 与 Reader 即时响应。
- **槽位挂载与降级**：`registerAnnotationSettings(host)` 调用 `host.registerPluginSettings` 注册 3 组共 9 项参数，右上角提供「恢复默认」按钮（`[data-dsh-anno-settings-reset]`）；缺少 `ctx.slots` 的精简宿主安全降级不报错。

| 设置键 | 分组 | 类型 | 默认值 | 合法范围 / 步进 | 说明 |
|---|---|---|---|---|---|
| `enableFormulaHover` | 悬停预览 | `bool` | `true` | 开关 | 悬停 `!Fn-m!` 引用时弹出公式与上下文预览 |
| `enableOutlineHover` | 悬停预览 | `bool` | `true` | 开关 | 悬停左侧 Navigator 批注标签时弹出原文与笔记摘要 |
| `hoverDelayMs` | 悬停预览 | `int` | `350` | `0–1500 ms`（步进 `50`） | 鼠标停留多久后弹出预览，`0` 为即时弹出 |
| `hoverContextLimit` | 悬停预览 | `int` | `180` | `40–600 字`（步进 `20`，预设 `80 / 180 / 360`） | 悬停预览上下文与摘录的最大字符数（与侧栏偏好条同步） |
| `outlineCollapseThreshold` | Navigator 导览 | `int` | `12` | `1–50 条`（步进 `1`） | Navigator 同一轮次/标题下批注达到该数量时自动折叠为计数胶囊 |
| `outlineResponseLimit` | Navigator 导览 | `int` | `120` | `40–400 字`（步进 `20`） | Navigator 卡片中轮次回复与输入摘要的最大字符数 |
| `pickerFormulaLimit` | 补全与阅读器 | `int` | `20` | `5–60 条`（步进 `5`） | 输入 `!` 或 `!F` 时最多展示的行间公式候选数量 |
| `readerMaxWidth` | 补全与阅读器 | `int` | `640` | `360–1000 px`（步进 `20`） | 并排 Markdown 原文阅读浮窗的最大宽度 |
| `readerMaxHeightVh` | 补全与阅读器 | `int` | `30` | `15–70 vh`（步进 `5`） | 并排原文阅读浮窗占视口高度的最大百分比 |

表中「字 / 条」等单位由 `PLUGIN_SETTINGS_SPEC[*].unit` 持有的 i18n 键（`unit.chars`、`unit.items`、`unit.ms`、`unit.px`、`unit.vh`）经 `t()` 渲染，切换语言后单位与范围提示同步更新。

### 2.2 多语言、插件元数据与实时切换（`i18n.js`）

- **官方元数据本地化**：`locale/en.json` 与 `locale/zh.json` 以 `{ "meta": { "title": "...", "description": "..." } }` 向 DSH 插件列表提供双语名称与简介，简介按实际数据边界表述：笔记与本地批注历史存放在当前浏览器且永不上传，只有用户主动引用并发送的追问随消息提交；`package.json` 的 `exports` 暴露 `./locale/*.json`（宿主经 ESM 解析读取），`files` 收录 `locale/*.json` 与 `README.en.md`，`dsh.client.inject` 声明 `@deepseek-ai/dsh-client-locale` 以先于本插件加载语言服务。
- **检测优先级**：`getLocale()` 依次取 `ctx.locale.getSnapshot().active`（仅当 `ctx.locale.getSnapshot` 可调用）、`document.documentElement.lang`、`navigator.languages[0]` / `navigator.language`；`/^zh\b/i` 归一为 `zh`，其他语言归一为 `en`，既无 DOM 也无浏览器上下文的纯 Node 环境保持 `zh`（既有断言与默认文案不变）。仅当 `window.document === document` 成立才算浏览器环境，避免测试桩或无头进程把宿主机语言带入 UI。
- **渲染契约**：`t(key, vars)` 按 `{name}` 插值，当前语言缺键回退 `en`，再缺回退键名本身；`subscribeLocale(fn)` 返回释放函数，`setLocale(locale)` 供显式选择与测试切换，`bindHostLocale(ctx, lifetime)` 订阅 `locale/change` 并用 `MutationObserver` 监听 `<html lang>` 兜底，全部句柄经 `lifetime` 释放；该函数返回的清理函数带 `released` 守卫，重复调用不会二次退订宿主事件，也不依赖宿主退订函数的幂等性。
- **实时热切换**：React 侧栏与原生设置页在 `useEffect` 中订阅 `subscribeLocale` 触发重渲染；命令式界面由 `src/app.js` 的 `relocalizeUI()` 统一刷新 Navigator 标签与无障碍标签（`outline.syncLocaleLabels()` 重写筛选按钮与官方 Navigator 开关的 `aria-label`/`title`）、暂存条、`!` 补全行（`picker.refreshLocale()` 重写 listbox `aria-label` 并按含 locale 的行缓存键重建全部提示）、已打开的原文阅读器（`reader.refreshLocale()` 原位更新关闭按钮与「不可用」提示，不动位置与滚动条），并关闭缓存中的悬停/集群/toast 浮层。
- **协议红线**：`!N-M!`、`!Fn-m!`、`!all!`、`!NN-M!` 与 `（历史批注：!N-M!）` 属于双端编解码协议，始终以字面量生成与解析，不进入字典；发送行格式、草稿作用域与历史数据在两种语言下完全一致。

## 3. store 契约

排序基准 `byCreation`：`createdAt`、`c`、`id` 字符串依次比较。

| API | 语义与返回值 |
|---|---|
| `load(sessionId)` | 重置并读取；过滤非法记录、重算计数器、`rev+1` 并通知订阅者 |
| `sessionId()` / `version()` | 当前会话 / 单调递增 rev |
| `list()` / `get(id)` | 数组浅拷贝 / 记录本身（live 对象）；未知 id 为 `null` |
| `pending()` | 全部未发送追问（question 且 `!sentAt`）的 live 对象数组 |
| `nextTag(turn, type)` | `{turn, c, id}`，只计算不落库 |
| `add(entry)` | 规范化 `type`、抬高计数器、写入并提交；返回该记录，写入被拒返回 `false` |
| `updateNote(id, note)` | 写 `note`/`updatedAt` 并提交；未知 id 或写入被拒返回 `false` |
| `markSent(target, sentTurn?)` | 仅作用于 question。`target` 为 id 数组（可选 `sentTurn` 应用于全部 id）或 `Map`/普通对象 `{id: turn}`；未发送者写入 `sentAt=Date.now()`，提供有效 1-based 轮次时同步写入 `sentTurn`，已发送记录仅在轮次不同时校正 `sentTurn` 而不改 `sentAt`；返回是否有变更 |
| `remove(id)` | 未知 id 或写入被拒返回 `false`；删除成功返回重排映射 `{oldId:newId}`，未发生改号时为 `{}`。删除笔记 → 重排该来源轮笔记；删除未发送追问 → 重排该来源轮的未发送追问（起点在该轮已发送追问的最大 `c` 之后，已发送编号不动）。**store 不判断已发送**，已发送追问的删除入口在 app 层屏蔽，绕过会直接删记录且不重排 |
| `renumberTurn(turn, type)` | 不删除、只重排；`type='note'` 重排该轮全部笔记，`type='question'` 只重排未发送追问（已发送编号不动）。有变化返回 `{oldId:newId}`，无变化或写入被拒返回 `false` |
| `subscribe(fn)` | 返回取消订阅函数 |

所有重排都在组内按 `createdAt` 顺序执行，并保持 `id === turn/c` 一致。未发送追问始终锚定在来源回复轮（`anchor.sourceTurn`），跨轮不再自动迁号；`remove`/`renumberTurn` 的映射由 app 用于一次性改写草稿 token。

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
3. `commentAfter` 从起点截取，通过 `annotationCommentBoundary` 计算边界：将行尾两个以上连续空格（`/ {2,}(?=\n|$)/`）、空行（跳过前导空白 `/^\s*/` 后匹配 `/\r?\n[ \t]*\r?\n/`）、下一个 `/!\d+-\d+!/` 或消息末尾作为终止边界；终止分隔符不计入，结果 `trim()`。
4. 笔记、找不到引用块或空消息返回 `''`。

`parseSentComments(messageText, items)` 只收集非空 comment，返回 `{id: comment}`，调用方用真值判断。

草稿侧作用域解析复用同一边界规则：纯函数 `parseDraftScopes(draft, itemFor)` 扫描草稿中的 `!(N?\d+-\d+)!` token，仅将 `itemFor(id, start, end)` 命中的已知记录记为有效引用（未识别 token 保持字面文本，不截断前一条作用域）；每条记录的 `comment` 截取至下一个有效引用或 `annotationCommentBoundary`（行尾双空格或空行），最后一条引用边界之后的剩余非空文本归入 `trailingText`，返回 `{entries, trailingText}`。`composerDraftScopes(draft, itemFor, units)` 在此基础上排除外来原子节点（引用卡片、已认领命令等）内部的字面文本，供待引用托盘微预览与补全候选状态共用。

## 5. 选择、复制与锚点

投影包含 prose/code 文本节点，公式作为一个原子：从 KaTeX MathML 的 TeX annotation 取整式，行内加 `$`，独立公式为 `$$\n…\n$$`；不从屏幕拼接上下标碎字，也不重复计入隐藏 MathML。`<pre>` 只遍历 `code` 内容，不收集复制按钮/语言工具栏。canonical 文本折叠空白，`map` 记录 canonical 下标 → raw 偏移；DOM 结束边界视为排他，取 lower bound。

`resolveInMap` 用 `exact || quote` 的全部命中，按「前缀/后缀上下文不符数 → 与 `offset` 距离」排序；并列或既错位又错上下文时返回 `null`，宁可失败也不跳到另一处相同文字。

`anchorFromRange` 产出 `quote`（复制/发送）与 `exact`（canonical 切片）：

- 未选中代码时裁掉首尾空白；`kind` 为 math / code / text；`prefix`/`suffix` 各取 30 个 canonical 字符；`offset` 为 canonical 起点。

**DOM→纯文本规则**（`selectionContent`，与 canonical 偏移无关）：

- 只保留公式定界符 `$` / `$$`。行内元素 `<strong>/<b>`、`<em>/<i>`、`<del>/<s>/<strike>`、行内 `<code>`、`<a href>` 均只输出其文本内容，不包裹 Markdown 标记；标题、列表项、引用块前缀也全部去除。
- 块之间用空行分隔；同一父列表的相邻紧排 `li` 用单换行。`<br>` 造成的文本间隙输出换行。
- 代码块（局部片段或整块代码）逐字输出纯文本，不添加代码围栏、语言标记或列表/引用容器前缀。批注引用（`anchor.quote`）与剪贴板复制共用该投影。
- 行内公式（`.katex` 且不在 `.katex-display` 内）始终是原子：即使只在可见文本上拖选一个字符，也输出完整 `$…$`。
- 行间公式（`.katex-display`）整条选中时自成一个块并输出 `$$\n…\n$$`；当 Range 边界落在公式内部且只覆盖部分可见文本时，`partialFormulaText` 把 `.katex-html` 的选中字形映射回 `annotation` 中的 TeX 源码。映射先按 KaTeX 可见顺序（分式分母→分子、表格行优先，跳过 `.tag` 与 `.katex-tag` 编号元素）把 DOM 字形逐个对齐到语法树叶节点，并核对每个叶节点应有的可见字形；字符数相等但字形不匹配时视为无法映射。选中内容再由 `extractTexSelection` 按 AST 重组：完整子树保留原切片，部分子树围绕被选子项重建，`aligned`/`cases`/矩阵只保留被选中的 cell 并补成独立环境（用空 cell 保留列位），不会用 min/max 源码跨度夹带未选中的 `&`、`\\` 或相邻 cell。控制词相邻时补空格，避免 `\alpha`+`x` 拼成 `\alphax`。
- `exact` 始终是 `map.raw` 的切片，不添加围栏/标记；reader 高亮与定位用它。

### 文本交互 surface 的接入

宿主 `conversation.chat.text-interaction` 是一个 keyed、单 active id 的 slot；`ConversationInteractionRegistry.dispatch` 按注册顺序把 selection/contextmenu 手势交给第一个调用 `request.open()` 的 consumer。内置 `@deepseek-ai/dsh-message-quotes` 对任意有效 selection 都 open，且其 client entry 固定早于插件，因此插件**不注册 selection**（否则永远拿不到 dispatch，并会抑制自身降级工具条），而是注册 **contextmenu**：

- `onInteraction` 只接受 `trigger === 'contextmenu'`、`hasSelection === true` 且 `readSelection()` 在同一条 assistant/assistant-step 内的手势；
- 只在 `anchorFromRange` 产出有效 anchor 后调用 `request.preventDefault()` 和 `request.open()`；其余右键不拦截，交给浏览器原生菜单；
- 复用官方 slot 渲染「追问/笔记/复制」，不修改 `registry.definitions`、不注册/禁用 Quote、不改 host；
- 没有 `uiConversation.interactions`/`slots` 的环境保留原有 `onMouseUp → showBar` 拖选工具条 fallback。

## 6. 装饰与聚类

装饰器维护文本节点与 mark 的映射，处理单条与重叠选区。

- 同一选区同时有笔记与追问时，笔记用背景色/边框，追问用虚线/高亮；避免后者覆盖前者。
- **公式/代码块批注统一虚线层**：普通纯文本保留 `1.5px` CSS 虚线底边；单条公式在无布局信息时保留外层 `::after` 兜底画线（行内 `.katex::after`、`bottom: -2px`，行间 `.katex-display` 预留 `padding-bottom: 3px`、`bottom: 0`；启用 Plan 3b CSS Grid 左栏布局且带原生 `\tag` 的行间公式通过 `grid-column: 2 / 3` 将 `::after` 对齐右栏公式列，不覆盖 `content` 以保持与 `.dshAnnoMarkUnified` 的互斥）。当同一批注包含公式（`.katex` / `.katex-display`）或行间代码块（`pre` / `.md-code-block`）且 DOM 可测出有效几何盒时，`decorateRow` 末尾调用 `syncUnifiedUnderlines(row)`：`collectMarkRects()` 对启用 Grid 左栏的 `.katex-display`（含 `.dshAnnoFormulaHost` 或直接子元素 `.dshAnnoDisplayTags`）经 `markBoundingBox()` 测量第 2 列直接子元素 `> .katex`，保证统一虚线仅覆盖右栏公式（含右对齐 `\tag{}`）而不跨越左栏 `[Fn-m]` 角标下方；`decorateRowFormulas()` 为行间公式挂上角标并启用 Grid 布局时，若命中已带 `.dshAnnoMark` 的公式则立即重调 `syncUnifiedUnderlines(row)` 触发重算。随后纯几何归并函数 `mergeUnderlineRects(rawRects)` 把同一代码块内所有 Shiki 词法 token 片段合并为代码块选中区最低处的一整段连续虚线，把同一视觉行（纵向重叠 `a.top < b.bottom - 1 && b.top < a.bottom - 1`）的文字、行内公式与行内代码合并为 `max(bottom)` 处的一整段平直连续虚线；原 `.dshAnnoMark` 挂 `.dshAnnoMarkUnified` 隐藏各自断裂虚线而保留全部 hover/点击/双击/右键交互，线段渲染在 `row` 内的可逆浮层 `.dshAnnoUnderlineLayer`（`row` 挂 `.dshAnnoHasUnifiedLayer` 设 `position: relative`），并随 `window.resize` 与轻量 `ResizeObserver`（`resetSessionUI`/`dispose` 时断开）自动重贴最低处；`unwrapRow` 完整清除该浮层与类标记，无布局信息的合成 DOM 测试环境平滑回退到 CSS 虚线。
- **流式行零改写**：`isStreamingRow(row)`（行自身带 `data-streaming` 或含该属性的后代）为真的行整行跳过——不 `unwrapRow`、不做选区装饰、不写公式角标、不改写 `!n-m!` 引用、也不写 `STAMP_ATTR`/`DIGEST_ATTR`，只在内存中清掉该行的 `rowStableCheck` 条目并照常置 `transcriptDirty`。这些行的文本节点仍由宿主 React 持有，流式期间替换/拆分/合并文本节点会让后续 chunk 更新到已脱离文档的旧节点，表现为正文漏显、错位或残留（例如未闭合的 `**开头片段` 与新 `<strong>` 并存）。`data-streaming` 移除后的下一轮（mutation 120ms 或 tick 900ms）一次性装饰完成；已经带角标的行进入流式时保持原样，不为了「零角标」而主动拆除——拆节点同样属于改写。`decorateTokens` 入口另有一道同名守卫，防止其它调用点绕过行级判断。
- 连续文本内的标记按整块范围聚类；跨内联元素的标记（如粗体/公式切割）在展示时合并为同一交互 cluster，hover 浮窗按 cluster 包围盒居中。
- 点击与右键事件由祖先委托捕获，派发至目标 item。
- **行间公式装饰**：公式角标（`sup.dshAnnoFormulaTag`）与正文引用（`.dshAnnoFormulaRef`）同样由可逆装饰写入，不替换 `.katex-display` 内部结构；两者都是无边框、无底色的青蓝纯文字（`color: var(--dshAnnoFormula)`），编号、悬停、跳转与折叠展开契约见 §11。
- **重叠双击歧义处理**：`pickDoubleClickAction` 在双击原文下划线时从不盲猜——仅有一条可删记录（笔记或待发送追问）或命中可删首选时直接删除；存在两条及以上可删记录且无明确可删首选时，就地打开集群选择器（chooser）供用户指定操作；仅有已发送追问时仅提示不能双击删除。

## 7. Reader 原文阅读浮窗

- 原文预览复用宿主 `MarkdownText`，仅挂载当前会话 snapshot 中对应的助手文本块。
- **定位高亮分工**：散文与代码继续用 `::highlight(dsh-annotate-reader)` 虚线下划线；公式原子（`.katex` / `.katex-display`）不进入 CSS Highlight，改为在外层容器设置 `data-dsh-anno-reader-math`，并使用完全同构的「最低处单条虚线下划线」：行内公式在外层 `.katex::after` 画 `1.5px dashed`（`bottom: -2px`），行间公式外层容器同样加 `padding-bottom: 3px` 并将 `::after` 置于 `bottom: 0`（无原生 `\tag` 时在收窄的 `.katex-display:not(:has(.tag)) > .katex::after`、有原生 `\tag` 时（`.tag` / `.katex-tag`）在 `.katex-display:has(...)::after` 画线）以防被宿主 `.katex-display { overflow-y: hidden }` 裁切，颜色统一用 Reader 专用令牌 `--dsw-alias-state-business-primary`，不渲染底色、描边或竖条色块。这样分式、上下标不会被逐字形画成碎短下划线，也不会出现断裂短线。散文区间按「中间未跨过公式」合并，因此纯散文仍只有 1 个 `Range`，而「散文 + 行内公式 + 散文」得到 2 个散文 `Range` 夹住一个用 `::after` 画线的公式；关闭浮窗或重建时逐一移除标记，卸载无残留。
- 预览窗口根据宿主布局与输入框高度进行自适应避让，优先在视口空闲区域展开；最大尺寸受 `readerMaxWidth`（默认 `640px`，范围 `360–1000px`）与 `readerMaxHeightVh`（默认 `30vh`，范围 `15–70vh`）动态控制并订阅设置热更新。
- **按需滚动与首屏稳定**：`locate(current, scrollToAnchor)` 只在目标未完整落入阅读区（`targetRect.top < bodyRect.top || targetRect.bottom > bodyRect.bottom`）时才滚动居中；目标已完整可见时保持 `scrollTop` 不动，首屏不会把首行标题顶出视口。Shiki 异步重建经 `MutationObserver` 合并到每帧至多一次的 `requestAnimationFrame` 复算，且重建路径传 `scrollToAnchor = false`，避免打断用户当前的滚动阅读位置。
- **浮窗内复制选区归属**（`readerCopyRow`）：起止两端落在同一 `[data-dsh-anno-reader-source]` 时以该来源块解析；两端不在同一来源块（拖到 `.dshAnnoReaderBody` 内边距上，或跨同一轮的多段相邻正文）时回退为共同的 `.dshAnnoReaderBody`，选区照常投影为纯文本，不因边界未落在来源块内而丢弃复制内容。
- 支持拖动定位（`.dshAnnoReaderGrip`）并按会话及来源记忆位置，重开时自动恢复并钳制在可视面板内。
- 头部提供显式关闭按钮（`[data-dsh-anno-reader-close]`，`×`，阻止冒泡与拖拽触发），同时保留按 `Esc`、再次右键相同条目或在浮窗内右键关闭。

## 8. 草稿集成、侧栏与笔记编辑交互契约

- 追问创建只打标记，不修改草稿。
- 输入框支持手打 `!n-m!` 单条或批量语法（`!all!`、`!2-*!`、`!2-[1,3]!`、`!2-[1-3]!`），由 `app-composer` 扫描并转换为 chip 节点。
- 追问创建、二次引用（`requoteToSourceTurn`）与笔记转追问（`noteCopyCandidate`）均统一分配至来源回复轮（优先 `anchor.sourceTurn`，依次回退原记录 `turn`、`host.lastTurn()` 与 `1`），不在新回复到达或会话绑定时跨轮改号。
- 笔记索引 `!Nn-m!` 在输入框解析为对应来源回复轮的追问副本，原笔记内容自动作为 comment 填入。
- 删除未发送追问时，同来源轮内未发送编号（起点在该轮已发送最大 `c` 之后）与草稿中的 token 同步重排。
- **删除时的草稿同步重排**（`src/app-composer.js`）：`deleteAnno` 先用 `predictedRenumberChanges`（与 `core.js` `renumberGroup` 同口径）推算删除后的 `{oldId: newId}` 映射，再按「草稿是否引用了被删项本身」与「草稿是否引用了会改号的后续编号」两条线索分流。
  - **直接引用被删项 → 拒绝**：`draftSelfReference` 命中（投影可用时查 `editableDraftTokens`；投影不可用时查原始 `draft` 与该 `annotate` `occurrences`）即提示 `draft.detachFirst` 并返回 `false`，改号无法让该 token 继续有意义，用户先在草稿里删掉它再删除记录。
  - **后续引用可预测 → 先改草稿再删记录**：`draftRenumberAffected` 与 `rewriteDraftTags` 共用 `editableDraftTokens` 的扫描与原子跳过规则，落在 `quote`/命令/外源参考等非 `annotate` 原子单元内的 token 与已发送追问不算受影响；同轮存在 `c` 小于最大已发送 `c` 的未发送追问时，`renumberGroup` 会将其顺移至已发送之后，因此一并纳入保护。命中后先调用 `rewriteDraftTags(changes, null, false)` 改写草稿，成功后才 `store.remove(id)`，随后立即同步调用一次 `scanChips()`，把写回的 `!newId!` 在同一事件栈内升回原生 chip（避免 16ms 定时器窗口内的发送 serialize 出旧文本）。
  - **fail-closed 拒绝**：草稿处于冻结阶段、`draftProjection() === null` 且草稿非空（`draftHasContent`：`snapshot.draft` 非字符串、非空或 `occurrences` 非空）、映射不可预测（`predictedRenumberChanges` 返回 `null`），或 `rewriteDraftTags` 返回 `false`（投影中途丢失、`insertText` 拒绝）时，不动 store、提示 `draft.detachFirst` 并返回 `false`；空白草稿（`draft === ''` 且 `occurrences` 为空）仍允许直接删除。
  - **双向回滚**：`editDraft` 多条改名中途失败时按左→右顺序把已写入片段还原回原文本（逐条校验当前位置仍等于本趟写入内容、阶段可写且投影可用，不匹配即停止以免误伤并发编辑）；`store.remove(id)` 返回 `false`（写盘被拒，内存与磁盘均未变）时，用交换键值的 `invertChanges` 映射再调用一次 `rewriteDraftTags` 尽力把草稿恢复成删除前的编号。`rewriteDraftTags` 在「没有需要改写的 token」时按成功返回（仅 chip 解绑这类必须真正摘除 token 的路径要求确有编辑）。
- **侧栏易用性契约**（`src/app-history.js`）：
  - **分组与跨轮排序**：「全部追问历史」（`questions`）与「全部笔记」（`notes`）均按来源回复轮升序分组，标题统一为 `第 N 轮回复`；「待发送」（`current`）Tab 展示跨多正文轮次的全部待发送追问（按 `historyPendingOrder`：`turn` 升序 → `c` 升序 → `createdAt` 升序，非法字段归零防 `NaN` 排列）及当前回复笔记（空态提示为「还没有待发送追问或当前回复笔记。选中正文即可添加。」）。
  - **一键复制编号**（`[data-dsh-anno-copy-tag]`）：经 `writeClipboardText(text, onDone)` 写入剪贴板——异步 Clipboard API 缺失或被拒绝时先降级 `fallbackClipboardText`（隐藏 `textarea` + `execCommand('copy')`），再按**真实复制结果**回调弹出成功（笔记复制提示「已复制 `!Nn-m!`，粘贴到输入框将转为待发送追问」）或「复制失败，请手动复制」toast；`fallbackClipboardText` 复制完把焦点还给复制前的 `document.activeElement`（`focus({preventScroll: true})`），**绝不修改输入框草稿，也不把光标挤出输入栏**。
  - **显式读原文按钮**（`[data-dsh-anno-read-source]`）：与右键条目等效，用于打开/切换侧栏并排 Reader。
  - **本地只读搜索**（`[data-dsh-anno-search]`、`filterHistoryItems`）：按编号（忽略 `!`、大小写不敏感）、精确轮次、原文 `quote`/`exact` 或笔记正文过滤；空查询保持原排序、分组与折叠状态，支持 `Esc` 与清除按钮（`[data-dsh-anno-search-clear]`）清空，切换会话时自动重置。
  - **悬停上下文长度偏好**（`.dshAnnoSbPref`）：位于侧栏头部下方，提供 `80` / `180` / `360` 三档紧凑切换按钮（`data-dsh-anno-hover-limit`、`aria-pressed`），经 `writeHoverContextLimit` 与统一设置 `dsh-annotate/v1/settings` 及旧键 `dsh-annotate/v1/hover-context-limit` 双向同步（默认 `180`），并订阅 `subscribePluginSettings` 与插件设置页实时联动。
  - **原生插件设置页**（`src/app-settings.js`、`host.registerPluginSettings`）：通过 `plugins.bundle.config` slot（`key` 为 bundle 包名 `'@moving-hawk/dsh-annotate'`）在「侧栏 → 插件 → `dsh-annotate`」中原生呈现 3 组共 9 项可调参数（悬停预览 / Navigator 导览 / 补全与阅读器）及一键「恢复默认」按钮；无 `ctx.slots` 的精简宿主安全降级不报错。
  - **「待发送」Tab 批量微提示**（`.dshAnnoSbHint`）：提示 `!2-1!` / `!all!` / `!2-*!` / `!2-[1-3]!` / `!N1-1!`；存在待发送追问时显示「复制 `!all!`」按钮（`[data-dsh-anno-copy-all]`），同样走 `writeClipboardText('!all!', onDone)`，按真实结果弹「已复制 `!all!`，粘贴到输入框即可引用全部待发送追问」或「复制失败，请手动复制」。
- **笔记同会话内存草稿暂存**（`src/app-overlays.js`）：
  - 新建或编辑笔记时点击编辑器外部，若存在非空且异于初始值的文本，则静默暂存到组件内 `noteDrafts` Map，再次打开即可继续编辑。
  - **草稿键（`noteDraftKey`）**：编辑已有笔记按 `'note:' + createdAt + ':' + anchorKey(anchor)` 索引（缺 `anchor` 时回退 `'id:' + anno.id`），新建笔记按 `'anchor:' + anchorKey(anchor)` 索引。用 `createdAt` 与锚点而非可变 `id` 作键，删除与重排导致编号变化后草稿不会串到别的笔记上。
  - **严格仅存内存**：不写入 `localStorage` 或 `store`；显式点击「取消」、按 `Esc`、保存、清空/还原文本、切换会话（`reset()`）或插件注销时即刻清空。
- **原生 `conversation.input.dock` 胶囊暂存条**（`src/app-staging.js`）：
  - 通过 `host.registerInputDock({id: 'dsh-annotate.staging', order: 25}, StagingDockComponent)` 挂载到宿主原生 `conversation.input.dock` slot，不直接读写输入框 DOM（缺少该 slot 的宿主环境静默降级）。
  - 仅在当前会话存在待发送追问时展示（展示跨多正文轮次的全部 `store.pending()`，按 `byCreation` 排序）；渲染为输入框上方无外框、无折叠头、无「全部插入」按钮且无底部预览的透明胶囊条（`.dshAnnoStaging`，`margin: 0 auto -2px` 形成约 `4px` 间隙）。
  - 胶囊按草稿引用状态着色：待发送为蓝色（`.dshAnnoStagingCapsule.is-pending`）、已插入草稿为绿色（`.dshAnnoStagingCapsule.is-used`）。单击胶囊（`.dshAnnoStagingInsert`）在光标处插入 `!id! ` 并经 `scheduleComposerUxScan` 同步触发 chip 扫描；右键呼出 Reader；点击 `×`（`.dshAnnoStagingDelete`）删除待发送追问记录（冻结阶段或草稿投影不可用时按钮禁用）。
- **输入框芯片解绑与未知公式保留**（`src/app-composer.js`）：
  - 点击输入框内的追问或笔记胶囊 `×`（经 `unlinkOccurrence` 按 `occurrence` 解绑）**仅移除输入框内的该胶囊引用，保留 `store` 中的追问或笔记记录本身**；删除记录需通过双击正文下划线、侧栏、暂存胶囊 `×` 或右键 chooser 执行。
  - `serializeAnnotation` 与 `codec.clipboardText` 对未知或尚未加载的公式 ID 均无条件保留 `!Fn-m!` 原文，防止草稿恢复或冷启动期间吞掉引用。
- **输入框 `!` 触发式内联补全**（`src/app-picker.js`）：
  - 纯函数 `detectBangTrigger(text, caretOffset)` 仅在折叠光标前存在独立未闭合 `!query` 时触发：`!` 位于文本起点或紧跟在 `\n`/`\r` 行首时直接生效；非行首必须在其前面有真正的空白（空格/Tab 等 `\s`），紧贴普通文字、标点或原子芯片 `\uFFFC` 的 `!` 一律不触发（`\uFFFC!` 无效、`\uFFFC !` 有效）；query 不含空白、`!` 或 `\uFFFC`，光标紧邻字符不为 `!`。手打闭合 `!id!` 时自动关闭且零干扰。
  - 纯函数 `filterPickerCandidates(items, query, opts)` 的编号类查询一律按 ID 前缀严格过滤，不做正文/TeX 模糊匹配：`f`/`f3`/`f3-`/`f3-2` 只返回公式（`f3` 先把精确第 3 轮的 `F3-*` 排在 `F30-*` 等更长轮次前缀之前），`n`/`n3`/`n3-1` 只返回 ID 前缀匹配的笔记，`2`/`2-`/`2-1` 只按追问、笔记与公式的编号前缀匹配；只有真正的关键词查询才继续对原文 `quote`/`exact`、笔记正文、公式 `lead`/TeX 做子串/子序列模糊匹配。`formulaCandidates()` 先完成过滤排序，再按 `pickerFormulaLimit`（默认 `20`，范围 `5–60`）截断上限。结果按「待发送追问 →（≥2 条待发送追问时）`!all!` 批量项 → 笔记（标注 `笔记 · 选中转为追问`）→ 公式」排序，并对已在草稿中的条目附加 `✓ 已在草稿中` 提示。
  - **行内数学渲染与卸载**：候选标题与提示行支持 `$...$` 与 `\(...\)` 行内公式（`markdownMount(..., {variant: 'compact'})`），行离开缓存或浮层关闭/注销时调用 `markdownUnmount` 统一释放。
  - 浮层以 body portal（`.dshAnnoBangPicker`，`position: fixed`）渲染并按光标/编辑器位置自适应向上或向下避让；支持 `ArrowUp`/`ArrowDown`、`Enter`/`Tab`、`Esc` 与鼠标点击。
  - **防抖、候选校验与锚定**：`update()` 与 `onKeydown()` 同时校验 `sameTrigger && sameCandidates`，同一触发周期且候选列表未变时直接返回，避免无谓重建或错位；行按稳定 key 缓存在 `rowCache` 中复用，只有真正离开候选列表的行才卸载公式根；浮窗位置锁定在打开该浮层的 `!` 处，后续输入只增长 query，防止 `left` 随光标右跳，仅在滚动/缩放或新 `!` 时重新测量。
  - **IME 避让与修订安全替换**：监听 `compositionstart`/`compositionend` 与 `event.isComposing` / `keyCode === 229`，输入法组字期间关闭且不拦截按键；选中候选时通过 `sameTrigger` 核验会话、编辑器、shell、`draftRev`、`draft` 与触发区间无漂移，再经 `host.insertText` 按精确 `{start, end, draftRev}` 替换为 `!id! ` 并经 `scheduleComposerUxScan` 调度 chip 扫描。
- **左侧悬浮 Navigator**（`src/app-outline.js`）：
  - 优先锚定在 `[data-conversation-content]` 容器内（`.dshAnnoOutline.is-anchored`，`position: absolute; left: 12px; z-index: 7`），不可得时兜底为 body 级固定定位（`position: fixed; z-index: 20`），并自适应避开底部输入框，不侵入正文 DOM。
  - **收起态（`40px` 轨道）**：由 `computeRailTicks` 映射各轮次刻度（随滚动同步高亮当前活跃轮次 `.is-active`）与三色批注点（蓝色待发送追问 `pending`、绿色已发送追问 `sent`、琥珀色私人笔记 `note`）；已收藏轮次叠加 `.is-starred`（`--dshAnnoStarBar`）；未加载历史轮次通过宿主 `turnOutline` 投影展示为较细较暗刻度（`.is-unloaded`），点击时触发 `loadThrough(seq)`/`consumeOlder()` 加载跳转（加载中脉冲 `.is-busy`）；点击刻度/批注点直达目标，右键批注点呼出 Reader。轨道容器（`.dshAnnoOutlineTicks`）上下内边距对齐官方 `1px`（`OUTLINE_RAIL_INSET = 1`），`positionRail` 从 `[data-conversation-scroll]` 向 `railEl` 转发官方 `--dsh-conversation-viewport-height` / `--dsh-composer-height` 变量（缺失时由 `clientHeight` / `composerSeat` 推导，稳态零重复写）以计算最大高度（回退 `100dvh` / `152px`，并以 `420px` 与 `100%` 钳制），并对齐官方 `TurnNavigator` 的固定步距滚动跟随与边缘渐变机制（`computeRailFollowScroll` / `syncTickViewport` / `updateTickFades`）：首次挂载或轮次数量/视口高度变化时以 `instant` 将活跃刻度居中，页面滚动导致活跃轮次超出上下 `24px` 舒适渐变带（`OUTLINE_FADE_PX = 24`）时按 `preferredRailScrollBehavior()` 平滑居中跟随；指针悬停轨道或卡片期间（`railPointerInside` 或 `:hover`）暂停自动跟随以免从指针下跑偏，移出时若活跃轮次已变化则补同步；轨道溢出上下两端动态挂载 `.is-fade-top` / `.is-fade-bottom` 的 `24px` `mask-image` 渐变遮罩，且轨道/卡片内部滚动在 `onScroll` 中按 `railEl.contains(event.target)` 隔离，不触发正文 `syncScroll`。
  - **展开态（`280px` 浮窗，`left: 26px` 贴近轨道）**：悬停轨道或点击把手展开，由 `buildOutlineTree` 构造 `轮次（首行摘要 + 轮次收藏星标，持久化于 dsh-annotate/v1/starred-turns/<sessionId>）→ 穿插的后续用户输入（humanInputs）与助手 H1/H2/H3 标题 → 内嵌追问回复与批注` 结构；同一节点下批注达到 `outlineCollapseThreshold`（默认 `12`，范围 `1–50`）条时默认折叠为计数徽章展开开关；轮次回复与输入摘要长度受 `outlineResponseLimit`（默认 `120`，范围 `40–400`）控制。批注 pill 移除原生 `title` 属性并接入 `app-overlays` 的悬停预览（`.dshAnnoTip.is-outline-preview`，受 `enableOutlineHover` 与 `hoverDelayMs` 控制，默认 `350ms`，无冗余 ID/轮次标题行，按 `hoverContextLimit` 经 `truncateMathSafe` 安全裁剪原文/公式并在下方以分隔线展示非空笔记/追问；预览内原文、公式与笔记同样使用正文主色 `var(--dsw-alias-label-primary, inherit)`，不降 `opacity`，层级只由字号与分隔线体现）；提供「全部 / 仅批注」过滤切换与图钉固定按钮（「固定 / 已固定」，未固定时移出延迟 `180ms` 收起），点击节点平滑滚动定位、右键批注呼出 Reader。卡片已展开当前活跃轮次且列表溢出、指针未悬停时（如固定长单轮多标题卡片），`updateActiveHeading` 将超出上下 `12px` 边距的活跃标题自动居中滚入可见区（并以 `headingFollow` 去重）。
  - **点击稳定性与悬浮联动**：`cardPointerDown` 在指针按下期间延迟树 DOM 重建、`treeSignature` 去重跳过稳态重绘、`scheduleCloseHover` 与 `app-overlays` 悬停卡片联动（指针移入浮窗时暂缓关闭大纲卡片，点击/右键/关闭卡片时立即关闭并卸载 React 根）。
  - **锁定、忙态与指针守卫**：未加载轮次的 `loadThrough(seq)` 若解析为 `false`（宿主明确拒绝），立即 `setBusy(null)` 退出，不空等 55×60ms 的重试窗口；非刻度跳转（`jumpToItem` / `scrollToElement` / 追问输入按钮）先 `clearNavLock(false)`，非编辑区的滚屏按键（`PageUp`/`PageDown`/`Home`/`End`/方向键/空格）与 `wheel`/`touchstart` 经 `onReaderScrollIntent()` 提前解除活跃轮次锁定（默认 `OUTLINE_NAV_LOCK_DELAY = 700ms` 的保持窗口），避免点击后轨道高亮被锁住；`cardPointerDown` 除 `mouseup`/`pointercancel`/`blur` 复位外，另挂 3000ms 守护定时器（`OUTLINE_POINTER_GUARD_KEY`，`OUTLINE_POINTER_GUARD_DELAY`），指针事件丢失时避免重建延迟永久锁定。
  - **官方 `TurnNavigator` 可逆隐藏开关**：通过纯函数 `findOfficialTurnRail(root)` 定位宿主官方轮次导航（`<nav>` 内含 `button[data-index]`，排除插件自身、侧栏、正文流与输入框等区域），隐藏时仅设置可逆属性 `data-dsh-anno-hidden-rail="1"`；默认开启隐藏并持久化于 `localStorage` 键 `dsh-annotate/v1/hide-official-outline`（`1`/`0`），大纲头部提供切换开关（「恢复官方预览 / 隐藏官方预览」），切换会话或插件注销时清除该属性。
- **提交 Enter 的 IME 守卫**（`src/app.js` `onKeyDown`）：仅当 `event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !event.shiftKey` 时才在宿主 keymap 之前同步跑一次 `composer.scan()`；部分输入法在 `compositionend` 后仍上报 `keyCode === 229`，双条件同时校验确保组字提交不会误触发发送前的芯片扫描。
- **追问跳转与静默 Toast 策略**（`src/app.js` / `src/app-overlays.js`）：
  - `createAnnotationJump` 与 `createFormulaJump` 共享折叠区展开逻辑（`isCollapsedBox` / `collapsedDisclosureOf` / `revealCollapsedTarget`）与 `jumpEpoch` 取消机制（新跳转自动作废旧重试链）；未加载历史轮次通过 `loadThrough(seq)` 加载；已带 `STAMP_ATTR` 的多批注行若缺失目标标记（如 `6-3`），先调 `dropRowStamp(row)` 再触发 `decorateAll()` 强制重刷以恢复缺失标记；目标仍未就位时最多重试 8 轮后回退到可见消息行，仅在轮次未加载或折叠展开失败时弹出 toast。
  - **静默 Toast 策略**：仅在失败、降级、操作拦截（选区复制降级、剪贴板失败、多批注双击歧义、已发送追问不可双击删除、未加载提示）与侧栏显式复制确认时弹出 toast；常规操作（单击标记/角标、解绑胶囊、外部点击暂存）不弹提示。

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
- CRLF 归一化后优先进入 `normalizeLegacyFences`，规范化列表与围栏同行的畸形语法；若该行本身已是**外层合法围栏开闭**，则整段围栏内部原样跳过，跳过列表化改写。
- 保护代码块、公式块、缩进块与表格，其内部内容严格保持不变。4 空格或 `Tab` 缩进的代码行优先于 `$$` 判定，缩进行里的 `$$` 不会被误认成数学块开启；围栏闭合允许 `fenceIndent + 3` 个前导空格，列表项内开启的围栏在自身内容列收尾时即可闭合。
- 行首 `$$` 仅在**非转义**且**不在行内代码中**的分隔符计数为奇数时开启数学块（`mathDelimiterCount` 忽略反引号代码段与被反斜杠转义的 `$$`）；偶数计数（如 `$$E=mc^2$$ 已知`）表示同行自闭合，不吞后续行。
- 普通正文行末自动补充双空格硬换行，并对普通文本中孤立的 `<` 符号转义以防被 XSS 过滤器吞没：`escapeHtmlAngles` 跳过成对的行内 `$$...$$` 与行间公式区间，且**未配对**的反引号按字面文本输出（不当作代码段开头），保证其后的 `<Tag>` 仍被转义。

### 10.5 渲染器挂载与生命周期
- 通过官方 `MarkdownText` 与独立 React 根挂载各文本段与引用块。
- 遇到渲染异常时由 `RichBoundary` 兜底降级为 `.dshAnnoRichFallback` 纯文本展示。
- 结合会话切换、插件注销进行 React root 释放与原生气泡恢复。

## 11. 公式 Clip（`!Fn-m!`）

助手回复中的行间公式自动获得稳定编号，模型与用户都可用 `!F{轮次}-{序号}!` 回指。编号在 Host 投影与前端 DOM 两侧必须逐条一致。

### 11.1 Host：`annotateFormulas` 投影、静态规则与按需上下文

- **提取器**：客户端 `src/core.js` 与宿主 `index.mjs` 的 `extractDisplayFormulas` 保持一致，逐行扫描成对且未转义的多行 `$$` / `\[` 与 ` ```math ` / ` ~~~math ` 围栏，跳过行内代码与非数学围栏；`formulaLeadSummary` 通过私用区占位符（`\uE000M...\uE001`）保护行内公式（`$...$` / `\(...\)`）不被 Markdown 清洗规则破坏，再经 `truncateMathSafe` 安全截断至 ≤360 字（绝不劈开行内公式）。与宿主 `mathCompatibility.ts` 对齐的定界规则：
  - `\[` 是**流式**定界符：只有同行闭合（`\[...\]`）或独占行首时才开启多行块；正文前置了文字的 `\[` 不开启多行块，扫描越过该定界符继续，不会吞掉后续段落。
  - 带前置/后置正文的裸 `$$`（以及 `\[`）与行中的裸定界符在多行搜索中**遇空行或代码围栏即放弃**（`aborted`），恢复逐行扫描（`cursor` 前移而非吞到文件尾）；只有独占整行的 `$$` 才作为真正的流式开启符。
  - 多行闭合搜索先经 `maskInlineFormulaCode` 遮罩行内代码，代码段里的 `$$` / `\]` 永远不会提前闭合数学块。
- **会话投影**：`annotateFormulasProjection`（key `annotateFormulas`，`stateVersion: 3`）按事件折叠——`turn/start` 记录该轮分页 `seq`；`assistant/message` 按 `data.turn` 对每个 `text` 块依次编号，`seq` 用于未加载轮次的分页定位，`messageSeq` 记录消息事件位点。无公式时返回同一 state 引用，wire 视图不抖动；`stateSchema` 与 `wire.viewSchema` 严格校验 id、位置与文本。
- **静态提示词段**（name `dsh-annotate:annotation-reference`，order 9000，`interpolate: false`）：固定两行英文。第 1 行：回答批注里的用户评论，每段连续回答只在开头原样写一次当前 ID，不用历史 ID，不加括号、反引号或链接，也不编造编号。第 2 行：公式由插件编号；关键推导公式用独立、未缩进的 `$$` 块，两个定界符各占一行。回指旧公式时原样写已知 ID（例如 `Substitute !F2-1! into !F1-2!`），没有已知 ID 则以内容指明公式，不猜编号。文本静态、无逐会话变化，不扰动提示词前缀缓存。
- **按需动态上下文**（order 9050，`dsh-annotate:formula-clips`）：只有会话存在公式时才输出 `Available formula clips…`；当 `formulas.length <= 60`（`FORMULA_CONTEXT_WINDOW = 60`）时走短路直接全量列出，超出时覆盖最近 60 条以及用户最近 5 条消息中显式引用且仍存在的 id；TeX 空白折叠、截断 140 字符；无公式时返回空串，零 token 成本。宿主将 `systemPrompt.context` 投影进当步 runtime-context 用户消息（`<system-reminder>`）而非 system 正文。
- 宿主缺少该投影时客户端退化为纯 DOM 编号，功能不中断。
- **已知边界限制**：提取器按「成对定界符」计数，而宿主 `math()` 只在公式**起于行首且止于行尾**（或独占整段/标题）时渲染 `.katex-display`。以下形式会被投影多算：正文中的行内 `$$b$$`（如 `前面 $$b$$ 中间`、`$$x$$ 尾巴`、`**$$x$$**`、同行 `$$a$$ $$b$$`）、缩进代码块里的 `$$x$$`、以及 KaTeX 无法解析的 TeX（宿主渲染为纯文本）。`test/refactor-gui-renderer.py` 用同版本真实 `MarkdownText` 逐条固定这份判定矩阵（`.screenshots/refactor/evidence/renderer-matrix.json`）。这类轮次由 §11.2 的绑定守卫降级为「不可绑定」而不是错绑；本轮不切换提取口径（历史轮次的编号口径保持不变），需要稳定编号时让每个行间公式独占一行。

### 11.2 客户端注册表：投影与 DOM 合并

- `collectDomFormulas` 只扫描已 settle 的助手行（`[data-chat-flow-kind="assistant"|"assistant-step"]`，带 `data-chat-node-key`/`data-chat-turn`），按轮次内文档顺序编号。
- 排除集 `FORMULA_EXCLUDE_SELECTOR` 覆盖 `[data-variant="think"]`、`[data-chat-group-part="reasoning"]`、`[data-chat-flow-kind="tool"]` 与插件自己的 `.dshAnnoQuoteBlock`/`.dshAnnoTip`/`.dshAnnoReader`。**不排除 `[data-step-process]` 容器本身**：折叠布局中若中间步骤正文落在其中，它仍是 Host 统计的助手正文；思考链与工具输出由上述精确选择器单独排除。无论宿主将助手回复渲染为 `groupPart="response"` 的独立行，还是置于折叠中间步骤内，该规则均保证两端编号口径一致。
- `buildFormulaMap` 合并 Host 投影与 DOM：投影拥有 ID、TeX 与引用元数据（`seq`/`lead`/`messageSeq`，未加载轮次也能解析），DOM 只提供 `element`、`messageKey` 与该行对应消息的事件 `seq`，并且**只在两侧描述同一组公式、顺序也相同**时才绑定。核对分三层：
  1. **来源**：`collectDomFormulas` 通过 `formulaRowEvidenceResolver()` 从 ChatSnapshot 节点取该行的 `assistant/message` 事件 `seq`（只认 `data.finalNode.seq`，且要求 `finalNode.messageId` 为非空字符串；`node.seq`、`location.atSeq` 等视图坐标不作证据），与投影条目的 `messageSeq` 对应。两侧都有证据的消息才比较；某条缺证据只让**该条**不绑定，绝不降级整轮、也绝不按轮次兜底配对。
  2. **序列**：同一消息内要求投影与 DOM 的**整串有序 TeX 序列**长度相同且逐位相等，才整体绑定。理由：DOM 编号来自逐 `.katex-display` 遍历，只要宿主多算一条（行内 `$$b$$`、缩进代码）或少算一条（不可解析 TeX），或该消息的行尚未挂载完整，两侧序列就会不等；同一消息内出现重复公式时同样只按序列位置判断，不做按值匹配。
  3. **可证性白名单**：`formulaDisplayUnambiguous(messageText)` 接受两类 `$$` 公式。顶层公式不缩进，单行必须是完整的 `$$…$$`，多行的两个 `$$` 定界符必须各自独占一行，块体不能再含 `$$`，块体允许任意续行缩进。列表项公式必须由列 0 的真列表标记（`[-*+]` 或 `数字[.)]` 后接一个 ASCII 空格）引出，开、闭定界符与公式体的缩进必须严格等于该列表项的内容列（`- x` 为 2，`1. x` 为 3），定界符之间不得出现围栏、主题分隔线、新列表标记或额外定界符；同一项可连续放多块公式，定界符前后可接对齐的续行文字。列表标记行自身的 `$$`、空行后直接开始的公式、0–3 空格缩进的嵌套列表标记、Tab 缩进、比内容列更深的缩进（缩进代码）、跨列表项的块一律不可证。普通标题、列表、引用和缩进正文可以与顶层公式共存；若定界符出现在这些行上，或出现可能嵌套的围栏，整条消息视为不可证。HTML 检查只豁免单行 `[标签](</绝对路径>)` 的尖括号目标，标签与原文的定界符检查不变。正文行内 `$$`、一行多个公式、强调包裹、行尾带正文、`\[…\]` 家族、`math` 围栏、info 含反引号的 backtick 围栏、原始 HTML 片段、空源文本、未闭合围栏或公式块仍不可证；仅非 math、无缩进闭合的顶层代码围栏按不透明区跳过。不可证时，整条消息不挂角标，保留旧 ID 与投影 TeX。
  - 不一致即**不绑定**：引用仍按投影 TeX 打开 Reader（内容正确），相关元素不出现角标，也绝不从 DOM 另派一个默认编号。
  - `null`/`undefined` 表示宿主投影服务缺失，此时保留纯 DOM 编号的历史回退；**空数组 `[]` 是「权威但零条」**，不得给 DOM 元素自行派号。
  - 同一条消息的 `messageText` 取快照节点的文本块（`assistantNodeTextOf`）；拿不到文本即视为不可证。
- 结构共享：store 的记录按不可变对象处理（变更替换被触碰的记录并换掉 `items`/`counters` 容器），`snapshotData`/`restoreData` 只复制容器，因此一次装饰或一次写入不会深拷贝整份记录集。
- 角标与版式：`--dshAnnoAccent`（固定品牌蓝 `#2d99ff`；宿主 `--dsw-alias-brand-primary` 在 DSH 暗色主题下是中性灰白，不可复用）与 `--dshAnnoFormula` 定义在 `body` 上，后者借此继承宿主 `--dsw-*` 变量；`--dshAnnoFormula` 在 `body` 先声明浅色降级 `#0891b2`（避免不识别 `light-dark()` 的旧引擎因自定义属性 IACVT 失效），再经 `@supports (color: light-dark(#000, #fff))` 升级为 `light-dark(#0891b2, #38bdf8)`，并由 `body[data-ds-dark-theme]` 显式覆写为 `#38bdf8` 作为暗色兜底。`decorateRowFormulas` 给 `.katex-display` 写入 `data-dsh-anno-formula-id`、`dshAnnoFormulaHost` 与可逆 `sup.dshAnnoFormulaTag`（`opacity: .92` / hover `1` 的青蓝纯文字角标，`font-size: 10.5px`、`padding: 0`，无 `background` / `border` / `border-radius`，hover 仅提升 `opacity` 并加 1px 下划线）；正文引用 `.dshAnnoFormulaRef`（及 `.dshAnnoUserTag` / `.dshAnnoReplyTag` 上的同名变体）沿用同一青蓝纯文字口径：`font-size: .9em`、`font-weight: 500`、`padding: 0`、无底色与边框，hover 加下划线。挂载 `.dshAnnoDisplayTags` 的公式容器（`.katex-display.dshAnnoFormulaHost` 与 `.dshAnnoAtomic.katex-display:has(> .dshAnnoDisplayTags)`）采用纯 CSS Grid 双栏 `leqno` 布局（`grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 8px; overflow-x: visible; overflow-y: visible;`，栏间仅以 `column-gap` 分隔、无显式分割线）：第 1 列（`.dshAnnoDisplayTags`，`position: static; flex-direction: column; gap: 3px;`）纵向固定角标组（无 `margin-left` 偏移），第 2 列（`> .katex`，`min-width: 0; overflow-x: auto; overflow-y: hidden; text-align: center;`）承载公式居中展示与超宽独立横向滚动（`.dshAnnoFormulaHost` 与 `:has(> .dshAnnoDisplayTags)` 上已批注且无原生 `\tag` 的公式均对 `> .katex` 设 `justify-self: center` 以贴合下划线宽度；含 `.katex-tag`/`.tag` 时保持铺满第 2 列使右侧编号对齐）。统一虚线对右栏 `> .katex` 的测量、带 `\tag` 的 `grid-column: 2 / 3` 兜底对齐及 `decorateRowFormulas` 触发重算见 §6。无 `.dshAnnoDisplayTags` 的普通 `.katex-display` 保持原样式不变；流式行跳过，settle 后补齐。

### 11.3 悬停、跳转与 Reader（方案 C）

- **悬停**：`mouseover` 委托识别正文引用、源角标与输入框 chip；受 `enableFormulaHover` 与 `hoverDelayMs`（默认 `350ms`）控制弹出 `.dshAnnoTip.is-formula`，仅展示 `lead` 上下文与公式预览（不输出重复的 ID/轮次标题行）：当存在 `lead` 上下文时按用户偏好（`readHoverContextLimit()`，默认 180 字）经 `truncateMathSafe` 安全裁剪后渲染紧凑 `.dshAnnoTipLead` 块（支持行内公式/Markdown 紧凑渲染），无 `lead` 时不渲染空头部容器；下方紧接正文用宿主官方 Markdown/KaTeX 渲染 `$$…$$`，渲染失败降级为纯 TeX。预览内的上下文正文与 KaTeX 公式统一使用宿主正文主色 `var(--dsw-alias-label-primary, inherit)`，不降低 `opacity`、不使用 `--dsw-alias-label-secondary` 作为正文或公式颜色，层级只由字号与分隔线体现。宿主官方 `MarkdownText` 的 compact 根（`[data-markdown-variant="compact"]`）自带 `--dsw-alias-label-tertiary` 前景色，其声明落在被挂载的子元素上、优先于卡片继承色，因此 `.dshAnnoTip` 内以加倍的属性选择器把它改回 `inherit`，否则导语/原文/笔记会比同卡公式偏灰。浮窗通过 `placeTip` 执行四向零重叠自适应定位，并挂载 `ResizeObserver` / `rAF` 在 KaTeX 异步撑开高度后自动重排位置；提前移出、点击、滚动、`Esc` 或切换到另一条都会取消/关闭，指针进入浮窗本身保持打开。
- **左键跳转**：先关闭预览。`createFormulaJump` 优先找实时 `[data-dsh-anno-formula-id]`：可见则 `scrollIntoView` + 1.4s 闪烁；若目标无盒（折叠的 `[data-step-process-body]` 或 `[data-turn-process-hidden]` 行），先点击其 disclosure（步骤组 `button[aria-expanded="false"]` 或 `button[data-turn-process="N"]`），每 300ms 重试、最多 8 轮，再落位闪烁；目标尚未挂载时用投影 `seq` 调 `loadThrough(seq)` 分页，装饰后落位。`jumpEpoch` 确保新跳转立即作废旧重试链，展开只点一次，已展开的 header 不会被切换关闭。
- **右键 Reader**：`formulaReaderItem` 生成围栏 TeX 锚点（`kind: math`、`formula: true`）交给 Reader，未加载轮次用投影 TeX `fallbackMarkdown` 兜底；与批注条目共用 `Esc`、显式关闭按钮与再次右键关闭的契约。
- **反向入口**：源角标左键跳转到最近**已发送**引用（`referenceEntries(id)[0]`）；右键直接打开 Reader。

### 11.4 输入框 `!` 补全与发送 codec

- `!` 补全候选在批注之后追加公式：`f`/`f3`/`f3-2` 等 ID 前缀只按公式编号严格匹配（`f3` 中 `F3-*` 先于 `F30-*`），普通关键词才按 id、轮次、`lead` 与 TeX 模糊匹配；插入后成为原生化 chip（`data-composer-chip="annotate"`），与追问引用共用插入、去重与删除链路。公式候选在浮层内另外渲染行间公式预览（见 11.5）。
- 发送时 codec 只写回 `!Fn-m!` 原文，不展开 TeX；未知或失效 id 保持字面文本，不生成死链。

### 11.5 `!` / `!F` 补全中的行间公式与原生输入芯片

- **输入栏保持原生短芯片**：`[data-composer-chip="annotate"]` 内不挂载任何插件容器，也不写 `data-dsh-anno-formula-chip`；`createChipDock(host, lifetime, removeOccurrence)` 只负责按 `occurrenceId` 定位 body 级 `×` 按钮，并通过外层属性 `data-dsh-anno-chip-kind="formula"`（在 `refreshChipDock` 与 `stripTitles` 中同步，零触碰宿主 React Portal 子树）配合 CSS 隐藏默认会话 SVG 图标、用 `::before` 展示 `∑` 数学符号与公式青蓝色（`var(--dshAnnoFormula)`），以区分普通批注芯片。芯片编号从原生文本以 `/(F\d+-\d+|N?\d+-\d+)/` 解析，公式芯片删除按钮的 `aria-label` 为「移除这条公式引用」。
- **浮层内行间公式**：候选 `kind === 'formula'` 且 `item.tex` 非空时，左侧第 1 列仍是 `span.dshAnnoBangPickerToken`（`!Fn-m!`），第 2 列渲染 `div.dshAnnoBangPickerFormula[data-dsh-anno-picker-formula="1"]`，通过宿主官方 Markdown/KaTeX 调用 `markdownMount(el, '$$\n' + tex + '\n$$', {variant: 'compact'})`；返回 `false` 或渲染器缺失时降级为纯文本 label，仍可辨认。含公式候选的弹窗加 `.has-formula`，宽度放宽到 `420px`（仍受 `calc(100vw - 16px)` 约束）。
- **候选文字与公式主色**：弹窗底墨为 `--dshAnnoUiInk`（`--dsw-alias-label-primary`），提示行（`.dshAnnoBangPickerHint`，字号 `11px`）与候选 KaTeX（`.dshAnnoBangPickerFormula` / `.dshAnnoBangPickerLabel` / `.dshAnnoBangPickerHint` 内的 `.katex`）同样取该主色，不降 `opacity`、不使用 `--dshAnnoUiMuted`，层级只由字号体现；`!Fn-m!` 标记仍保留各自语义色（公式青蓝、笔记琥珀、已插入 `--dshAnnoUiMuted`）。宿主官方 `MarkdownText` compact 根（`[data-markdown-variant="compact"]`）自带的 tertiary 前景色由 `.dshAnnoBangPicker` 内加倍属性选择器改回 `inherit`，避免挂载后的候选文字被压成灰色。
- **提示行**：`candidate.inDraft` 时显示 `✓ 已在草稿中`（有 `lead` 时拼接 ` · lead`），否则显示 `item.lead`，都没有时显示「行间公式」。
- **版式与横向滚动**：`.dshAnnoBangPickerFormula` 左对齐、`min-width: 0`、`overflow-x: auto`、`overflow-y: hidden`、`scrollbar-width: thin`，超长公式出现 4px 细滚动条（`::-webkit-scrollbar-thumb` 取公式主题色 35% 混合）；同时用 `!important` 消除 KaTeX `.katex-display` 的居中/外边距（`margin/padding: 0`、`text-align: left`）并令 `.katex`/`.katex-html` 左对齐，公式贴左且无左侧多余 margin。该滚动条区域不拦截 `mousedown` 默认行为，且拖动期间的 `focusout` 不关闭浮层；其余区域继续 `preventDefault` 以保住输入框焦点与光标。
- **零闪烁的行复用与锚点锁定**：候选行以 `kind:token:inDraft:tex|label` 为 key 缓存在 `rowCache`，`show(context)` 优先复用命中行的现成 DOM 节点（已渲染的 KaTeX 子树原地保留，不重新 `markdownMount`）；本次不再出现的旧缓存行才 `markdownUnmount` 并移出缓存，`close()`/`dispose()` 统一卸载全部剩余公式根。行监听器每行只绑定一次，复用时更新 `entry.candidate`/`entry.index`，不重复挂载事件。`update()` 在 `popup && sameTrigger(displayed, context) && sameCandidates(displayed.candidates, context.candidates)` 时直接返回，`input`/`selectionchange`/`keyup` 的重复刷新不会销毁重建 DOM。浮窗首次打开时记录 `anchorRect` 与 `anchorOrigin`（会话、编辑器、`!` 起点），同一触发周期只增长 query 不再重测光标，因此 `left` 不随输入右跳；只有新 `!`、`scroll` 或 `resize` 才重新测量并在 `close()` 时清空锚点。键盘 ↑/↓、Enter/Tab 插入与鼠标悬停/左键选中行为不变。

## 12. 性能与渲染稳定性机制

针对包含大量 KaTeX 公式（数千个节点）与长对话的数学密集型会话，插件在以下五个层面减少主线程扫描开销并避免首帧闪烁：

1. **TreeWalker 剪枝与正则精确短路**（`src/decorations.js` / `src/app.js`）：
   - `src/decorations.js` 的 `decoratableTextNodes`（及 `decorateUserRichTags` 链路）使用 `NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT` 组合过滤器，对匹配 `DECORATE_SKIP_SELECTOR`（`pre,.katex,math,svg,.dshAnnoOwn`，源自 `src/core.js` 的 `OWN_CLASS = 'dshAnnoOwn'`）的容器节点在 `acceptNode` 阶段直接返回 `NodeFilter.FILTER_REJECT`，跳过整棵 KaTeX/SVG/代码块子树，避免对上万个公式内部字形节点逐一执行 `.closest()`。
   - `src/app.js` 的 `hasUntaggedReply` 与 `assistantRowNeedsDecorate`（与 `decorations.js` 共用 `DECORATE_SKIP_SELECTOR` 和 `TOKEN_SHORTCUT_RE` `/!(?:F?\d+)-(\d+)!/`）在进入 TreeWalker 前先对 `row.textContent` 做精确正则短路：普通文本中的阶乘号（如 `n!`）不会触发任何 DOM 遍历。
2. **稳态 O(1) 巡检守卫**（`src/app.js`）：
   - 900ms 周期自愈巡检（`decorateAll({safety: true})`）引入 `canSkipSafetyDecorate` 与 `rowStableCheck` `WeakMap` 缓存；当会话未发生结构变化且已打 `STAMP_ATTR` 的行摘要未变时，跳过全量扫描与重装。
3. **流式行整行跳过**（`src/app.js`）：`decorateAll()` 对 `isStreamingRow(row)` 的行直接 `continue`，省掉装饰遍历并保证宿主仍独占这些文本节点；`transcriptDirty` 与 `lastDecorateGuard` 的失效语义不变，settle 后一次补齐。
4. **Navigator 稳态跳过与单次测量**（`src/app-outline.js`）：
   - `outline.refresh()` 通过 `buildRefreshState` + `sameRefreshState(lastRefreshState, nextState)` 在稳态下直接跳过 `collectTurns`；缓存签名除 DOM 根、投影签名、store 版本与首尾轮次键外，还纳入 `scroller` 的几何尺寸签名（`Math.round(clientHeight) + ':' + clientWidth + ':' + scrollHeight`）——设置页、侧栏、锚定胶囊条与输入框增高都会改变滚动视口却不触发 `window.resize`，几何入签名后这类变化必定触发重算；同时 `onResize` 调 `scheduleRefresh(150, true)` 强制刷新，避免窗口缩放后沿用旧度量。稳态下仍是 0 次 `heading` 遍历/测量。
   - `renderTree` 通过 `treeSignature` 跳过稳态 DOM 重建，且 `collectTurns` 内部通过单次 `measureScrollerMetrics(scroller)` 复用视口度量，避免对每个标题逐一触发 `getBoundingClientRect` 强制回流。
5. **零闪烁即时渲染路径**（`src/app-session.js` / `src/app.js` / `src/core.js`）：
   - **即时用户行渲染**：`app-session.js` 的 `onMutations` 在捕获到新用户消息行时，直接在 mutation 微任务内同步调用 `actions.decorateUserRows()`，不等待 120ms 节流。
   - **微任务富文本装饰**：`app.js` 的 `scheduleRichDecorate()` 在 `Promise.resolve().then(...)` 微任务中立即执行 `decorateRichRoots()`（React commit 后、浏览器首帧绘制前完成公式引用替换），同时保留 `lifetime.frame` 作为兜底。
   - **同步输入框扫描**：`scheduleComposerUxScan(composer)` 先同步调用 `composer.scan()` 使刚插入的 `!id!` 在同一事件栈内转为原生 chip，再保留异步 `scheduleChipScan` 处理延迟提交。

## 13. 已知边界

- **非公式定界符不进入复制结果**：正文选中粗体/斜体/删除线/行内代码/链接/标题/列表/引用时只输出纯文本；代码不包裹围栏、语言或容器前缀，与批注 quote 共用同一投影，属于产品设计决策。
- **公式局部复制仅限行间公式**：行内公式保持原子（拖选一个字符即复制整式），只有 `.katex-display` 的部分拖选才输出局部可见文本。
- **工具条手势**：左拖选区由宿主 Quote text 消费；插件菜单在有效助手选区的右键上出现。无选区、跨消息或非助手正文的右键不接管，保持浏览器默认菜单。官方 interaction registry 缺失时回退为拖选后的插件自有工具条。
- **公式局部复制的映射边界**：宿主使用 KaTeX 0.18 系（跳过 `.katex-tag` 与 `.tag` 编号元素）。只支持能由有限字形表核对的命令与结构（常见希腊字母、运算符、上下标、分式、根式、`aligned`/`cases`/矩阵等）；`array`/`alignedat`/`alignat`（列格式未保留）、未知命令、或 DOM 字形与 TeX 叶节点不匹配时，不猜测局部源码：复制完整公式并由复制入口弹出「已复制完整公式」提示。`\tag{}` 编号不属于数学子式，局部复制不包含它；完整公式复制仍保留 `\tag{}` 源码。该能力不是完整 LaTeX 引擎，不承诺任意 KaTeX 公式都可局部映射。
- **原生交互控件优先导致的渲染降级**：包含原生按钮、`[role="button"]`、气泡内 extraBlocks 交互按钮或 `@` 会话引用卡片（`[data-ref-chip]`）的用户消息，为优先保障宿主原生控件，不进行 Markdown 与引用块富文本接管；此类消息保持宿主原生纯文本气泡展示。附件列表（attachments，位于 bubble 外部）与气泡内 extraBlocks 在真实环境下的共存排版尚未经过全面端到端验证。
- **畸形围栏处理范围**：`normalizeLegacyFences` 仅针对列表标记与代码围栏同行的畸形进行规范化，引用块同行的畸形语法不在规范化范围内。
- **语言支持范围**：UI 仅提供 `zh` / `en` 两种语言；`locale/*.json` 只本地化插件列表中的 `meta.title` 与 `meta.description`，文档本身不参与运行时切换。宿主语言服务缺失时退化为 `<html lang>` 与 `navigator.languages` 检测，非中英文语言一律按英文渲染；既无 DOM 也无浏览器上下文的环境（如 Node 单测）保持中文，以免宿主机器语言改变既有文案断言。
- **热切换可见范围**：插件自有的 Navigator、暂存条、补全浮层、侧栏、设置页与已打开的原文阅读器外壳在 `locale/change` 后立即重绘，且不重置阅读器位置与滚动条；已打开的笔记编辑器保留打开时的文案（避免切换语言打断输入），重新打开后随新语言渲染；阅读器内由宿主 `MarkdownText` 渲染的代码块「复制」等标签在挂载时取一次 `richLabels()`，因此在下次打开阅读器时随新语言生效；侧栏 Tab 标题与快捷键说明等由宿主渲染的文本在下一次宿主重渲染时更新，插件不强制宿主刷新。
- **未识别编号呈现**：手打的未识别 token 或尚未从持久层读取完毕的编号，按字面纯文本呈现，不会生成引用块；待数据加载或更新触发签名变更后，通过自愈周期平滑升级为引用块。
- **渲染器依赖宿主环境**：公式（KaTeX）与代码块高亮（Shiki）依赖宿主 `@deepseek-ai/dsh-client-ui-primitives/client` 子路径模块。在缺少该模块的环境中，插件自动降级为保留换行的纯文本容器（`.dshAnnoRichFallback`）。
- **自愈延迟**：宿主完全重渲染或重挂 bubble 后的自愈依赖 900ms 的周期 `tick`，最长自愈延迟在 ≤1 个 tick 周期内。
- **comment 只能在发送后回填**：宿主没有发送前拦截/提交钩子。pending 不显示 comment（侧栏只列编号与原文，hover 显示「待发送」），发送前写的文字不会进入记录；回填依赖用户消息节点进入 snapshot。
- **草稿改写限于 token 级编辑**：`rewriteDraftTags`/`unlinkOccurrence` 只服务于「仅解绑一个 token」、「`!all!` 一类显式触发的批量展开」与「删除记录时同步重排后续引用编号」；三者都经 `host.insertText` 按精确 `{start, end, draftRev}` 逐条替换，不使用 `setDraft`（后者会把光标带到末尾并丢失自定义格式）。草稿直接引用被删项、冻结阶段或 `draftProjection()` 不可用时仍拒绝删除并要求用户先移除引用（见 §2、§8）。
- **编号格式边界**：仅识别 canonical 编号（`N?\d+-\d+`），非 canonical 记录（如 `tNcM` 或纯数字编号）在 `load` 时被过滤且不提供自动迁移。
- **已发送追问无删除/编辑**：侧栏没有入口，双击下划线也不删除（只提示）；重新引用只能手打旧编号，在原来源回复轮下生成新序号记录并链接 `previousTags`，旧记录与其编号保持不变。
- **笔记复制是快照**：手打 `!Nn-m!` 时按当时的 anchor 与正文创建独立 question 副本；之后编辑原笔记不会更新已复制的追问，反之亦然。
- **快捷键可能静默缺失**：注册被宿主拒绝时只 `console.warn` 一次，需用户到「设置 → 快捷键」改绑；Web·Linux 与可选 `dsh-experimental-inspector` 冲突时该平台无默认键。
- **reader 只读已加载 snapshot（未加载公式除外）**：批注条目在未加载分页或已删除来源下显示不可用；公式条目对未加载轮次已支持通过 projection TeX `fallbackMarkdown` 渲染公式本身（仍不含完整回复上下文）；异步 Shiki 重建只覆盖当前 source。
- **写入失败可见，并发未解决**：`localStorage.setItem` 被拒（配额、隐私模式、抛错的存储桩）时变更回滚并向调用方返回 `false`，笔记编辑器/侧栏内联编辑保留输入并提示；但两个标签页各自持有内存快照时仍会后写覆盖先写（无事务、无 Web Locks），跨标签页并发写入不在本轮修复范围内。
- **卸载时不做流式判断**：`dispose()` 对所有行无条件 `unwrapRow`，这是单向拆解（插件自己的修饰节点、类与属性），不再有后续宿主写入需要保护；它也只在插件注销时执行一次，不属于流式改写。
- **统一虚线浮层只动插件自有节点**：`syncUnifiedUnderlines` 与 `ResizeObserver` 重算只增删 `.dshAnnoUnderlineLayer` / `.dshAnnoUnderlineSeg` 等插件自有浮层节点并读取几何，不改写宿主正文 Text，因此与「流式行零改写」的窄契约不冲突。
- **测试与安全隔离边界**：合成 fixture 使用严格 `ctx` 桩、伪造输入与静态白名单 server（无生产鉴权、真实 session、Lexical/IME 光标行为、真实多插件 owner 仲裁或服务端 RPC），不构成生产 `:3080` 端到端验收；自动化测试必须使用独立端口与隔离 profile，严禁读写生产 profile 或向 `:3080` 真实会话写入，本地截图、缓存与临时 profile 均不进入版本库。
