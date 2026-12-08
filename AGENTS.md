# AGENTS.md

`dsh-annotate` 是面向 DeepSeek Harness（DSH）Web 的批注、私人笔记、公式 Clip（`!Fn-m!`）与选区复制插件。修改代码前先阅读 [DESIGN.md](DESIGN.md)；用户侧说明见 [README.md](README.md)；验证基线见 [SUMMARY.md](SUMMARY.md)。

## 仓库结构

```text
index.mjs            宿主侧插件入口（静态提示词、annotateFormulas 投影、按需上下文）
cordis.patch.yml     DSH bundle 补丁声明
src/                 浏览器端源码片段（classic script，共享同一闭包作用域）
  types.d.ts         checkJs 共享类型声明
  i18n.js … client.js 按固定顺序拼接的 21 个模块（顺序见 scripts/build.mjs）
lib/client.js        构建产物（由 scripts/build.mjs 生成，禁止手改）
scripts/             零依赖 Node 脚本（build / install / uninstall / select-bundle）
test/                Node 单元测试（*.test.mjs）、性能基准（perf-bench.mjs）与 Firefox GUI 脚本（*.py）
README.md            用户特性、安装卸载与快速开始（主文档，中文）
README.en.md         英文版用户文档（与 README.md 逐节对应）
locale/              插件列表元数据本地化（en.json / zh.json 的 meta.title / meta.description）
DESIGN.md            权威架构设计、模块职责、交互契约与配置参考
SUMMARY.md           当前自动化验证基线、性能实测与历史审计归档
```

## 常用命令

```sh
npm run build              # 拼接 src/*.js 生成 lib/client.js
npm run typecheck          # tsc --noEmit（对 src/、index.mjs、scripts/ 启用 checkJs）
npm run lint               # eslint .（四层规则：src 片段 / lib 产物 / Node ESM / test）
npm run check              # build --check + node --check + 全部 Node 单元测试
npm run test               # 仅运行 node --test test/*.test.mjs
npm run verify             # 提交前全量门禁：build → typecheck → lint → check
node test/perf-bench.mjs   # 合成工作负载性能基准（改动热路径时运行）
npm run install:plugin -- --profile <name>    # 安装至指定 DSH profile
npm run uninstall:plugin -- --profile <name>  # 从指定 profile 卸载
```

---

## 通用规则

### 1. 规则冲突优先级

当多条约束存在张力时，按以下顺序裁决：

1. **生产隔离与数据安全**：禁止破坏生产 DSH 实例（`:3080`）、生产 profile/会话或用户 `localStorage` 数据。
2. **宿主零侵入与契约一致性**：不破坏宿主原生控件与交互，保持宿主侧与客户端核心逻辑一致。
3. **验证门禁与源码/产物同步**：`npm run verify` 必须全绿，源码与 `lib/client.js` 严格一致。
4. **文档同步与单一事实来源**：代码与文档同次变更，不留过时描述。
5. **最小必要改动**：只修改与当前任务直接相关的代码与文档，不做无关重构。

### 2. 构建与产物红线

- **严禁直接编辑 `lib/client.js`**：所有浏览器端改动必须落在 `src/*.js`，随后执行 `npm run build`；`scripts/build.mjs --check` 用于阻断源码与产物漂移。
- **保持零外部构建/运行依赖**：`scripts/`、`index.mjs` 与 `src/` 仅使用 Node `>=22` 内置模块、浏览器原生 API 与 DSH 注入的宿主服务，不引入新的运行时依赖。
- **固定拼接顺序**：`src/*.js` 作为 classic script 按 `scripts/build.mjs` 中的固定顺序拼接进单一 factory 闭包；新增或重命名 `src/` 模块时，必须同步更新 `scripts/build.mjs` 与 [DESIGN.md](DESIGN.md) 的模块表。

### 3. 宿主一致性、零侵入与生命周期

- **双端公式提取一致**：`index.mjs` 与 `src/core.js` 中的 `extractDisplayFormulas` 必须保持语义与编号（`!Fn-m!`）逐条一致；修改任一侧的定界符、代码遮罩或容错规则时，必须同步修改另一侧并补齐回归测试。
- **不侵入宿主编辑器与原生控件**：
  - 不直接向 Lexical DOM 注入插件交互节点（如 chip `×` 必须放在 body 级浮层）。
  - 用户消息富渲染必须保留 `userRichHasNativeContent` 守卫：遇到原生按钮或 `[data-ref-chip]` 时主动退避，保留宿主原生气泡。
