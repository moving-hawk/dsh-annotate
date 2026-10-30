# dsh-annotate 重构验收摘要

- 版本：0.15.0；分支：`refactor-reading-annotations`。
- 基线：原 8 项 Node 测试；当前构建加入核心/reader 契约回归。
- 本次没有安装或切换全局插件，没有读取生产 profile/凭据，没有访问或写入真实会话，没有启动替代 DSH server。
- 当前验收对象是**合成 fixture + 严格 fake ctx + 真实 Firefox/官方 renderer**，不是 `http://127.0.0.1:3080` 的端到端 GUI。

## 已完成的独立检查

1. 阅读原插件与官方公开 input/snapshot/Markdown 契约；与 core/reader 分工协调。
2. 使用系统 Firefox 159.0、Selenium 4.47.0、系统 geckodriver；所有 HOME/profile/TMPDIR/cache/日志/截图位于工作区的被忽略目录。
3. 白名单静态服务仅绑定 `127.0.0.1:38173`。原始官方 shell 在创建共享模块表时被预期 `FixtureStop` 截断，不进入 DSH 应用启动。原始 `MarkdownText`、React、KaTeX/CSS/字体在本地只读加载。
4. 所有网络 API 拒绝并记录，CSP `connect-src 'none'`；仅允许本地静态资源及原主题的内嵌 data 字体。
5. 严格 fake input 拒绝缺 span/过期 draftRev；TokenSpan 校验包括整数、边界、版本 CAS 与 chip 压缩坐标。fake host 只承担环境准备和可观察适配，不是实际 Lexical。

## 测试与证据

最终 Node 检查 **30/30 通过**，生成 bundle 新鲜度/语法与 `git diff --check` 通过。以下为最终独立验收结果（状态数不是独立测试案例数）：

| 验收层 | 结果 | 内容与结构化证据 |
|---|---|---|
| Reader 真正官方渲染 | 12 状态通过 | 正文过滤、限定 source、移出不关/外部输入、Esc/拖动/右键、640px/半屏、缺源提示、异步 Shiki Range、3 roots 全部 unmount；[JSON](<.screenshots/refactor/evidence/reader.json>) |
| 严格 fake input + fallback 工具条 | 39 状态通过 | 一键追问、两类同段、note codec/发送隔离、显式复制 note、已发送修订立即草稿、整条提问 hover、最近 reply 与旧版本/notes 跳转、bulk 仅 question、正常 composer 复制；[JSON](<.screenshots/refactor/evidence/app-fallback.json>) |
| public registry + fake slot host | 39 状态通过 | 同样流程；真实插件 register/handler/slot/actions/dismiss，注册 1 次、打开/关闭各 2 次；[JSON](<.screenshots/refactor/evidence/app-native.json>) |
| 真正复制 → 原生 Ctrl+V | 9 cases / 50 状态通过 | 局部行内式→整式 TeX、文式混选、局部独立式→整式 TeX、代码局部/整块/混选、reader 内公式与代码；另以真实点击工具条「复制」验证 Clipboard API 后原生粘贴完整 display TeX；[JSON](<.screenshots/refactor/evidence/copy.json>) |
| Rich 引用与重新装饰 | 2 类 / 6 状态通过 | 局部 display→整式 anchor 与完整右上标签；局部代码→语言/缩进围栏；重挂后标记不重复、KaTeX/MathML 不破坏；[JSON](<.screenshots/refactor/evidence/rich.json>) |

Clipboard 证据包含 8 个 trusted 原生 copy 事件路径及 1 个真实工具条 Clipboard API 点击路径，都通过实际原生粘贴值核对，**未 mock `writeText`**。最终涉及剪贴板的 suites 串行运行。局部代码的鼠标选区若包含前导换行，期望值依据实际选区保留，不通过 trim 掩盖。

主要终态截图已实际打开核对；逐键焦点/选中等中间状态全部保存并做 DOM 检查，但不宣称对每张近似重复截图完成全面视觉设计审计。工具条「复制」最后另做了真实 Clipboard API 点击回归，不以快捷键通过代替该项；[实际粘贴截图](<.screenshots/refactor/evidence/copy-09-toolbar-native-paste.png>)。

- [Reader 正文 / 真正 KaTeX 与代码块](<.screenshots/refactor/evidence/reader-01-prose.png>)
- [Shiki 稳定后代码定位](<.screenshots/refactor/evidence/reader-09-code-stable.png>)
- [Reader 逐态结构化证据](<.screenshots/refactor/evidence/reader.json>)

源码测试入口：[reader](<test/refactor-gui-reader.py>)、[app / fallback 与 public registry fake host](<test/refactor-gui-app.py>)、[真实 copy/paste](<test/refactor-gui-copy.py>)、[公式代码引用重装饰](<test/refactor-gui-rich.py>)。服务入口：[静态白名单 server](<test/refactor-gui-server.py>)。

## 验收中发现并推动修复

