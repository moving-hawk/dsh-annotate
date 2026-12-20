# dsh-annotate 验证基线与验收摘要

## 当前验证基线（插件 v0.18.3 / DSH 0.3.0-rc.4）

- 日期：**2026-12-20**；版本：**0.18.3**；目标与验证 DSH：`0.3.0-rc.4`（`package.json` 的 `engines.dsh` 为 `>=0.3.0-0 <0.4.0`）。
- 全量门禁：`npm run verify`（`build` → `typecheck` → `lint` → `check`）退出码 `0`；Node 合成单测 **452/452** 通过（10 个 `test/*.test.mjs` 文件，0 失败、0 跳过）；`git diff --check` 无输出。
- 打包检查：`npm pack --dry-run` 的包内文件包含 `SUMMARY.md`、`DESIGN.md`、`README.md`、`README.en.md`、`index.mjs`、`lib/client.js`、`cordis.patch.yml`、`LICENSE` 与 `locale/*.json`，不包含 `scripts/`、`test/` 与 `.scratch/`；npm 包名为 `@moving-hawk/dsh-annotate`（打包产物 `moving-hawk-dsh-annotate-0.18.3.tgz`），npm 安装命令为 `dsh plugin --profile <name> add @moving-hawk/dsh-annotate`。
- 安装脚本加固：`scripts/select-bundle.mjs` 在 `dsh.profile.bundles` 存在但非数组时显式报错且不覆盖既有配置，目标 bundle 已处于期望状态时直接返回、不重写 profile manifest；对应回归用例由 `test/install.test.mjs` 覆盖。
- 验证边界：上述 Node 单测运行于合成 DOM / 桩宿主环境；本轮未运行真实宿主（`:3080`）挂载检查或生产 E2E，不将合成单测结果表述为真实生产 E2E。

## 历史归档：DSH 0.3.0-rc.1 适配验证（v0.18.2）

- 2026-12-14，插件 v0.18.2，目标 DSH `bb6cdc3826`。`npm run verify` 通过，Node 单测 **450/450**，`git diff --check` 通过。主会话优先、同 ID 嵌入视图、重绑间隙、旧版无标记根、滚动容器、输入栏和 Navigator 隔离由合成 DOM 测试覆盖；删除未插入批注时草稿后续引用的同步重排（先改草稿再删记录、`store.remove` 被拒时按反向映射恢复、冻结阶段/投影不可用/`insertText` 被拒时 fail-closed）由 `test/refactor.test.mjs` 的合成 DOM 用例覆盖。合成性能基准可运行，但使用桩宿主，不衡量新增主根查询成本。
- 隔离夹具从 `meta().stylesheets` 加载 51 份 primitives 组件样式和 12 份主题样式，按白名单提供 20 个 KaTeX 字体资源，不执行主题工厂；语言模块由 primitives 自行注册。Firefox 162 隔离验证：renderer 公式判定 **15/15**、流式渲染三个阶段通过，公式无重复显示；reader 和 app 仅验证初始页面加载。三页均加载 63 份样式，无脚本或字体错误。夹具不启动 DSH 应用，不等同于真实宿主 E2E。

## v0.18.2 历史验证基线（DSH 0.2.3-alpha.4 夹具）

