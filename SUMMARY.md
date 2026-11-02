# dsh-annotate 重构验收摘要

- 版本：**0.17.3**；分支：`master`。
- 基线：最终 Node 测试 **89/89 通过**（pure 48 个单测，含新增 13 个 planUserRich 单测 + reader 14 个 + 安装脚本 27 个）；`npm run build -- --check`、`node --check lib/client.js`、`git diff --check` 全部通过。
- 本次没有安装或切换全局插件，没有读取生产 profile/凭据，没有访问或写入真实会话，没有启动替代 DSH server，也没有运行旧 `test/gui_*.py`。
- 当前验收对象是**合成 fixture + 严格 fake ctx + 真实 Firefox/官方 renderer**，不是 `http://127.0.0.1:3080` 的端到端 GUI。fake host 只承担环境准备和可观察适配，不是真实 Lexical。

## 已完成的独立检查

1. 阅读最终 `src/`、`README`、`DESIGN`、`test/refactor-gui-*.py`、`test/fixtures/` 与公开 input/snapshot 契约，按 v0.16.1 的“追问静默创建、`!Nn-m!` 笔记索引复制、侧栏右键预览、升序历史、双击下划线删除”流程改写验收；v0.16.2 用同一代码重跑 app/copy/rich/reader fixtures，reader 增加 04b 侧栏几何探针（30vh 高度上限、避输入框、侧栏面板居中）；v0.16.3 在 app suite 增加 toast 几何断言（锚定 pending 单击/已发送双击提示、上方优先、不压输入框、视口内、滚动跟随）；v0.16.4 增加 reader 虚线下划线样式断言与跨段单浮窗（union）几何断言；v0.16.5 将 reader 虚线下划线颜色改为 DSH 业务蓝 token，并增加 computed `textDecorationColor` 蓝通道断言；v0.16.6 只增加跨平台 Node 安装/卸载工具链，插件运行时行为与 v0.16.5 相同，新增 test/install.test.mjs；v0.16.7 增加 reply tag 自愈回归（拆分 text node、settle、无可观测变更的安全网）；v0.17.0 增加已发送用户消息、侧栏及悬停的 Markdown / 公式富文本渲染与自愈套件（`test/refactor-gui-user-markdown.py`）；v0.17.1 增加快捷键同键开关（`app` 00c 验证 7 种场景，产出 `hotkey-toggle.json`）；v0.17.2 保持气泡完整 Markdown 渲染（不回退 math-only）、正文代码选中（局部/整块）导出为逐字纯文本无围栏（copy 与 rich 期望更新）、修复列表标记同行围栏吞 comment 缺陷（`normalizeLegacyFences` 规范化为列表项内代码块，20 项检查全通过，产出 `legacy-fence-after.json` 与前后对比截图）；v0.17.3 增加已发送气泡中的「追问引用块」（`.dshAnnoQuoteBlock`）渲染与结构化分段测试：user-markdown 套件扩充 phase 4b 覆盖单引用、纯 comment 引用、多行代码引用、双引用、无 comment、普通消息单根、自愈、`?nomarkdown=1` 降级及 dispose（199 项检查全通过），新增 quote 专项 5 个 cases（96 项检查全通过，产出 `quote.json` 与实测截图）；全量回归套件全部通过；renderer/DOM probe 沿用既有证据。
2. 使用系统 Firefox 159.0、Selenium 4.47.0、系统 geckodriver；所有 HOME/profile/TMPDIR/cache/日志/截图都位于工作区被忽略目录，并在 Selenium 启动后断言 `moz:profile` 仍在工作区内。
3. 白名单静态服务只绑定 `127.0.0.1:38173`；原始官方 shell 在创建共享模块表时被预期 `FixtureStop` 截断，不进入 DSH 应用启动。原始 `MarkdownText`、React、KaTeX/CSS/字体只从本机官方安装路径只读加载。
4. 所有网络 API 拒绝并记录，CSP `connect-src 'none'`；测试结束断言没有 fetch/XHR/WebSocket/EventSource 尝试、没有 CSP violation，也没有页面错误/未处理 rejection。
5. 合成宿主按 occurrence 替换 codec 文本，**保留 codec 末尾换行**，真实呈现 `!id! “原文”\ncomment` 的行结构；宿主补 `shell.insertText()`，覆盖“笔记正文紧跟 chip”的主路径，而不是只靠 setDraft 兜底。
6. fake ctx 保留 `ctx.inject(deps, fn)`、`shortcuts.register(def)`、`sidebarRight.commandTarget(el)`、`sidebarRight.openTabFromTarget(kind, target)` 桩，并记录注册、默认键位与打开动作。

