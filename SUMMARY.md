# dsh-annotate 重构验收摘要

- 日期：**2026-11-05**；版本：**0.17.3**；分支：`master`。
- 测试环境：系统 Firefox 159.0.1、Selenium 4.47.0、系统 geckodriver。
- 测试基线与检查：初始基线 Node 测试 89/89 通过；修复后最终检查 **101/101 通过**（新增 12 个用例，覆盖未知编号多位置、宽松匹配锚定、原生控件保留等）；`npm run build -- --check`、`node --check lib/client.js`、`git diff --check` 全部通过。
- 安全隔离：本次测试启动了隔离的 `:38380` 真实 host 与 `:38173` fixture，未替换或修改生产 `:3080`；没有安装或切换全局插件，没有读取生产 profile/凭据，没有访问或写入生产真实会话。

---

## 1. 首轮黑盒审计实测（v0.17.3 基线状态）

由独立审计（Terra）在真实 Firefox 下对合成 Fixture 与隔离 Host 进行纯 GUI 黑盒验证。

### 1.1 通过项
- **Fixture 交互通过项**：悬浮工具条弹出、待发送状态 hover 提示、输入框编号转换为引用 chip、三 Tab 侧栏展示与折叠、Reader 原文预览浮窗、笔记完整 CRUD 链路。
- **隔离 Host 交互通过项**：在隔离真实宿主（`http://127.0.0.1:38380/`，挂载隔离 profile 与本地确定性 provider）中，完成真实的文本输入、发送与本地模型回复流转。

### 1.2 发现并确认的 2 个 GUI 失败缺陷
1. **Fixture 环境未知/无效 token 前置吞没前文**：
   - 现象：在输入包含未登记或无效的 `!n-m!` 编号且其后存在有效引用时，分段解析逻辑过早截断文本，导致未知 token 之前的正常文本丢失。
   - 证据截图：[14_t13_unknown_before_el.png](<.screenshots/audit-20261105/14_t13_unknown_before_el.png>)、[15_t13_unknown_after_el.png](<.screenshots/audit-20261105/15_t13_unknown_after_el.png>)。
2. **隔离 Host 原生 Session Chip 交互隐藏**：
   - 现象：宿主原生消息气泡被插件替换为富文本容器后，原生 `@` 会话引用卡片（`[data-ref-chip]`）随原生气泡一并被隐藏（虽然 `@` 纯文本与 summary 仍存，但原生交互 chip 不可见）。
   - 证据截图：[05_host_native_reference_before_el.png](<.screenshots/audit-20261105/host-final/05_host_native_reference_before_el.png>)、[07_host_native_context.png](<.screenshots/audit-20261105/host-final/07_host_native_context.png>)。

### 1.3 明确未验证与阻塞项
- **未验证场景**：深色模式、宿主刷新切会话、附件列表（attachments，位于 bubble 外部）与气泡内附加块（extraBlocks）的真实共存、分屏布局、编辑器拖动小高度/长文本。
- **窄屏边界说明**：窄屏仅有 500x700 fixture 空侧栏截图判读，不能宣称真实 host 通过。
- **测试阻塞项**：自动化驱动模拟选区失败，剪贴板复制路径在黑盒驱动中被阻塞。

---

## 2. 修复后自动回归与 GUI 复验

针对首轮发现的 2 个缺陷，代码修复后通过了全量自动化回归套件，并由独立审计（Terra）完成针对性 GUI 复验。

### 2.1 修复逻辑与契约明确
- **未知 token 安全隔离**：重构 `planUserRich` 分段状态机，分离输出边界 `cursor` 与正则游标 `scan`，未识别或未加载编号严格按普通字面文本输出，不吞没前文；`locateLooseRow` 容错匹配严格锚定当前 token 起点，防止跨后续同 id 引用吞文。
- **原生控件优先降级守卫**：引入 `userRichHasNativeContent` 守卫。若原生气泡内包含原生按钮（`button`、`[role="button"]`）或会话引用卡片（`[data-ref-chip]`），插件主动放弃富文本容器接管，完整保留宿主原生纯文本气泡展示。结构边界清晰：附件列表（attachments）位于 bubble 外部；附加块（extraBlocks）位于 bubble 内部（现已由按钮守卫与合成 button 动态恢复覆盖）。

