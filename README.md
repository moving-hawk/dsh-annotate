# dsh-annotate

简体中文 | [English](<README.en.md>)

为 DeepSeek Harness（DSH）Web 提供划词追问、本地笔记、公式引用与对话 Navigator 的增强插件。

当前版本：**v0.18.3**｜[架构与配置参考](<DESIGN.md>)｜[验证基线与审计摘要](<SUMMARY.md>)

---

## 核心特性

### 划词追问、本地笔记与双层预览

在回复正文的文字、公式或代码块上直接打标追问或记录本地笔记（仅存当前浏览器，永不上传）。标记处保留原文下划线，**悬停即可即时预览**内容，**右键可打开持久预览**（并排 Markdown Reader）对照阅读；所有待发送追问自动汇总为输入框上方的浮动胶囊，不打断输入节奏。

![批注打标与悬停预览](<docs/screenshots/annotation-hover.png>)

### 行间公式编号与跨轮引用

回复中的行间公式自动在左侧显示编号，提问与回复中可直接引用指定公式，不再需要反复复述或翻找上文。引用处同样支持**悬停预览公式与上下文**、**右键打开持久预览**；拖选正文或公式复制时可自动导出纯净文本与 TeX 源码。

![公式编号与悬浮预览](<docs/screenshots/formula-clip.png>)

### 对话 Navigator 与持久预览

对话左侧常驻悬浮 **Navigator**，以刻度轨道纵览全部轮次，支持收藏星标、跨轮快速跳转，以及在浮窗中直接悬停预览各轮批注；右键任意批注或公式角标可打开**持久预览**（并排 Markdown Reader）对照原文。全部偏好设置集成在 DSH 原生插件设置页中，修改即时生效。

![左侧 Navigator 与持久预览](<docs/screenshots/navigator.png>)

---

## 使用

- **创建批注 / 复制**：拖选正文后 **右键**，选择「追问 / 笔记 / 复制」。
- **引用与发送**：点击输入框上方的暂存胶囊插入引用；或在输入框键入独立 `!` 呼出补全浮层，按编号、原文、笔记或公式源码检索（`!轮次-序号!`、`!Fn-m!`、`!all!`），补充说明以空行结束。点击输入框内胶囊 `×` 仅移出当前草稿，不删除待发送记录。
- **预览与跳转**：悬停角标或引用即时预览，左键点击跳转原文，**右键打开持久预览**（并排 Markdown Reader）。
- **偏好设置**：在 DSH「侧栏 → 插件 → `dsh-annotate`」中调整悬停延迟、折叠阈值等 9 项偏好设置（详见 [DESIGN.md](<DESIGN.md>)）。

---

## 安装与卸载

### 前置依赖

- **Node.js** `>= 22`
- **DeepSeek Harness** `>=0.3.0-0 <0.4.0`（当前适配验证基线：`0.3.0-rc.4`）

### 安装：DSH 官方 CLI（推荐）

```bash
dsh plugin --profile YOUR_PROFILE add @moving-hawk/dsh-annotate
```

- `YOUR_PROFILE` 为目标 profile 名（如 `web`）。
- npm 包名为 `@moving-hawk/dsh-annotate`，GitHub 仓库名为 `moving-hawk/dsh-annotate`。
- 备用：从 GitHub 源码安装 `dsh plugin --profile YOUR_PROFILE add github:moving-hawk/dsh-annotate`（也可传入完整地址 `https://github.com/moving-hawk/dsh-annotate`）。
- `npm run install:plugin -- --profile <name>` 仅适用于源码 checkout（`scripts/` 未打进 npm 包）。
- 安装完成后重启 DSH 使其生效。

### 安装：DSH Web 插件管理页面

1. 打开 DSH Web，进入「**侧栏 → 插件 → 已安装**」。
2. 点击右上角 **添加插件**（Add plugin），粘贴 `@moving-hawk/dsh-annotate`（或源码地址 `https://github.com/moving-hawk/dsh-annotate`）并点击 **安装**。
3. 安装完成后点击 **立即启用**。

### 卸载

```bash
dsh plugin --profile YOUR_PROFILE remove @moving-hawk/dsh-annotate
```

或在「侧栏 → 插件 → `dsh-annotate`」页面点击卸载。卸载不会清除浏览器 `localStorage` 中已保存的批注、笔记与偏好设置。

---

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
