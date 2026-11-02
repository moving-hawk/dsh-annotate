# dsh-annotate · v0.17.3

在 DSH Web 助手正文上追问、记私人笔记，或把局部选区按 Markdown 复制。原文保留标记；引用可回到原文，右键可并排阅读原始 Markdown 正文。

## 使用

选中一条助手消息中的文字、公式或代码，工具条提供 **追问 / 笔记 / 复制**：

- **追问**：只创建当前提问轮的记录并在原文打标记，**不改输入框、不弹提示**。要引用它，在输入框里手打 `!2-1!`；输入框会把它变成 chip，chip 后面写的内容就是这次追问的 comment。
- **笔记**：私人笔记，编号如 `N1-1`，按**来源回复轮**分配。笔记不进入输入框、不参与发送与提问轮重排；可在侧栏编辑或删除。
- **复制**：把当前选区导出为 Markdown，正文与 reader 共用同一份投影。保留 `**`、`*`、`***`、`~~`、`` ` ``、`[文字](url)` 与块级 `#`、`-`、`1.`、`>`；局部选中的公式按整式输出；选中代码（局部代码片段或整块代码）均导出为逐字纯文本，不再包裹代码围栏与语言标记；列表项或引用块内的代码保留合法的前缀结构（`1. ` / `> `，续行相应缩进）；跨标记边界的半句补全闭合标记。普通 `Ctrl+C` / `Cmd+C` 同样处理正文与阅读浮窗的选区；输入框内的复制不被接管。

官方的「复制会话为 Markdown」由服务端导出整段会话；这里只处理当前选区，并与追问引用共用同一份文本投影（`anchor.quote`，复制代码亦为无围栏纯文本）。

私人笔记仅表示不经插件发送，并不表示加密：数据仍保存在当前浏览器 localStorage。

### 发送与 comment

在输入框引用追问后，发送时 chip 会展开为引用行，用户写在后面的文字成为 comment：

```text
!2-1! “装饰器要在重渲染后重新应用。”
为什么？

!2-2! “副作用在 commit 之后执行。”
那清理时机呢？
```

原文含换行（TeX/代码）时，引用块改用「编号行 + 空行 + 原文 + 空行」的格式：

````text
!3-1!

```js
const el = ref.current
```

为什么这里不能省 ref？
````

comment 的终止判据是：**行尾两个连续空格**、下一个 `!n-m!` 引用，或消息末尾。若 comment 之后还要写不属于它的正文，请在该行末尾留两个半角空格（Markdown 硬换行）：

```text
!2-1! “边距来自容器。”
这条先保留。␠␠
以下是另一个话题……
```

（`␠␠` 表示两个半角空格，不是可见字符。）

- 发送前 pending 不显示 comment：侧栏只列编号与原文，hover 显示「待发送」。
- 发送后，插件从已发送用户消息中取回 comment 并写入记录，此时才在侧栏、hover 显示。宿主没有发送前拦截，所以 comment 无法在发送前编辑。
- 已发送追问不再支持修订。再次引用已发送的旧编号时，发送阶段会生成**当前提问轮**的新编号记录（`previousTags` 保留旧编号链），并在原文处与旧追问同簇；旧记录不变。
- chip 右上角的 × 会删除这条追问记录并移除 chip，已输入的文字保留；对已发送追问只移除草稿引用，记录保留。
- 引用笔记：手打笔记索引 `!N2-1!` 会把它变成当前提问轮的追问 chip，**笔记正文作为 comment** 跟在引用行后发送；原笔记保持不变。手打已发送追问的旧编号 `!2-1!` 则不同：生成的是当前轮新追问，comment 仍由你写在 chip 后面的文字决定，不会带旧 comment。

### 用户消息的 Markdown 渲染

所有已发送的用户消息气泡默认按 Markdown 渲染，呈现与助手回复一致的排版体验：