- 日期：**2026-12-09**；版本：**0.18.2**；分支：`dev/polish`。
- 全量校验命令：`npm run verify`（依次执行 `node scripts/build.mjs`、`tsc --noEmit`、`eslint .`、`node scripts/build.mjs --check`、`node --check lib/client.js`、`node --check index.mjs`、`node --test test/*.test.mjs`）；全量门禁与 10 个测试文件均已全绿通过（退出码 `0`），`git diff --check` 无输出。
- 单元测试结果：**433/433 通过**（0 失败，0 跳过，0 取消；全量运行耗时约 `2.0 s`）。本轮新增用例覆盖：流式行零改写（文本节点身份不变、流式期间零角标、settle 后恰好一个、已装饰行进入流式不被拆除）、公式投影与 DOM 的绑定守卫（同号异式不绑定、同号同式按有序位置绑定、重复同式仍按位置绑定、无投影时保留纯 DOM 回退）、store 写入失败可见（`add`/`updateNote`/`remove`/`markSent` 被拒时回滚内存与 rev、不通知订阅者，恢复后重试成功并可读回）、笔记编辑器保存失败保留文本并提示、安装测试不再依赖检出目录名。覆盖范围包括文本边界与 Markdown 预处理（`markdownKeepBreaks`、`escapeHtmlAngles`、`normalizeLegacyFences`）、公式投影/局部提取与 Formula Clip CSS Grid 左栏纯文字角标/引用样式契约（无边框无底色、悬停预览正文主色）（`extractDisplayFormulas`、`partialFormulaText`、`--dshAnnoFormula` `@supports (color: light-dark(...))` 降级与暗色兜底、3b 网格右栏 `> .katex` 统一虚线测量与 `decorateRowFormulas` 触发重算）、追问轮次统一至来源回复轮（`addAnnotation`、`requoteToSourceTurn`、`noteCopyCandidate`、无跨轮自动改号、跨轮暂存条与侧栏「待发送」Tab 分组/排序、Fork `1..cut` 继承与 `counters` 重算、`sentTurn` 收据与 `sentTurn <= cut` 继承排除、`atSeq` 切点解析与子会话轮次向下收敛、无轮次 durable 行的回填任务保留、旧记录发送轮次按 `receiptOffset` 定位）、草稿改写与原子回滚（`deleteAnno` 在 `draftProjection() === null` 时的 fail-closed 保护、`rewriteDraftTags`、`editDraft`、同轮已发送/未发送共存重排保护）、tip 观察器替换与悬停预览、排序健壮性（`byCreation` / `historyByC` / `historyPendingOrder` / `historyOverlapsFor`）、大纲几何签名/滚动跟随/指针与忙态守卫、Reader 定位与剪贴板降级、插件设置页与 9 项设置、中英双语文案（`zh`/`en` 同键集与占位符一一对应、语言检测优先级 `ctx.locale` → `<html lang>` → `navigator.languages`、`t(key, vars)` 插值与 `en` 回退、设置页与 `locationText` / `historyCopyMessage` 的英文输出、`src/*.js` 中无游离中文 UI 文案、所有引用键均存在于字典）、语言热切换（`setLocale` 重绘已挂载 UI 且不抛错、宿主 `ctx.locale` 在 `apply()` 启动时优先级高于 `<html lang>` 并在 `locale/change` 后即时生效、已挂载 `!` 补全浮层的 listbox `aria-label` 与行内提示在 `zh`→`en` 后确实变为英文且聚焦丢失时仍按已挂载节点重绘、Navigator 筛选按钮与官方 Navigator 开关的 `aria-label`/`title` 同步重写、已打开 Reader 的关闭按钮与「不可用」提示原位重译且不移动卡片与滚动条、`bindHostLocale` 释放函数重复调用只执行一次）、安装脚本与 9 项插件设置，共 10 个测试文件：
  - [composer-ux.test.mjs](<test/composer-ux.test.mjs>)
  - [i18n.test.mjs](<test/i18n.test.mjs>)
  - [formula-clip.test.mjs](<test/formula-clip.test.mjs>)
  - [install.test.mjs](<test/install.test.mjs>)
  - [outline.test.mjs](<test/outline.test.mjs>)
  - [perf-pruning.test.mjs](<test/perf-pruning.test.mjs>)
  - [pure.test.mjs](<test/pure.test.mjs>)
  - [reader.test.mjs](<test/reader.test.mjs>)
  - [refactor.test.mjs](<test/refactor.test.mjs>)
  - [settings.test.mjs](<test/settings.test.mjs>)
- 性能基准实测（`node test/perf-bench.mjs`，合成工作负载：10 rows、3,894 KaTeX、84 headings、93 factorial bangs、193.9 KB）：

| 基准项目 | 优化前 | 优化后 | 加速比 | 关键指标变化 |
|---|---|---|---|---|
| `decoratableTextNodes`（10 rows, 3,894 KaTeX） | `319.47 ms` | `6.66 ms` | **48.0x** | `acceptNode` 31,329 → 8,133；`closest` 31,329 → 10 |
| `hasUntaggedReply`（10 rows, 93 factorial bangs） | `328.76 ms` | `6.74 ms` | **48.8x** | `createTreeWalker` 10 → 0；`acceptNode` 31,329 → 0 |
| `outline.refresh()`（84 headings 稳态） | `395.64 ms` | `301 ms` | **1.3x** | `headingRect` 84 → 0；`scrollerRect` 85 → 1 |
| 稳态周期巡检（`maintainAssistantRows + decorateAll({safety: true})`） | `891.53 ms` | `54.08 ms` | **16.5x** | `createTreeWalker` 13 → 0；`acceptNode` 45,746 → 0；`closest` 45,746 → 0；`headingRect` 84 → 0；`scrollerRect` 85 → 0 |