## 测试与证据

最终有效结果（状态数不是独立测试案例数）：

| 验收层 | 结果 | 内容与结构化证据 |
|---|---|---|
| 用户消息 Markdown 与公式富文本 | 199 项检查 / 14 状态通过 | 气泡保持完整 Markdown 渲染（行内 $E=mc^2$、独立 $\int_0^1 x^2\,dx$、粗体/行内代码/js 围栏代码块/软换行保留）；纯文本不丢字；引用消息（带 `!n-m!` 交互标签、hover 仅 comment 且公式渲染、侧栏按需渲染 quote/note、纯文本保持原样）；气泡重挂/行重建 ≤2s 内恢复（元素身份稳定）；无 snapshot 节点优雅降级为宿主纯文本；`?nomarkdown=1` 降级为 `.dshAnnoRichFallback`；dispose 移除容器并恢复宿主原气泡；自动规范化历史列表标记与围栏同行的畸形；phase 4b 覆盖各类引用块组合与结构化分段；[JSON](<.screenshots/refactor/evidence/user-markdown.json>)、[截图 1: 公式](<.screenshots/refactor/user-markdown-01-formula.png>)、[截图 2: 引用](<.screenshots/refactor/user-markdown-02-reference.png>)、[截图 3: 侧栏](<.screenshots/refactor/user-markdown-03-sidebar.png>) |
| 追问引用块专项（v0.17.3） | 5 cases / 96 项检查通过 | 单引用、纯 comment 引用、多行代码引用、双引用、无 comment 场景；实测竖线 `borderLeftWidth=2px`、`paddingLeft=14px` 且包裹 origin+note；origin 文字颜色 `rgb(97,102,107)` 弱化色，note 文字 `rgb(15,17,21)` 正常正文色；origin 与 note 左边缘差 0px 对齐；comment 前无任何 `>`/`-`/破折号前缀；`!n-m!` chip 点击跳转与闪烁正常；origin/note 公式 KaTeX 正常；多行代码引用按预期硬换行纯文本段落呈现（非代码块）；[JSON](<.screenshots/refactor/evidence/quote.json>)、[旧版对比截图](<.screenshots/refactor/quote-before-reference.png>)、[单条引用截图](<.screenshots/refactor/quote-single.png>)、[多行代码引用截图](<.screenshots/refactor/quote-multiline-code.png>)、[双引用截图](<.screenshots/refactor/quote-two-references.png>) |
| 快捷键同键开关（v0.17.1） | 7 种场景通过 | 快捷键 `dsh-annotate.history` 实现同键开关：批注历史在屏显示时再按收起（浮动页则关闭），未显示或侧栏已收起时按下打开/切到批注历史；名称显示「开关批注历史」；涵盖已展开、已收起、浮动页、其它 tab 激活等 7 种场景；[JSON](<.screenshots/refactor/evidence/hotkey-toggle.json>) |
| 历史畸形围栏修复（v0.17.2） | 20 项检查通过 | 历史列表标记与围栏同行（如 1. 紧跟三个反引号）在渲染前规范化为「列表项内代码块」，comment 不再被吞入代码块，无裸露围栏与空代码块；独立合法围栏保持原样；[JSON](<.screenshots/refactor/legacy-fence-after.json>)、[对比截图: 修复前](<.screenshots/refactor/legacy-fence-before.png>)、[对比截图: 修复后](<.screenshots/refactor/legacy-fence-after.png>) |
| Reader 真正官方渲染 | 13 状态通过 | 正文过滤、限定 source、移出不关/外部输入、Esc/拖动/右键、640px 宽 + 30vh 高度上限、正文避输入框自动选位、拖动后仍不遮输入框、侧栏面板内水平居中/跟随条目（04b 探针，忽略输入框）、`::highlight(dsh-annotate-reader)` 为业务蓝 `--dsw-alias-state-business-primary`（fixture computed `rgb(65,118,230)` = #4176e6，主题浅色 #7aaaff/深色 #4176e6）的 underline+dashed、1.5px/offset 2px、背景透明无填充色、缺源提示、异步 Shiki Range、3 roots 全部 unmount；[JSON](<.screenshots/refactor/evidence/reader.json>) |
| 官方 renderer + 合成 snapshot | 1 份渲染证据通过 | 真实 `MarkdownText`/KaTeX/Shiki，官方 boot 被预期截断，资源仅本地；[JSON](<.screenshots/refactor/evidence/renderer.json>) |
| 安装/卸载工具链（node:test） | 27 cases 通过 | profile 解析/未知参数/--help、DSH_BIN 与 PATH 查找、spawn argv（空格路径单 argv）、selectBundle 幂等、失败路径 exit code、uninstall 非致命、install.sh 包装器、Windows 引号纯函数；工作区临时 DSH_HOME + 假 dsh，不读写 `~/.dsh`；[测试](<test/install.test.mjs>) |
| 严格 fake input + fallback 工具条 | 54 状态通过 | 既有 47 状态 + v0.16.7 reply-tag 自愈（拆分 text node、streaming→settle、无可观测 characterData 安全网）：静默追问、三 tab/折叠、右键 reader 预览、笔记索引复制、升序、双击删除、hover 仅 comment、chip ×、侧栏删除重排、旧编号 requote、快捷键、dispose；[JSON](<.screenshots/refactor/evidence/app-fallback.json>) |
| public registry + fake slot host | 54 状态通过 | 同一流程；真实插件 `interactions.register`/slot/actions/dismiss 路径，注册 1 次、打开/关闭各 1 次；[JSON](<.screenshots/refactor/evidence/app-native.json>) |
| 真正复制 → 原生 Ctrl+V | 18 cases / 91 状态通过 | 局部行内式→整式 TeX、文式混选、局部独立式→整式 TeX；选区代码（局部/整块/混合/reader 内）均导出为逐字纯文本（无代码围栏与语言标记），列表/引用前缀保留合法嵌套；`**`/`*`/`~~`/`` ` ``/`[文字](url)`/`#`/`-`/`>` 与半句闭合；1 个真实工具条 Clipboard API 点击；[JSON](<.screenshots/refactor/evidence/copy.json>) |
| Rich 引用与重新装饰 | 2 类 / 6 状态通过 | 局部 display→整式 anchor，代码选区 quote 为纯文本无围栏；重挂后标记不重复、KaTeX/MathML 不破坏；确认创建追问不写草稿；[JSON](<.screenshots/refactor/evidence/rich.json>) |
| 快捷键注册（fixture 桩） | app 两套各 1 次注册通过 | `dsh-annotate.history` 只 `ctx.inject(['shortcuts'])` 一次；断言 6 个默认档位与 `desktop/web mac/win=Cmd/Ctrl+Alt+Shift+A`、`web:linux=Ctrl+Shift+.`；`resolve({target})` 返回 handled 且 `run()` 经 `openTabFromTarget('dsh-annotate-history', target)` 打开批注 tab 并实时计数；[fallback JSON](<.screenshots/refactor/evidence/app-fallback.json>)、[native JSON](<.screenshots/refactor/evidence/app-native.json>) |
| 官方代码 DOM 语言元数据 | 可选 probe 通过 | 记录 Shiki `data-code-block-banner` infostring；[code-dom.txt](<.screenshots/refactor/evidence/code-dom.txt>) |