- 真实官方 Shiki 异步重建代码 DOM 后，CSS Highlight 的 Range 变为空：reader 增加仅限 source 的局部观察与 rAF 去抖重定位，关闭时清理。
- 最初 fake ctx 过宽松，掩盖一键追问漏必填 TokenSpan：该早期通过结论已撤回；实现改用公开 `insertReference(ref, span)`、检查 applied，fake 同时加严格拒绝守卫，重新验收。
- 官方代码 DOM 没有 `language-*` 或 data language，只有独立 banner infostring：补充读取此真实结构，避免复制/引用丢语言。
- 旧 question 历史切换与 note/question 共享区间的跳转装饰修复：严格两支行为回归通过。
- Display 标签向上偏移 4px 被官方 `overflow-y:hidden` 裁切：改为 clip 内部，最终几何断言与实际截图同时通过。

## 明确局限

- 未做 `3080` 生产鉴权或真实会话测试；没有真实发送、模型响应或真实 RPC 验证。
- public registry 分支使用真实插件 handler/slot 组件与合成 host；不证明真实 Chat 的 owner 优先级、多插件竞争菜单或真实布局不会冲突。
- composer 是严格 fake facade，不证明真实 Lexical/IME/撤销/光标行为；早期宽松 fake 结果不作为最终验收。
- Firefox headless Linux 的 Ctrl+C/Ctrl+V 能验证该环境的原生剪贴板路径；不等于 macOS Cmd+C 或其他浏览器跨平台验证。工具条的 Clipboard API 动作也不能由快捷键结果替代证明。
- 真正超长会话的分页/折叠、虚拟卸载、多会话切换、fork、跨设备同步与生产存储迁移未端到端验证。
- Reader 官方代码字体实际为 11px/19px，来自宿主默认 token；未另设偏好。暗色/窄屏、拖动中关闭的浏览器压力场景未全面覆盖；部分清理由独立生命周期单测覆盖。
- Firefox Selenium 不支持通用 console-log API；页面错误事件/未处理 rejection/CSP 与可见状态单独记账，不宣称收集了全部浏览器 console。
- 测试依赖本机官方安装路径与静态 asset hash；升级后应先重新核对。所有截图只来自合成数据，不代表生产界面已更新。

## 进程与 managed jobs 收尾

全部 jobs 已通过 `job_output` 收集，无运行中的测试 job。全部 Firefox 在 `finally` 中 quit，隔离 profile 清理仅限工作区。静态 server 全部主动 `job_kill` 后收集为 SIGTERM；最后 `127.0.0.1:38173` 的 `connect_ex=111`，确认端口释放。服务日志未发现 `3080`、API/RPC 或写请求。

- Server（均 killed/SIGTERM）：`bash-1c96791f50db489c`、`bash-e7de4ab72d1d4bed`、`bash-4047556b13e64db9`、`bash-674e96329e97491e`、`bash-88556c7648044d0e`、`bash-7923d9c619b44405`。
- 最终有效通过（均 collected/exit 0）：renderer `bash-3635a8a1f47c4fdd`；reader `bash-0290c68fe51c44e2`；fallback `bash-5598fa61acc84af8`；native `bash-e7ff985c488d40f8`；copy 八例 `bash-371848439a4e4d61` 及最终工具条扩展九例 `bash-7ba8c5c7aff74bf7`；rich `bash-d81ffe59a3cf40ea`；只读 DOM probe `bash-c9aa2d84922f4a34`；最终 Python 8 文件语法 / diff / Node 30 项检查 `bash-5c76ae27dd954473`。
- 较早阶段失败（均 collected/exit 1，最终复跑取代）：`bash-946ae0bc13b14243`、`bash-417d3fbd74d84236`（fixture CSP）；`bash-1ab331285ddf4d03`（真实 reader Range bug）；`bash-0834a2edd5b94c48`（fixture data-font CSP）；`bash-bec67a8ce2b84133`、`bash-72b51760887646c9`（测试 pointer API）；`bash-56849f54bd2042d7`、`bash-ca777b4353bb40a7`（fixture locator/fake host）；`bash-ba177603969f428c`（代码语言丢失）；`bash-31cc577deef04e30`、`bash-903adb2301db49f2`、`bash-5e9edfa5ccdf43c0`、`bash-a66e10529e7b4540`（观测未等待 smooth scroll / stale element）；`bash-851aa306e64b4500`（前序 tooltip 遮住下一选择）。失败从未用 JS 修改选区或点击来强行绕过；修正准备/定位后重新开始受影响流程。
- 中间阶段 exit 0 但不作为最终验收：`bash-580cc35440304611`、`bash-104bad3ceddb43b7`（宽松 fake，结论撤回）；`bash-2bfd9cce2b6f4361`、`bash-bc2638d03a8a4dff`（rich 几何初验，随后发现标签裁切，以最终 rich 替代）。

调查用 shell 源码摘录与提取脚本已从 fixture 源目录删除；官方 bundle 未复制进仓库。截图/缓存/派生审计材料仅位于被忽略目录。

推荐两张最终截图：[完整右上 display 标签](<.screenshots/refactor/evidence/rich-02-display-question.png>)、[reader 公式原生复制粘贴](<.screenshots/refactor/evidence/copy-07-reader-inline-native-paste.png>)。

## 接管

源码与构建说明见 [README](<README.md>)，模块/契约见 [DESIGN](<DESIGN.md>)。用户审查生成物后自行选择目标 profile 手动安装；本轮不代劳覆盖生产环境。