- **公式与富文本**：支持行内公式 `$…$`、独立公式块 `$$…$$`（由宿主官方 KaTeX 渲染）、`**粗体**`、`*斜体*`、`~~删除~~`、行内代码 `code`、超链接 `[标题](url)`，以及带有语法高亮的围栏代码块（支持反引号与波浪线两种围栏语言标注，代码块内换行原样保持）。气泡保持完整 Markdown 渲染，不回退为仅渲染公式。
- **保留换行**：普通正文单换行默认保留（通过行尾双空格转为 Markdown 硬换行，代码块、`$$` 公式与缩进代码内部不受影响）；普通文本中包含的 `<tag>` 会做实体转义，防止被 `omitHtml` 过滤。
- **历史畸形围栏修复**：历史版本（v0.17.0 / v0.17.1）产生的列表标记与围栏同行（例如 1. 后面紧跟三个反引号代码围栏写在同一行）消息，在气泡里会渲染成空代码块并将后续 comment 吞入代码块的缺陷已修复。`markdownKeepBreaks` 在预处理阶段由 `normalizeLegacyFences` 自动将其规范化为「列表标记行 + 缩进代码块」，恢复正常的列表项代码块结构，comment 恢复为独立段落；独立成行的合法代码围栏保持原样；无闭合时保守仅丢弃畸形开围栏。修复前后效果可对比 [修复前截图](<.screenshots/refactor/legacy-fence-before.png>) 与 [修复后截图](<.screenshots/refactor/legacy-fence-after.png>)。
- **引用行渲染为追问引用块**：包含 `!n-m! “原文”`（或多行代码/公式引用）及后续用户 comment 的消息，会自动结构化渲染为追问引用块（`.dshAnnoQuoteBlock`）。引用块左侧带 2px 竖线（`var(--dsw-alias-label-caption)`，与宿主 Markdown blockquote 样式及 14px 内缩一致）包裹「原文」与「comment」；原文部分（`.dshAnnoQuoteOrigin`）使用弱化颜色（`var(--dsw-alias-label-secondary)`），comment 部分（`.dshAnnoQuoteNote`）保持正常正文色；两者左对齐，comment 前不添加任何 `>` 或破折号等前缀。原文中的 `!n-m!` 保持为独立可点击的交互标签（accent 强调色），左键可跳回原文并高亮闪烁，右键可呼出 reader。对比效果见 [旧版渲染截图](<.screenshots/refactor/quote-before-reference.png>) 与新版效果：[单条追问引用块](<.screenshots/refactor/quote-single.png>)、[多行代码引用块](<.screenshots/refactor/quote-multiline-code.png>)、[多条追问共存](<.screenshots/refactor/quote-two-references.png>)。
- **侧栏与悬停按需渲染**：侧栏「批注历史」条目与原文标记的悬停浮窗（tooltip）在检测到引用或 comment 包含 Markdown 或公式语法时，同样按需启用富文本渲染；纯文本内容继续保持原样纯文本与截断展示（悬停浮窗仍仅展示 comment，不重复整条用户提问）。
- **降级与已知边界**：
  - 正文代码选择复制不再包裹代码围栏（见上文「复制」说明），保持逐字纯文本与可读性；
  - 畸形围栏修复仅针对「列表标记与围栏同行」模式，引用块同行的畸形（如引用前缀紧跟三个反引号）不在本次规范化范围内；
  - 追问引用块的生成依赖对应追问记录（store）；若记录尚未加载完成或属于手打字面 token，先作为普通富文本段落显示，记录到达后自动按签名重新渲染为引用块；
  - 插件通过隐藏宿主原有的纯文本气泡（`display: none`），并在其后插入相同气泡样式的富文本容器完成渲染；受此机制限制，原宿主气泡特有的 `@` session 引用 chip 与 extraBlocks 在当前版本不可见；
  - 宿主重新渲染（如流式输出结束、切换会话等）导致 DOM 节点重建时，插件在 ≤1 个 tick（约 900ms）内自动感知并自愈；
  - 公式与代码高亮依赖宿主公开提供的 KaTeX 与 Shiki；若宿主运行环境缺少官方渲染模块或渲染报错，会自动降级为保留原始换行的纯文本（`.dshAnnoRichFallback`），保证正文内容完整呈现。

### 侧栏「批注历史」

侧栏有三个 tab，条目分组显示、组可折叠；历史 tab 按轮次升序（小轮在上），组内编号升序：

- **当前轮次**：先列本轮笔记，再列待发送追问。
- **全部追问历史**：已发送追问，按提问轮分组。
- **全部笔记**：按来源回复轮分组。

条目的编号标签可跳到原文；笔记可编辑、删除，未发送追问可删除；已发送追问没有删除与编辑入口。条目右键直接在侧栏旁预览原文 reader，没有右键菜单。要重新引用已发送追问，只能在输入框手打旧编号。

### 编号与重排

编号按创建顺序。删除未发送追问时，该提问轮的未发送追问连续重排；删除笔记时，该来源轮的笔记连续重排；已发送追问的编号不变，重排也不会占用已发送编号。重排后草稿里对应的 `!n-m!` 会同步改写并重建 chip。

`!all!`、`!2-*!`、`!2-[1,3]!`、`!2-[1-3]!` 仍是批量引用表达式，会展开成草稿里的多个 chip。

