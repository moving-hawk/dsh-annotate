# dsh-annotate — 会话交接摘要

版本：**0.10.1**（2026-10-28）
仓库：`/home/zjh/Code/agent/dsh-annotate`（独立 git 仓库，分支 `master`）
最近提交：`fe5bc55`（阅读浮窗 + 提示词引用要求）

## 一句话

给 DSH Web 的助手回答加一层可持久化的批注：选中原文写注释，原文带虚线下划线与 `轮次-序号` 标签；批注历史在右侧栏按轮次折叠；输入框里用 `!2-1!` 引用批注，发送时展开成「编号 + 原文 + 注释」；宿主提示词要求模型在回复里引用对应的 `!2-1!`，客户端把回复里的 tag 渲染成可点标签。

## 当前用户可见行为（v0.10.1）

**创建与展示**
- 拖选助手正文 → 浮出「＋ 批注」→ 写注释（可空，Ctrl+Enter 保存）；保存后右侧栏自动打开。
- 原文显示虚线下划线 + 右上角上标 `2-1`；悬停下划线只显示 comment（宽度自适应，最高 260px，超出滚动）；上标没有 hover，左键跳原文。
- 同一处多次重叠：按区间聚类，默认显示最新一条；分组 tag 变琥珀色，右键下划线在历史版本间循环。
- 单击下划线编辑：未发送原地改；已发送生成**当前轮新批注**，旧批注保留，新批注带 `历史批注：!2-1!` 链。

**右侧栏「批注」标签页**
- 历史轮次在上、默认折叠并显示条数；当前轮次在最下、默认展开。
- 条目：编号（可点跳原文）、添加时间、原文、注释；相互重叠的条目底部列「重叠 2-1」琥珀 tag，点击切换。
- 右键条目：上方/下方自适应打开整轮正文的阅读浮窗；再次右键同一条目、右键浮窗内部关闭。
- 待发送可编辑/删除；已发送只读，✎ 会生成当前轮新批注。

**输入框**
- 不再自动插入批注块，也没有数量气泡。
- `!2-1!` 变成官方 reference chip；右键芯片打开阅读浮窗；发送时由 codec 展开成 `!2-1! “原文” — 注释`。
- 批量引用：`!all!`（当前轮待发送全部）、`!2-*!`、`!2-[1,3,5]!`、`!2-[1-3]!`。
- 发送后：被引用的编号不变；当前轮未引用的待发送批注重编号到下一轮（未发送编号安全重排）。
- 发送出去的用户消息里 `!2-1!` 渲染为蓝色芯片，后面引文变斜体 + 左侧强调线；芯片可右键预览、左键跳原文。

**阅读浮窗**
- 520px 宽、120–260px 高、可滚动；打开时自动滚到被批注段落并高亮。
- 鼠标移入不关闭；只有再次右键触发源或右键浮窗内部关闭。
- 顶部 grip 可拖动，位置记忆（`state.readerPos`），方便对照预览打字。

**提示词**
- 宿主 `index.mjs` 注册静态 section：回复针对批注时必须在对应句子/段落开头写 `!N-M!`，逐条引用、不得编造。
- 客户端把回复里的 `!N-M!` 渲染成 `.dshAnnoReplyTag`；实测真实回复出现 3 个 `!2-1!` 并渲染成功。

## 架构

```
lib/client.js     浏览器 bundle（手写 CJS factory, window.__ModuleLoader__.load）
index.mjs         Node 半侧：ctx.systemPrompt.section(...)
cordis.patch.yml  bundle 层插入插件行
install.sh / uninstall.sh / scripts/select-bundle.mjs
test/             纯函数单测 + Selenium 验收脚本
README.md / DESIGN.md / SUMMARY.md
```

客户端内部（`createApp`）：
- **Store**：per-session localStorage `dsh-annotate/v1/<sid>`；items + 旧 block；`renumber`、`markSent`、订阅。
- **锚点**：`messageKey`、`role`、`sourceTurn`、`quote`、`prefix/suffix`、`offset`、`blockIndex`、`heading`、`context`（所在段）、`messageText`、`turnText`（整轮 assistant 文本）。
- **装饰器**：mark/sup；重叠聚类；`clusterPicks` 右键循环；用户消息 tag（`decorateUserTags`）；回复 tag（`decorateReplyTags`）；MutationObserver + 定期安全重装饰。
- **选择/编辑**：选区浮条、浮动编辑器（new/edit/revise）。
- **右侧栏**：`ctx.sidebarRightTabs.register` + `sidebar.right.pane.tab` slot，React body。
- **引用芯片**：`ctx.inputTriggers.registerSource({trigger:'@', name:'annotate', codec})`；`shell.insertReference`；`!...!` 扫描；批量表达式用 `slash/input-insert-text` 展开。
- **跳转**：`attemptJump` 最多 8 次，展开折叠分组 / 点「加载更早」/ 滚到顶，找到后 flash。
- **阅读浮窗**：`showReader/toggleReader`，`readerPos` 记忆。

## 关键决策

- 编号 `轮次-序号`，`N` 是发送轮次（创建时 = 最后一轮 + 1）。
- 引用文本统一 `!N-M!`（不用 `[N-M]`，避免与 markdown/数组撞）。
- 只有被引用的批注才发送；未引用批注留在侧栏。
- 重叠不拒绝：聚类 + 默认最新 + 右键历史 + 琥珀色。
- 已发送不可改；编辑生成当前轮新版本。
- 预览全部走右键；hover 只服务于下划线 comment。
- 系统提示词是静态段，不逐轮变化，KV cache 影响小。