- 隔离 Firefox GUI（仓库内 fixture，`test/refactor-gui-server.py` + 隔离 profile，不接触生产 `:3080`）：
  - **夹具已修复**：`0.2.3-alpha.4` 的 Web 入口不再把 React/UI 包放进 `create({staticModules})`，且前端 assets 已无 `vendor-*`。fixture 现在通过 `test/fixtures/modules.js` 以同版本模块 bundle 直接装载 `@deepseek-ai/dsh-client-ui-react` 与 `@deepseek-ai/dsh-client-ui-primitives`（缺失的三个语言 chunk 以惰性桩补齐），不启动 DSH 应用（`expectedBootStops === 0`，无 profile/session/RPC）。
  - `test/refactor-gui-renderer.py`：**通过**。真实 `MarkdownText` 渲染冒烟 + 15 条行间公式判定矩阵（行内/独立行/列表/标题/引用/围栏/缩进代码/不可解析 TeX）+ 流式回归（`!7-1! **开头片段` → 追加 `后续。**` → settle：唯一 `<strong>`、无裸 `**`、无重复前缀），证据见 `.screenshots/refactor/evidence/renderer-matrix.json` 与 `renderer-stream.json`。
  - `test/refactor-gui-app.py`：合成宿主可正常启动，本轮新增的「真实 MarkdownText 流式行」场景**通过**——先用官方渲染器渲染 `!<id>! **开头片段`（未闭合粗体）并让插件真实装饰：无角标、无 stamp、无 `<strong>`；推送 `后续。**` 后仍无角标、恰好一个 `<strong>`、无裸 `**`、前缀只出现一次；settle 后恰好一个角标且粗体与文本无损。同一场景用 `HEAD` 的 `lib/client.js` 复跑**失败**（流式中就出现角标与 stamp，token 被替换），证明该用例确实覆盖原缺陷；套件随后在既有的 composer chip `×` 步骤超时——该步骤依赖 Lexical 快照/`editDraft` 模拟，fixture 从未提供（`readSnapshot`/`editDraft` 缺失），用 `HEAD` 源码 + 修复后的夹具复现同一失败，属先前既有缺口而非本轮回归，未在本轮修复。
  - 未运行真实宿主（`:3080`）端到端，也未在真实 profile 中安装插件。
*(注：上表性能基准与单元测试耗时均为**当前运行环境实测值**，同机重复运行存在约 ±10% 正常波动；上述 419 项 Node 单测（10 个 `test/*.test.mjs` 文件）与 `perf-bench.mjs` 运行于合成 DOM / 桩环境，不触碰真实 `~/.dsh/sessions`；本轮未运行隔离 Firefox GUI 套件，上述结果亦不代表真实宿主生产环境（`:3080`）端到端验收。插件元数据双语解析已用 DSH 的 `readPluginMeta` 在本地实测：`locale/en.json` 与 `locale/zh.json` 分别解析出英文与中文 `title` / `description`。操作说明见 [README](<README.md>) 与 [English README](<README.en.md>)，架构与配置契约见 [DESIGN](<DESIGN.md>)。)*

---

## 历史归档：v0.17.3 GUI 联调审计记录（2026-11-05）

- 日期：**2026-11-05**；版本：**0.17.3**；分支：`master`。
- 测试环境：系统 Firefox 159.0.1、Selenium 4.47.0、系统 geckodriver。
- 测试基线与检查：初始基线 Node 测试 89/89 通过；修复后最终检查 **101/101 通过**（新增 12 个用例，覆盖未知编号多位置、宽松匹配锚定、原生控件保留等）；`npm run build -- --check`、`node --check lib/client.js`、`git diff --check` 全部通过。
- 安全隔离：本次测试启动了隔离的 `:38380` 真实 host 与 `:38173` fixture，未替换或修改生产 `:3080`；没有安装或切换全局插件，没有读取生产 profile/凭据，没有访问或写入生产真实会话。