升级提示：v0.16 不兼容 v0.15 及更早的旧编号。只有 canonical 编号（如 `2-1`、`N1-1`）的记录会被读取；`tNcM`/纯数字编号的旧记录不会迁移，旧版草稿里的批注块也不再清理。

### 快捷键

快捷键 `dsh-annotate.history` 是**同键开关**：正在显示批注历史页时再按一次收起侧栏（浮动页则关闭）；显示其他页或侧栏已收起时按下打开/切到批注历史。在设置里名称显示为「开关批注历史」；默认键表保持不变：

| 平台 | 默认键 |
|---|---|
| 桌面 / Web·macOS | Cmd+Alt+Shift+A |
| 桌面·Windows/Linux、Web·Windows | Ctrl+Alt+Shift+A |
| Web·Linux | Ctrl+Shift+. |

可在 **设置 → 快捷键** 改绑。Web·Linux 只接受 `Ctrl+/`、`Ctrl+Shift+,`、`Ctrl+Shift+.` 这类组合，且 `Ctrl+/` 已被宿主占用；`Ctrl+Alt+A` 又会与宿主 session.archive/保留规则冲突，因此该平台用句点组合。若启用了可选实验包 `dsh-experimental-inspector`，它占据 Web·Linux 的 `Ctrl+Shift+.`：此时本插件在该平台没有可用的默认键，需要在设置里改绑。

### 阅读与跳转

- 消息中的引用、草稿芯片：**左键回原文，右键打开正文 reader**。
- 模型回答里写的 `!n-m!` 会在回答结束后自动变成可点击标签；若宿主重渲染把它拆成多个文本节点或冲掉，插件会在约 1 秒内（最坏约 5 秒）自愈，无需刷新页面。仍未覆盖：token 被拆到不同内联元素（例如 `<strong>!2</strong>-1!`）时可能需要刷新。
- 原文上标：左键跳到最近的**消息引用**；没有消息引用时，笔记打开编辑，追问提示「在输入框输入 !n-m!」。
- 单击未发送追问的原文标记/下划线会提示「在输入框输入 !n-m!」；提示气泡贴在点击的标记旁（上方优先、下方兜底），保持在视口内且不遮挡输入框，滚动/窗口变化时跟随。其它通用提示仍底部居中，同样避开输入框。
- 原文标记/下划线右键：查看该处历史（同簇列表可切换；未发送追问与笔记可在此删除）。
- 双击原文下划线删除该处的笔记或未发送追问；该处只有已发送追问时不删除，只提示。同一处有多条批注时优先删当前可见的那条，无法确定时提示去侧栏处理。删除后编号与草稿 token 自动重排。
- 悬停原文标记只显示该记录自己的文字：笔记正文，或已发送追问的 comment；不再重复整条提问。一条标注即使被行内代码/链接/公式/强调拆成多段下划线，也只显示一个浮窗；浮窗按整段标注的包围盒上方居中，指针在各段之间移动不重建、不闪烁，上方放不下时翻到下方，并始终保持在视口内、不遮挡输入框。
- Reader 复用官方 `MarkdownText`；只取公开 snapshot 的助手 `text` blocks，不取 reasoning、运行中内容、用户节点或渲染后的 `textContent`。预览中的高亮是主题业务蓝（`--dsw-alias-state-business-primary`，浅色 #7aaaff / 深色 #4176e6，跟随主题）的虚线下划线：1.5px、下移 2px，无背景填充；仍用 CSS Highlight 绘制，不向官方 DOM 注入 `<mark>`。原文标记、上标、引用 tag 等其他强调色未改。
- 正文预览宽度上限 640px（同时不超过视口宽-16），高度上限 30vh 且不超过可用空间；打开时围绕原文按「右→左→下→上」选第一个完整可见、且不与输入框相交的位置，都放不下时收到输入框上方安全区并可能缩小；拖动、重开、窗口变化后都不遮输入框。
- 侧栏预览以侧栏面板为边界：首次打开水平居中、垂直跟随条目（放不下翻到条目上方或钳在面板内），高度上限 30vh 且不超过面板高-16，不受输入框限制。拖动位置按「会话+来源」记住，重开时沿用并重新钳制。
- 移出不关闭；`Esc`、再次右键同一来源或浮窗内右键关闭。
- 正文、KaTeX、代码高亮保持官方渲染；代码字体沿用宿主 token，没有另外的字体偏好设置。

## 源码与构建

源码分为 [core](<src/core.js>)、[styles](<src/styles.js>)、[selection](<src/selection.js>)、[decorations](<src/decorations.js>)、[reader](<src/reader.js>)、[rich](<src/rich.js>)、[userrich](<src/userrich.js>)、[app](<src/app.js>)、[client](<src/client.js>)。固定顺序拼接为单一 loader 产物 [client bundle](<lib/client.js>)，不引入 bundler 依赖。