### v0.16.1–v0.17.3 流程覆盖点

- v0.17.3 追问引用块渲染：已发送用户消息中的每条追问引用结构化渲染为 `div.dshAnnoQuoteBlock` 引用块；左侧 2px 竖线（`var(--dsw-alias-label-caption)`，与宿主 Markdown blockquote 一致）+ 14px 内缩，竖线完整包裹原文（`.dshAnnoQuoteOrigin`）与注释（`.dshAnnoQuoteNote`）；原文可见文字使用弱化色（实测 `rgb(97,102,107)`），注释使用正常正文色（实测 `rgb(15,17,21)`）；两者左对齐（边缘差 0px），comment 前无任何 `>`/破折号前缀；原文中的 `!n-m!` 保持为独立可点击跳转与高亮闪烁的 chip（accent 色）；原文与注释内的数学公式经 KaTeX 正常渲染；多行代码引用因 v0.17.2 选区投影规则，在 origin 内按硬换行纯文本段落呈现（非代码块）；无引用消息保持单一富文本根，渲染器缺失时整段降级为纯文本；store 晚到时先展示纯文本，到达后按签名自动升级为引用块。
- v0.17.1 快捷键同键开关：`dsh-annotate.history` 实现同键开关（toggle）。在屏显示批注历史时再按收起（浮动页则关闭），未在屏或已收起时按下打开并切换到批注历史页；设置中显示名称「开关批注历史」；在 fallback 与 native 双环境覆盖 7 种状态分支。
- v0.17.2 代码无围栏与 quote 共用：正文选中代码（无论局部代码片段还是整块代码）在 DOM→Markdown 投影中导出为逐字纯文本，不添加代码围栏与语言标记；列表项与引用块内的代码保留合法前缀结构（首行完整前缀，续行缩进或加 `> `）；批注引用（`anchor.quote`）与剪贴板复制共用该投影，复制代码同样为无围栏纯文本；行内代码保持单反引号，独立公式保持整式。
- v0.17.2 历史畸形围栏修复：针对历史版本产生的列表标记与围栏同行（如 1. 紧跟三个反引号）畸形，`markdownKeepBreaks` 预处理入口的 `normalizeLegacyFences` 将其规范化为「列表标记行 + 缩进代码块」，恢复正常的列表项代码块结构，comment 恢复为独立段落；独立成行的合法围栏保持原样；无闭合时保守仅丢弃畸形开围栏。
- v0.17.0–v0.17.3 用户消息 Markdown 渲染：气泡保持完整 Markdown 渲染（行内公式 $E=mc^2$、独立公式 $$\int_0^1 x^2\,dx$$、粗体、行内代码、js 围栏代码块及单换行硬换行）；生成 `.dshAnnoRich`（`[data-dsh-anno-rich]`）容器且原 `[data-message-bubble]` 隐藏（`display: none` / `data-dsh-anno-rich-hidden`）；`.dshAnnoRich .katex` ≥ 2、`.katex-display` 正常渲染；`strong`、行内 `code`、`pre code` 格式及代码块内部换行完全匹配；单换行按硬换行渲染（包含 `<br>`）；纯文本消息不增删字符；引用消息在富文本气泡中保持可点击的 `.dshAnnoUserTag` 交互标签；原文标记 hover 时浮窗仅显示 comment，comment 中的数学公式经 KaTeX 正常渲染，纯文本 comment 保持既有 innerText 断言不变；侧栏批注历史条目对含有 Markdown/公式的 quote 与 note 启用 `RichMarkdown`，纯文本条目不生成 `.markdown` 容器；自愈测试：模拟宿主气泡重挂或整行重建后，≤2s（实测 ≤1 个 tick 周期约 900ms）内恢复唯一富文本容器，且在 ≥3s 的连续周期内容器 DOM 身份稳定、无重复或闪烁；降级与清理：无 snapshot 节点时回退为宿主纯文本；无官方渲染器时降级为 `.dshAnnoRichFallback` 纯文本展示；fixture 卸载插件后所有富文本容器完全移除、原宿主气泡恢复显示。
- 点「追问」：只建记录并打原文标记；draft 不变、无 occurrence、无 focus、无 insertReference，**没有任何 `.dshAnnoToast`**，body 不含「已创建追问」。
- 侧栏右键：直接打开 `.dshAnnoReader` 预览该条原文；不出现 `.dshAnnoMenu`/`.dshAnnoMenuRow`，不触发 `.dshAnnoFlash` 跳原文；Esc 关闭，同一条目再次右键可 toggle 关闭。
- `!Nn-m!` 笔记索引：手打到输入框后新建**当前提问轮**追问，token 改写为新编号 chip，笔记正文紧跟 chip 成为 comment；原笔记记录与正文不变。发送后从已发送消息回填 comment；`!N9-9!` 等无效索引保持纯文本，不建记录、不成 chip、不改 draft。
- 侧栏升序：当前轮次 tab 中「本轮笔记」组在「待发送追问」组之前；questions/notes tab 组按 turn 升序；同一组内按 c 升序（用 4-1/4-2、N1-1/N1-2 等构造）。
- 双击原文下划线：笔记删除并重排同来源轮笔记；未发送追问删除、剩余追问重排、草稿 `!id!` 一次重写并重建 chip；已发送追问不删除并 toast「已发送追问不能双击删除」；同一 span 上 note+pending 重叠时按 `data-dsh-anno-id` 优先删除 pending，note 保留。
- 单击行为保留：笔记仍打开编辑浮层；未发送追问仍提示「在输入框输入 !id!」；双击不会先被单击计时器抢先执行。
- v0.16.3 锚定 toast：pending 单击提示与 sent 双击拒绝提示都出现在触发 `.dshAnnoMark` 上方（实测 gap≈8.9px，<120px），不与 `[data-composer-seat]` 相交、完整在视口内；transcript 滚动 60px 后气泡与标记同步位移，上下 gap 差 ≤2px、标记位移 >20px。无锚点 toast 的底边避输入框逻辑存在，但本轮未构造真实无锚点布局（见局限）。
- v0.16.4–v0.16.5 reader 高亮：`<style data-dsh-annotate="reader-style">` 的 `::highlight(dsh-annotate-reader)` 规则含 `text-decoration-line:underline`、`text-decoration-style:dashed`、`text-decoration-color:var(--dsw-alias-state-business-primary,#5686fe)`、`background:transparent`；不再含 `85%`/`color-mix`，正则检查无背景填充色。`getComputedStyle(body,"::highlight(...)")` 实测 `textDecorationColor=rgb(65, 118, 230)`（蓝 230 > 红 65/绿 118），line=underline、style=dashed；CSS.highlights 的 Range 断言继续保留。原文标记/上标/引用 tag 等其他强调色未改。
- v0.16.6 安装工具链：`node:test` 覆盖 `--profile`/`--profile=`/`DSH_PROFILE`/默认 web、DSH_BIN（可执行与 `.js`）/PATH、spawn 精确 argv（含空格路径为单 argv）、selectBundle 幂等、失败 exit 1/2、uninstall 非致命、install.sh 包装器及 Windows 引号纯函数；全部使用工作区临时 DSH_HOME + 假 dsh，teardown 清理，不读写 `~/.dsh`。
- v0.16.7 reply-tag 自愈：已发送追问的 reply row 被还原为相邻 text node（`!5`+`-1!`）后 ≤1.5s 内恢复唯一 `.dshAnnoReplyTag`（实测 0.505s），点击仍触发原文高亮；streaming→settled 后同样恢复（实测 0.505s）；仅 `.dshAnnoOwn` 内 characterData 无可观测外部变更时，≤5s 周期 tick/安全网恢复（实测 0.507s，本次相位恰在下一次扫描前），断言上限 5s 通过。
- v0.16.4 跨段单浮窗：用 fixture Markdown 段的 **粗体** 与 *斜体* 与 ~~删除~~ 与 `行内代码` 选区建一条追问，DOM 分成 7 段 `.dshAnnoMark`；hover 第一段与最后一段都只有 1 个 `.dshAnnoTip`，且 `window.__firstTip` 比对为同一 DOM 节点、文本一致；tip.bottom ≤ union.top（实测 422.5 ≤ 431.1），水平中心误差 0.68px（<8），不与 composer 相交、完整在视口内。
- 已发送追问 hover：tip 精确为 `追问 id · comment`，不含「整条提问」「关联提问尚未加载」，`.dshAnnoTipContext` 数量为 0（本轮移除了整条消息重复展示）。
- 回归：三 tab/折叠、chip ×、侧栏删除未发送追问的连续重排与 token 改写、发送 comment 回填、旧编号生成当前轮副本（`previousTags` + 同 anchor）、快捷键 defaults/resolve→run、dispose 清理全部保留。
- 复制 Markdown（复制套件）：正文与 reader 共用投影；局部 strong 闭合、链接从标记前起选也闭合、公式局部按整式输出；选中代码（局部/整块）均导出为逐字纯文本（无代码围栏与语言标记），保留列表与引用前缀结构。