---

### 1. 首轮黑盒审计实测（v0.17.3 基线状态）

由独立审计（Terra）在真实 Firefox 下对合成 Fixture 与隔离 Host 进行纯 GUI 黑盒验证。

#### 1.1 通过项
- **Fixture 交互通过项**：悬浮工具条弹出、待发送状态 hover 提示、输入框编号转换为引用 chip、三 Tab 侧栏展示与折叠、Reader 原文预览浮窗、笔记完整 CRUD 链路。
- **隔离 Host 交互通过项**：在隔离真实宿主（`http://127.0.0.1:38380/`，挂载隔离 profile 与本地确定性 provider）中，完成真实的文本输入、发送与本地模型回复流转。

#### 1.2 发现并确认的 2 个 GUI 失败缺陷
1. **Fixture 环境未知/无效 token 前置吞没前文**：
   - 现象：在输入包含未登记或无效的 `!n-m!` 编号且其后存在有效引用时，分段解析逻辑过早截断文本，导致未知 token 之前的正常文本丢失。
   - 证据截图：[14_t13_unknown_before_el.png](<.screenshots/audit-20261105/14_t13_unknown_before_el.png>)、[15_t13_unknown_after_el.png](<.screenshots/audit-20261105/15_t13_unknown_after_el.png>)。
2. **隔离 Host 原生 Session Chip 交互隐藏**：
   - 现象：宿主原生消息气泡被插件替换为富文本容器后，原生 `@` 会话引用卡片（`[data-ref-chip]`）随原生气泡一并被隐藏（虽然 `@` 纯文本与 summary 仍存，但原生交互 chip 不可见）。
   - 证据截图：[05_host_native_reference_before_el.png](<.screenshots/audit-20261105/host-final/05_host_native_reference_before_el.png>)、[07_host_native_context.png](<.screenshots/audit-20261105/host-final/07_host_native_context.png>)。

#### 1.3 明确未验证与阻塞项
- **未验证场景**：深色模式、宿主刷新切会话、附件列表（attachments，位于 bubble 外部）与气泡内附加块（extraBlocks）的真实共存、分屏布局、编辑器拖动小高度/长文本。
- **窄屏边界说明**：窄屏仅有 500x700 fixture 空侧栏截图判读，不能宣称真实 host 通过。
- **测试阻塞项**：自动化驱动模拟选区失败，剪贴板复制路径在黑盒驱动中被阻塞。

---

### 2. 修复后自动回归与 GUI 复验

针对首轮发现的 2 个缺陷，代码修复后通过了全量自动化回归套件，并由独立审计（Terra）完成针对性 GUI 复验。

#### 2.1 修复逻辑与契约明确
- **未知 token 安全隔离**：重构 `planUserRich` 分段状态机，分离输出边界 `cursor` 与正则游标 `scan`，未识别或未加载编号严格按普通字面文本输出，不吞没前文；`locateLooseRow` 容错匹配严格锚定当前 token 起点，防止跨后续同 id 引用吞文。
- **原生控件优先降级守卫**：引入 `userRichHasNativeContent` 守卫。若原生气泡内包含原生按钮（`button`、`[role="button"]`）或会话引用卡片（`[data-ref-chip]`），插件主动放弃富文本容器接管，完整保留宿主原生纯文本气泡展示。结构边界清晰：附件列表（attachments）位于 bubble 外部；附加块（extraBlocks）位于 bubble 内部（现已由按钮守卫与合成 button 动态恢复覆盖）。

#### 2.2 自动化回归结果（非真实 E2E，全量合成集成）
全量 8 套 Firefox 自动化集成脚本全部以 exit 0 通过，各套件结构化证据如下：
- **native 动态恢复**：8 项断言通过，见证据 [native-preserve.json](<.screenshots/audit-runtime/evidence/native-preserve.json>)；
- **官方 renderer**：通过，见证据 [renderer.json](<.screenshots/refactor/evidence/renderer.json>)；
- **reader 独立测试**：13 状态通过，见证据 [reader.json](<.screenshots/refactor/evidence/reader.json>)；
- **app 套件（fallback 与 native）**：各 54 状态通过，见证据 [app-fallback.json](<.screenshots/refactor/evidence/app-fallback.json>) 与 [app-native.json](<.screenshots/refactor/evidence/app-native.json>)；
- **copy 复制套件**：18 cases / 91 状态通过，见证据 [copy.json](<.screenshots/refactor/evidence/copy.json>)；
- **rich 引用与重新装饰**：2 类 / 6 状态通过，见证据 [rich.json](<.screenshots/refactor/evidence/rich.json>)；
- **user-markdown 渲染套件**：199 checks / 14 状态通过，见证据 [user-markdown.json](<.screenshots/refactor/evidence/user-markdown.json>)。