```bash
npm run build   # 生成 lib/client.js
npm run check   # 生成物新鲜度、语法、Node 测试
npm test        # 只跑 Node 测试
```

`check` 校验生成物是否过期、JavaScript 语法及 Node 测试；不要直接编辑生成物。设计契约见 [DESIGN](<DESIGN.md>)，本次验收证据和限制见 [SUMMARY](<SUMMARY.md>)。

## 安装：仅用户手动执行

本轮未安装、切换全局插件或修改生产 profile。安装/卸载由跨平台 Node 脚本完成（Node ≥22、零依赖，Windows 无需 Git Bash/WSL）：先审查 [安装脚本](<scripts/install.mjs>)、[卸载脚本](<scripts/uninstall.mjs>) 与 [bundle 选择脚本](<scripts/select-bundle.mjs>)，确认目标 profile 与旧插件无冲突后再执行。默认 profile 为 `web`，`DSH_HOME` 默认 `~/.dsh`。

**macOS / Linux（bash）**

```bash
npm run build && npm run check
npm run install:plugin -- --profile YOUR_PROFILE   # 或：./install.sh --profile YOUR_PROFILE
npm run uninstall:plugin -- --profile YOUR_PROFILE # 或：./uninstall.sh --profile YOUR_PROFILE
```

`install.sh` / `uninstall.sh` 只是 `exec node scripts/*.mjs "$@"` 的 bash 薄封装，仅在 bash 环境可用。

**Windows PowerShell**

```powershell
npm run build
npm run check
# dsh 不在 PATH 时，先指向真实可执行文件（dsh.cmd / dsh.exe / dsh.bat）：
$env:DSH_BIN = "C:\path\to\dsh.cmd"
npm run install:plugin -- --profile web
# 等价写法：
node scripts\install.mjs --profile web
npm run uninstall:plugin -- --profile web
```

**Windows cmd**

```bat
npm run build
npm run check
node scripts\install.mjs --profile web
rem 或先设环境变量（引号可避免行尾空格并入变量值）：
set "DSH_PROFILE=web" && node scripts\install.mjs
```

profile 优先级：`--profile <名称>` / `--profile=<名称>` → `DSH_PROFILE` → 默认 `web`。脚本用 `DSH_BIN` 或在 PATH 上查找 `dsh`（Windows 依次识别 `.exe`/`.cmd`/`.bat`）；失败时会提示检查 PATH / `DSH_HOME` / `DSH_PROFILE` / `DSH_BIN`，并打印当前 `DSH_HOME`。卸载会先从 profile manifest 取消 bundle，再尽力执行 `dsh plugin remove`；浏览器 localStorage 里的批注记录不会被删除。

安装会写目标 profile，不能视为隔离测试。客户端改动需要宿主重新获取生成 bundle；宿主提示词改动需要重新装载插件。仅有 HMR 接收端并不保证源码自动更新；未经确认同 checkout 的 Web 构建 watcher，不承诺免刷新。

## 安全验收

不要运行旧的 `test/gui_*.py`：它们不符合本轮隔离策略，部分读取生产凭据或操作真实会话。

当前验收脚本是 `test/refactor-gui-*.py`，只使用合成 DOM、snapshot 和严格 fake ctx。Firefox 的 HOME、profile、TMPDIR、缓存、日志、截图均在工作区的被忽略目录内；不读生产 profile，不连接模型、不写真实会话，不启动替代 DSH server。

经批准的静态 fixture 仅监听 `127.0.0.1:38173`，采用文件白名单与禁止网络连接的 CSP。它从本机官方安装的 shell 捕获原始共享 renderer，在应用 boot 前主动停止；官方 CSS/字体仅本地只读映射。依赖路径与当前 hash 固定在测试脚本中，升级宿主后需要核对，不是可移植的通用测试发行包。

```bash
# 在独立、可跟踪的终端/managed job 中启动；结束必须显式关闭：
python test/refactor-gui-server.py
# 另一个终端依次运行（涉及系统剪贴板的脚本必须串行）：
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-renderer.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-reader.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-app.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-app.py --native
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-copy.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-rich.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-user-markdown.py
# 可选：读取官方最终 Shiki DOM 的语言元数据
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-dom.py
```

**边界：这不是 `3080` 真实 GUI 的端到端验收。** 官方 Chat host、多插件选择菜单优先级、真实 Lexical/IME、分页加载、RPC、模型回复、生产 profile 安装与跨设备持久化均不能由 fake ctx 证明。