### 2.2 自动化回归结果（非真实 E2E，全量合成集成）
全量 8 套 Firefox 自动化集成脚本全部以 exit 0 通过，各套件结构化证据如下：
- **native 动态恢复**：8 项断言通过，见证据 [native-preserve.json](<.screenshots/audit-runtime/evidence/native-preserve.json>)；
- **官方 renderer**：通过，见证据 [renderer.json](<.screenshots/refactor/evidence/renderer.json>)；
- **reader 独立测试**：13 状态通过，见证据 [reader.json](<.screenshots/refactor/evidence/reader.json>)；
- **app 套件（fallback 与 native）**：各 54 状态通过，见证据 [app-fallback.json](<.screenshots/refactor/evidence/app-fallback.json>) 与 [app-native.json](<.screenshots/refactor/evidence/app-native.json>)；
- **copy 复制套件**：18 cases / 91 状态通过，见证据 [copy.json](<.screenshots/refactor/evidence/copy.json>)；
- **rich 引用与重新装饰**：2 类 / 6 状态通过，见证据 [rich.json](<.screenshots/refactor/evidence/rich.json>)；
- **user-markdown 渲染套件**：199 checks / 14 状态通过，见证据 [user-markdown.json](<.screenshots/refactor/evidence/user-markdown.json>)。

*(注：状态数与 check 项为观测断言数，非独立测试 case 数量；均属于合成集成验证，不代表真实宿主生产环境 E2E)*。

### 2.3 修复后黑盒 GUI 复验结果（Terra）
1. **未知 token 吞文修复验证：PASS**
   - 验证环境：Fixture；
   - 表现：输入包含未知编号与有效引用的复合文本后，发送后未知编号保持原样字面显示，前置文本完整保留，不再发生截断或吞文；
   - 证据截图：发送前 [02_before_send_el.png](<.screenshots/audit-20261105/retest-fixture/02_before_send_el.png>)、发送后修复效果 [03_sent_fixed_el.png](<.screenshots/audit-20261105/retest-fixture/03_sent_fixed_el.png>)、上下文全景 [04_sent_context.png](<.screenshots/audit-20261105/retest-fixture/04_sent_context.png>)。
2. **原生 Session Chip 修复验证：显示部分 PASS，点击导航 BLOCKED / 未验证**
   - 验证环境：真实隔离宿主 `:38380`；
   - 显示表现（PASS）：原生气泡保持 `display: block`，蓝色原生会话 chip、前置正文与「Referenced session summary」均正常可见，证据见上下文全景截图 [03_native_context.png](<.screenshots/audit-20261105/retest-host/03_native_context.png>)；
   - 交互限制（BLOCKED / 未验证）：元素截图自动滚动后，原生 chip 被页面底部固定输入区遮挡（重定位仍越界），自动化点击导航被阻塞，因此点击跳转导航与页面刷新场景未完成验证（不可将输入区遮挡的截图视为交互通过证据，不宣称导航/交互全通过）。

---

## 3. 明确局限与边界声明

1. **真实宿主与 Fixture 边界**：Fixture 为严格隔离的合成宿主，主要用于单项交互与几何探针，不可作为真实宿主的端到端验收依据；真实宿主行为由 `:38380` 验证，严禁指向生产 `:3080`。
2. **原生控件消息不提供富文本排版**：包含原生会话卡片或交互按钮的消息，优先保留宿主原生显示与交互，此类消息明确不接管 Markdown 与追问引用块渲染。
3. **真实附件与复杂 JSON 附加块未测**：extraBlocks 目前通过通用 button 谓词及合成 button 动态恢复测试覆盖，尚缺乏真实复杂 JsonBlock GUI/E2E 覆盖；附件列表真实共存未全面验证。
4. **正文选中代码纯文本导出**：选区代码直接导出为逐字纯文本（无围栏/语言标记），与批注 quote 共用纯文本投影，属于产品设计决策。
5. **历史版本编号断代**：v0.16 起不兼容 v0.15 及更早的旧编号，仅识别标准 canonical 格式记录。

---

## 4. 运行环境与审计收尾说明

1. **测试控制台日志边界**：本次自动化测试使用的 Selenium Firefox 驱动不支持 `get_log('browser')`，因此未采集浏览器底层控制台日志；Fixture 测试套件中注入的 `window.onerror`、未捕获 rejection、CSP 违规监听与网络外连钩子属于集成级断言，不等同于完整的浏览器 console 日志。
2. **进程与服务状态**：隔离宿主服务 `:38380` 与静态 Fixture 服务 `:38173` 在测试结束后已显式全部关闭，所检查的 38173/38380/3080 三端口中仅 3080 仍监听；所有测试截图与结构化 JSON 均保留在工作区；临时 profile、凭据与缓存已清理（runtime 合成 DSH_HOME、.credentials、登录 token、profile/home/tmp/cache/selenium-cache/provider/workspace/pids/overlay 及 refactor 测试缓存均已清除，token 扫描无命中）。
3. **操作入口**：相关运行与审计指引见 [AUDIT-RUNTIME](<test/AUDIT-RUNTIME.md>)，实现契约见 [DESIGN](<DESIGN.md>)，用户说明见 [README](<README.md>)。