*(注：状态数与 check 项为观测断言数，非独立测试 case 数量；均属于合成集成验证，不代表真实宿主生产环境 E2E)*。

#### 2.3 修复后黑盒 GUI 复验结果（Terra）
1. **未知 token 吞文修复验证：PASS**
   - 验证环境：Fixture；
   - 表现：输入包含未知编号与有效引用的复合文本后，发送后未知编号保持原样字面显示，前置文本完整保留，不再发生截断或吞文；
   - 证据截图：发送前 [02_before_send_el.png](<.screenshots/audit-20261105/retest-fixture/02_before_send_el.png>)、发送后修复效果 [03_sent_fixed_el.png](<.screenshots/audit-20261105/retest-fixture/03_sent_fixed_el.png>)、上下文全景 [04_sent_context.png](<.screenshots/audit-20261105/retest-fixture/04_sent_context.png>)。
2. **原生 Session Chip 修复验证：显示部分 PASS，点击导航 BLOCKED / 未验证**
   - 验证环境：真实隔离宿主 `:38380`；
   - 显示表现（PASS）：原生气泡保持 `display: block`，蓝色原生会话 chip、前置正文与「Referenced session summary」均正常可见，证据见上下文全景截图 [03_native_context.png](<.screenshots/audit-20261105/retest-host/03_native_context.png>)；
   - 交互限制（BLOCKED / 未验证）：元素截图自动滚动后，原生 chip 被页面底部固定输入区遮挡（重定位仍越界），自动化点击导航被阻塞，因此点击跳转导航与页面刷新场景未完成验证（不可将输入区遮挡的截图视为交互通过证据，不宣称导航/交互全通过）。

---

### 3. 当时记录的局限与边界声明

1. **真实宿主与 Fixture 边界**：Fixture 为严格隔离的合成宿主，主要用于单项交互与几何探针，不可作为真实宿主的端到端验收依据；真实宿主行为由 `:38380` 验证，严禁指向生产 `:3080`。
2. **原生控件消息不提供富文本排版**：包含原生会话卡片或交互按钮的消息，优先保留宿主原生显示与交互，此类消息明确不接管 Markdown 与追问引用块渲染。
3. **真实附件与复杂 JSON 附加块未测**：extraBlocks 目前通过通用 button 谓词及合成 button 动态恢复测试覆盖，尚缺乏真实复杂 JsonBlock GUI/E2E 覆盖；附件列表真实共存未全面验证。
4. **正文选中代码纯文本导出**：选区代码直接导出为逐字纯文本（无围栏/语言标记），与批注 quote 共用纯文本投影，属于产品设计决策。
5. **历史版本编号断代**：v0.16 起不兼容 v0.15 及更早的旧编号，仅识别标准 canonical 格式记录。

---

### 4. 运行环境与审计收尾说明

1. **测试控制台日志边界**：本次自动化测试使用的 Selenium Firefox 驱动不支持 `get_log('browser')`，因此未采集浏览器底层控制台日志；Fixture 测试套件中注入的 `window.onerror`、未捕获 rejection、CSP 违规监听与网络外连钩子属于集成级断言，不等同于完整的浏览器 console 日志。
2. **进程与服务状态**：隔离宿主服务 `:38380` 与静态 Fixture 服务 `:38173` 在测试结束后已显式全部关闭，所检查的 38173/38380/3080 三端口中仅 3080 仍监听；所有测试截图与结构化 JSON 均保留在工作区；临时 profile、凭据与缓存已清理（runtime 合成 DSH_HOME、.credentials、登录 token、profile/home/tmp/cache/selenium-cache/provider/workspace/pids/overlay 及 refactor 测试缓存均已清除，token 扫描无命中）。
3. **操作入口**：实现契约见 [DESIGN](<DESIGN.md>)，用户说明见 [README](<README.md>)。