## 明确局限

- **多行代码引用的 origin 为纯文本段落**：多行代码引用的 origin 因 v0.17.2 统一采用「选中代码无围栏」的纯文本投影，在引用块内按硬换行纯文本段落呈现（非代码块），符合产品设计预期。
- **正文代码复制为纯文本**：正文选中代码不再带代码围栏与语言标记，与批注 quote 共用无围栏纯文本投影，属于产品设计决策。
- **历史畸形围栏修复范围**：`normalizeLegacyFences` 仅针对列表标记与代码围栏同行（如 1. 紧跟三个反引号）的畸形进行规范化，引用块同行的历史畸形不在本次规范化范围内。
- **合成 fixture 不是 3080 真实 GUI 端到端验收**：测试使用合成宿主与严格 fake ctx，没有真实 session、真实 RPC 通信、生产模型响应、分页加载或跨会话持久化。
- **未安装生产 profile**：本轮未向生产 profile（如 `~/.dsh/`）安装插件，验证均在工作区沙箱与隔离 fixture 中进行。
- **隐藏原气泡导致 `@` chip 与 extraBlocks 不可见**：用户消息渲染通过隐藏宿主原 bubble 并在其后挂载兄弟容器实现，富文本内容仅基于 snapshot 纯文本块构建，当前版本无法透传原生气泡内部的 `@` session 引用 chip 与 extraBlocks。
- **渲染器依赖宿主环境**：富文本及公式依赖宿主官方提供的 `@deepseek-ai/dsh-client-ui-primitives`（KaTeX/Shiki）。在缺少该模块时自动降级为保留换行的纯文本容器（`.dshAnnoRichFallback`）。
- **自愈时效**：宿主完全重渲染或 DOM 变动后的自愈依赖 900ms 的周期 `tick`，自愈在 ≤1 个 tick 周期内完成。
- 未做 `3080` 生产鉴权或真实会话测试；没有真实发送、模型响应、RPC 或宿主 input adapter 验证。官方 Chat host、多插件竞争、真实布局冲突均不能由 fake ctx 证明。
- 侧栏右键现在**预览原文而不是菜单**；此前的「引用 / 跳到输入框 / 阅读原文」菜单入口不在本版本 UI 中，测试不再覆盖这些已移除的入口。reader 在真实宿主的放置/布局、侧栏滚动和真实多会话快照未做端到端验证（fixture 只覆盖合成面板的几何探针）。
- 笔记索引复制：fixture 的 `insertText()` 与 Lexical 真实坐标/事务仍不是同一实现；无 `insertText` 时的 setDraft 兜底只验证文本、occurrence 与编号，不证明真实光标/选区/撤销。若宿主在发送前未扫描 `.N` token，codec 的 note 复制路径虽在 fixture 的独立 probe 中可用，但本轮正式断言走的是 scan→chip 路径。
- 升序只验证 React 渲染的 DOM 顺序；真实长列表虚拟卸载、分页加载、滚动吸顶/折叠动画、重排过程中侧栏焦点保持未验证。
- 双击删除依赖浏览器 `dblclick` 与 260ms 单击计时器；未覆盖触屏、慢双击（两次点击跨计时器）、拖选后双击、多个可删除候选同时命中的交互；同处多候选冲突时实现会改提示侧栏删除，该分支未单独自动化。
- 已发送追问 hover 只显示 comment；这是当前产品选择，不代表用户可以从 hover 找回整条历史消息（完整历史需侧栏/reader）。reader 中的原 Markdown 仍可能包含换行/公式/代码等非 comment 内容。
- comment **只能在发送后回填**：宿主没有发送前拦截，pending 阶段无法编辑/预览 comment；回填依赖已发送用户消息的原始 snapshot 文本，终止于行尾双空格、下一个 `!n-m!` 或消息末尾；生产宿主对空白/Markdown 硬换行规范化未穷尽。
- 快捷键只在 fixture 桩上验证“注册收到的 defaults + resolve→run 打开 tab”，没有验证真实设置页改绑、宿主注册表的保留键/冲突拒绝、跨平台真实按键事件。`web:linux` 的 `Ctrl+Shift+.` 与可选实验包 `dsh-experimental-inspector` 冲突：启用该包时本插件该平台没有可用默认键，需要用户改绑；本环境未安装该实验包验证。
- 复制投影只覆盖 fixture 的官方 `MarkdownText` 代表性结构（strong/em/del/inline code/link/heading/list/blockquote/公式/代码），不是对任意 Markdown/HTML 的穷尽测试；公式与代码依赖官方 KaTeX/Shiki DOM，异步重建已完成后再断言，其他宿主版本可能变化。
- Firefox headless Linux 原生 Ctrl+C/Ctrl+V 只证明该环境剪贴板路径；不等于 macOS Cmd+C、其他浏览器或真实工具栏 API 在所有权限策略下的行为。局部代码选区若包含前导换行，期望值按实际选区保留，不通过 trim 掩盖。
- 静态白名单依赖本机官方安装路径与固定 asset hash；升级宿主后必须先核对。它不是 DSH server，也不验证分页/虚拟卸载、多会话切换、fork、生产存储迁移或跨设备同步。
- v0.16.3 气泡定位只在合成 fixture 的固定布局验证：覆盖“上方优先 + pending 单击 / sent 双击 + 60px 滚动跟随”；没有构造下方兜底、上下均不 fit、无锚点（底边避输入框）、真实侧栏滚动/移动 composer/浏览器缩放/多显示器等布局，`pointer-events:none` 的视觉遮挡也未做全面审计。无锚点/翻转分支未构造真实布局，不能据此宣称所有宿主布局下都已验证。
- v0.16.4 跨段浮窗只在合成 fixture 验证：7 段同 cluster、同一 tip 节点、单行 inline 选区上的 union 上方居中；分段下划线本身**没有合并 DOM**（仍是多个 `.dshAnnoMark` 段），浮窗合并不改变标记结构；没有构造下方翻转、多行换行跨行 union、跨块选择、真实侧栏/多显示器布局。
- 在装有 dsh-reading-surface 的 profile 中，其终端会话重写会与本插件在代码块内的标注互相干扰：实测会短暂销毁 marker 并把 id 变成字面文本。本版未改动该交互（判定属于 dsh-reading-surface 侧问题），建议在该插件侧修复或在后续版本再评估；这不是本版已修项。
- 安装工具链测试只验证 Node 脚本与包装器的契约，使用假 dsh 和临时 DSH_HOME，没有真实运行 `dsh plugin`、没有真实 profile 安装、没有在 Windows 主机上执行；Windows `.cmd`/`.bat` 路径只由纯函数单测覆盖。
- v0.16.7 reply-tag 自愈只覆盖“连续 text node 被拆成 `!5`+`-1!`”与“无可观测 characterData”两类；若 token 被拆到不同内联元素（如 `<strong>!5</strong>-1!`），本版未合并或跨元素搜索，仍可能保持字面文本并需要刷新。安全网恢复时间依赖 tick 相位，≤5s 是上限而非固定延迟。
- 状态数是观测状态数，不是独立测试案例数；截图和 JSON 做了结构化核对，但不宣称对每张近似重复截图完成全面视觉设计审计。所有数据均来自合成 fixture。