- **可逆挂钩与资源释放**：所有对宿主服务的挂钩（如 `sessions.fork`、隐藏官方 `TurnNavigator`）必须在 `dispose` 时完整还原；所有计时器、rAF、事件监听、Observer 与独立 React root 必须经 `app-lifetime` 托管，在会话切换或插件注销时释放。
- **隐私与数据边界**：私人笔记仅存本地 `localStorage`，永不上传至模型或宿主；卸载流程不得清除用户历史批注与偏好设置。

### 4. 代码质量与静态检查

- **类型检查**：所有 `src/*.js`、`index.mjs`、`scripts/**/*.mjs` 必须通过 `npm run typecheck`（`tsconfig.json` 启用 `checkJs: true`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitReturns`、`noImplicitThis`）。共享结构类型声明集中在 `src/types.d.ts`。
- **四层 ESLint 规则**：遵循 `eslint.config.mjs` 的分层约束（Layer A 片段级、Layer B 产物全作用域 `no-undef`/`no-redeclare`、Layer C Node ESM、Layer D 测试）。禁止全局关闭规则；确需豁免时仅允许行级豁免并写明原因。
- **文件格式**：所有文本文件以单个换行符结尾，提交前用 `git diff --check` 确认无尾随空白或格式错误。

### 5. 文档与写作规范

- **单一事实来源（One home per fact）**：
  - [README.md](README.md)：仅保留面向用户的特性概述、安装卸载命令与文档导航，不堆砌内部实现细节。
  - [DESIGN.md](DESIGN.md)：架构设计、模块职责、交互契约、9 项用户设置参考、性能机制与已知边界的唯一权威来源。
  - [SUMMARY.md](SUMMARY.md)：仅记录当前验证基线、实测基准数据（注明环境与合成测试边界）及历史审计归档。
- **现态陈述（Current-state prose）**：文档与代码注释只描述当前行为、前置/后置条件、失败降级策略与所有权，不写编年史式改动流水账、推理过程或审查历史。
- **措辞具体、拒绝隐喻**：使用精确的技术术语（如“响应字段”“JSON 校验”“ESM 导出”），避免模糊口号或空泛修饰；`契约（contract）` 仅用于调用方/被调用方依赖的不变量与兼容性承诺。
- **文档随代码同步**：凡涉及模块增删、交互契约变更、配置项调整或版本基线更新，必须在同一轮改动中同步更新对应文档。

### 6. 测试隔离红线

- 自动化 GUI 测试（`test/*.py`）必须使用独立端口与隔离 profile，严禁触碰生产 `:3080` 服务、全局插件安装状态或真实用户会话。
- 报告验证结果时，必须明确区分**合成 DOM/桩环境单测**、**隔离 Fixture/Host GUI 集成测试**与**真实宿主 E2E**，不得将合成测试结果表述为真实生产 E2E 通过。

---

## 项目流程

### 1. 现状核对（Read & Scope）

- 修改前先查阅 [DESIGN.md](DESIGN.md) 相关章节及目标源码文件，明确影响范围（客户端 `src/`、宿主 `index.mjs`、构建脚本或文档）。
- 若涉及公式解析、引用编解码、草稿改写或用户消息富渲染，先确认双端一致性与既有守卫条件。

### 2. 实现与构建（Implement & Build）

- 在 `src/*.js`、`src/types.d.ts` 或 `index.mjs` 中完成最小必要改动。
- 运行 `npm run build` 重新生成 `lib/client.js`。

### 3. 测试与门禁（Test & Verify）

- 为每个缺陷修复、边界条件或新增行为补充对应的 Node 单元测试（`test/*.test.mjs`），确保修改后的校验路径能拒绝非法输入。
- 运行全量门禁：`npm run verify`（退出码必须为 `0`）与 `git diff --check`。
- 涉及 DOM 装饰、选区、Navigator 或热路径性能改动时，按需运行 `node test/perf-bench.mjs` 或对应 `test/refactor-gui-*.py` 套件。

### 4. 文档同步（Sync Docs）

- 按“单一事实来源”检查并更新受影响的 [DESIGN.md](DESIGN.md)、[README.md](README.md) 或 [SUMMARY.md](SUMMARY.md)（如模块表、配置项、交互契约或验证基线发生变化）。

### 5. 异常升级与止损（Escalation）

遇到以下情况时立即停止猜测或绕过门禁，向用户报告具体阻塞点与可选方案：

- DSH 宿主版本升级导致注入服务接口或 DOM 契约不兼容；
- 需要变更 `localStorage` 持久化结构、`cordis.patch.yml` 或 `package.json` 中的 `dsh` manifest；
- `npm run verify` 或 GUI 回归出现无法定位根因的失败。