## 测试方式

- `test/pure.test.mjs`：编号、块格式、草稿剥离。
- Selenium（系统 Firefox / geckodriver）脚本：
  `gui_flow.py`、`gui_sidebar.py`、`gui_chip.py`、`gui_overlap.py`、`gui_revise.py`、`gui_replytag.py`、`gui_v4..v10.py`、`gui_prompt_cite.py`。
- 从 `~/.dsh/.credentials.yaml` 现签本地 cookie，或使用启动 URL token。
- **不在用户已有会话里测试**：每次新建一次性会话，测完 `delete-batch`（需等 turn 结束）。
- 当前用户给的启动 URL token：`9r_TliAUadKDMxCh-Ora8pXCUWZkQPyOaNRRchWRq1k`（进程重启会变）。

## 已知问题 / 限制

- 当前这个长会话里的老消息可能没有装饰（页面在插件加载前渲染）；新会话正常。刷新/重开应触发全量装饰。
- 宿主半侧（提示词）改动需要宿主重新装载插件；已通过触碰 profile 清单触发过一次重组，但重启最可靠。
- 阅读浮窗默认包含整轮 assistant markdown 正文（reasoning 已尽量排除，取 `[class*="_markdown_"]`）；代码块/LaTeX 尚未渲染，只是纯文本。
- 虚拟滚动/分页的自动加载逻辑已实现但未在真正的超长历史上实测。
- 侧栏只读当前选中会话的 store；后台会话 tab 未完全隔离。
- 旧插件 `@changfenhuang/dsh-annotation` 仍启用，会和本插件同时出现选择浮条；建议停用。
- 批注存浏览器 localStorage，不跨设备。
- 会话 fork 继承已实现（0.11.0）：fork 时的切点轮次之前创建的批注复制到子会话，之后的不复制；切点由本页触发 fork 时记录的 `lastTurn()` 决定，插件晚加载时回退到子会话当时渲染的最大轮次。

## v0.11（本版）

- 阅读浮窗位置按「来源 + 批注 id」分别记忆（`doc:2-1` / `side:2-1` / chip），拖动正文浮窗不再影响侧栏浮窗；位置写进 `dsh-annotate/v1/reader-positions`。
- hover 闪烁修复：装饰器加行级 stamp（`data-dsh-anno-stamp` = epoch + picks + store 版本 + 文本摘要），内容没变就不重建 mark；`onMutations` 把带 `data-dsh-annotate` 的自身浮层当作内部改动，不再触发重新装饰。之前每开一次提示浮窗都会触发一次全量 unwrap/rebuild，指针下的 mark 被替换后触发 mouseout/mouseover，形成提示浮窗自激闪烁。
- fork 继承：包装 `ctx.sessions.fork`，在 `onCreated` 里记录 `{parentId, cutTurn}` 到 `dsh-annotate/v1/fork-cuts`；子会话 bind 时把父会话中 `turn <= cutTurn` 的批注复制进来（保留 id、sentAt、previousTags，加 `inheritedFrom`）。子会话刷新不会重复继承（`done` 标记 + id 去重）。
- 测试：`gui_v11.py` 三项全过（hover 2.2s 内 tipAdds=1 / markRemoved=0；正文与侧栏浮窗位置独立且各自记忆；fork 子会话继承 `2-1`、排除 `3-1`，刷新后仍 1 条 1 个 mark）。

## v0.12–v0.14（本段）

- 正文阅读浮窗限制在输入框上方（`[data-composer-seat]` 的 top），拖动也夹在同一区域；位置按 `doc:<id>` / `side:<id>` / chip 分别记忆。
- 已发送批注在用户消息里改为整块渲染（左竖线 + `批注 2-1` + 原文 + 注释），全正体；单击只有编号跳转，右键整块开预览。
- 原文处上标改为「标记」语义：单击列出这条批注在别处的引用（用户消息 / 回复引用 / 输入框草稿）并可跳转；右键列出该处的历史批注，选一条切换；当前轮的批注可在该列表里删除。
- 新建/修改批注的浮窗可用标题栏拖动，位置复用。
- 新增批注不再自动打开右侧栏（改为手动：右上角「打开右侧边栏」→「批注」）。
- 视觉对齐官方 tokens：`--dsw-radius-sm/md/lg`、`.5px` 边框、13px/20px 正文、官方引用样式（回复里的 `2-1` 为纯文本蓝字，不再用胶囊）。
- 装饰循环逐行 try/catch，user row 每 tick 重试，避免单行异常导致整轮不装饰。
- 测试：`gui_v13.py`（标记/引用/删除/拖动/无自动侧栏）、`gui_v14.py`（引用列表与跳转）、`gui_v12.py`（浮窗避让输入框 + 批注块）通过；v9/v10/v11 回归通过（侧栏改为显式打开）。

## 本次留下的测试会话

- `session-8dc1d912-fe73-41ff-b89a-3897ec328c8b`：空白的「新会话」，留给用户测试用（未删除）。
- 其余测试会话均已删除。

## 下一步候选

1. 预览里渲染代码块 / LaTeX（复用 reader body 的内容块）。
2. 超长历史下验证自动加载（真正的 paged session）。
3. 侧栏多会话隔离。
4. 考虑停用旧插件或在冲突时提示。
5. 用户对预览尺寸/位置/交互的进一步微调。