## 进程与 managed jobs 收尾

- 本轮（v0.17.3）回归套件全部通过：
  - `user-markdown` 套件 PASS（199 checks / 14 states；覆盖单引用、纯 comment 引用、多行代码引用、双引用、无 comment、单根、自愈、`?nomarkdown=1` 降级、dispose）；
  - `quote` 专项 PASS（5 cases / 96 checks）；
  - `copy` 套件 PASS（18 cases / 91 states）；
  - `rich` 套件 PASS（2 questions / 6 states）；
  - `app fallback` 2 轮全部 PASS（54 states / sent=5）；
  - `app --native` 2 轮全部 PASS（54 states / sent=5）；
  - `renderer` 套件 PASS；
  - `reader` 套件 PASS（13 states）；
- Node 测试 89/89 保持通过（pure 48 个测试，含新增 13 个 planUserRich 单测 + reader 14 个 + 安装脚本 27 个）；
- 最终构建/检查为前台执行：`npm run build -- --check` exit 0、`node --check lib/client.js` exit 0、`git diff --check` exit 0；测试结束无遗留悬挂进程与端口。

## 接管

源码与构建说明见 [README](<README.md>)，模块/契约见 [DESIGN](<DESIGN.md>)。本轮未安装、未切换全局插件，也未修改生产 profile；用户审查生成物后自行选择目标 profile 手动安装。

源码测试入口：[reader](<test/refactor-gui-reader.py>)、[app / fallback 与 public registry fake host](<test/refactor-gui-app.py>)、[copy/paste](<test/refactor-gui-copy.py>)、[公式代码引用重装饰](<test/refactor-gui-rich.py>)、[用户消息 Markdown 渲染](<test/refactor-gui-user-markdown.py>)、[官方 renderer](<test/refactor-gui-renderer.py>)、[只读 DOM probe](<test/refactor-gui-dom.py>)、[静态白名单 server](<test/refactor-gui-server.py>)。