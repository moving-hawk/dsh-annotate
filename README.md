# dsh-annotate · v0.15.0

在 DSH Web 助手正文上追问、记私人笔记，或保格式复制。原文保留标记；引用可回到原文，右键可并排阅读原始 Markdown 正文。

## 使用

选中一条助手消息中的文字、公式或代码，工具条提供 **追问 / 笔记 / 复制**：

- **追问**：一键创建当前提问轮的 `!2-1!`，立即插入草稿引用；不必先写注释。只有真正引用的追问会经 codec 展开并发送。
- **笔记**：填写并保存，编号如 `N1-1`，按**原回复轮次**分配。笔记不进入草稿芯片、发送 codec、批量引用、待发送集合或轮次重排。侧栏的「追问」会显式复制出当前轮的新追问并插入草稿，原笔记不变。
- **复制**：保留公式 TeX、代码换行与缩进。普通 `Ctrl+C` / `Cmd+C` 同样处理正文与阅读浮窗的选区；输入框中的正常复制不被接管。公式选中局部也复制整式，行内带 `$`，独立公式带 `$$`；代码局部、整块及正文混选使用围栏保格式。

同段的追问与笔记标记可以同时显示，同类重叠保留历史。私人笔记仅表示不经插件发送，并不表示加密：数据仍保存在当前浏览器 localStorage。

### 编号与修订

- 追问 `!n-m!` 的 `n` 是提问轮，而非来源回复轮；笔记 `Nn-m` 的 `n` 是来源回复轮。
- 未发送追问可以编辑；已发送追问的修订会创建**当前轮副本并立即插入草稿**，旧记录不变，新记录携带历史引用链。
- 发送后，已引用追问编号保留；未引用追问移至下一提问轮。笔记不参与此重编号。
- 批量引用仅作用于追问：`!all!` 为当前待发送集合；`!2-*!`、`!2-[1,3]!`、`!2-[1-3]!` 为指定提问轮/序号。

### 阅读与跳转

- 消息中的引用、草稿芯片：**左键回原文，右键打开正文 reader**。
- 原文上标：左键跳到最近的**消息引用**，不跳草稿；没有消息引用时打开编辑。右键原文标记/下划线查看该处历史。
- 悬停原文标记可查看对应注释及已发送的**整条提问**，便于回看历史疑惑。
- Reader 复用官方 `MarkdownText`；只取公开 snapshot 的助手 `text` blocks，不取 reasoning、运行中内容、用户节点或渲染后的 `textContent`。
- 正文 reader 默认宽约 640px，高度最多半屏，并避开输入框；窄窗口/侧栏可用宽度不足时收缩。顶部可拖动；移出不关闭；`Esc`、再次右键同一来源或浮窗内右键关闭。
- 正文、KaTeX、代码高亮保持官方渲染；代码默认字体沿用宿主 token（本机默认 11px），没有另外的字体偏好设置。

发送文本示例：

```text
!2-1! “装饰器要在重渲染后重新应用。” — 为什么？
```

宿主提示词要求模型回复对应疑问时在段首引用该 `!2-1!`；客户端不保证模型一定遵守。

## 源码与构建

源码分为 [core](<src/core.js>)、[styles](<src/styles.js>)、[selection](<src/selection.js>)、[decorations](<src/decorations.js>)、[reader](<src/reader.js>)、[app](<src/app.js>)、[client](<src/client.js>)。固定顺序拼接为单一 loader 产物 [client bundle](<lib/client.js>)，不引入 bundler 依赖。

```bash
npm run build
npm run check
```

`check` 校验生成物是否过期、JavaScript 语法及 Node 测试；不要直接编辑生成物。设计契约见 [DESIGN](<DESIGN.md>)，本次验收证据和限制见 [SUMMARY](<SUMMARY.md>)。

## 安装：仅用户手动执行

本轮未安装、切换全局插件或修改生产 profile。先审查 [安装脚本](<install.sh>) 与 [bundle 选择脚本](<scripts/select-bundle.mjs>)，确定目标 profile 与旧插件冲突后，再由用户执行：

```bash
npm run build
npm run check
DSH_PROFILE=YOUR_CHOSEN_PROFILE ./install.sh
# 卸载也应显式指定同一个目标：
DSH_PROFILE=YOUR_CHOSEN_PROFILE ./uninstall.sh
```

安装会写目标 profile，不能视为隔离测试。客户端改动需要宿主重新获取生成 bundle；宿主提示词改动需要重新装载插件。仅有 HMR 接收端并不保证源码自动更新；未经确认同 checkout 的 Web 构建 watcher，不承诺免刷新。

## 安全验收

不要运行旧的 `test/gui_*.py`：它们不符合本轮隔离策略，部分读取生产凭据或操作真实会话。

新测试仅使用合成 DOM、snapshot 和严格 fake ctx。Firefox 的 HOME、profile、TMPDIR、缓存、日志、截图均在工作区的被忽略目录内；不读生产 profile，不连接模型、不写真实会话，不启动替代 DSH server。

经批准的静态 fixture 仅监听 `127.0.0.1:38173`，采用文件白名单与禁止网络连接的 CSP。它从本机官方安装的 shell 捕获原始共享 renderer，在应用 boot 前主动停止；官方 CSS/字体仅本地只读映射。依赖路径与当前 hash 固定在测试脚本中，升级宿主后需要核对，不是可移植的通用测试发行包。

```bash
# 在独立、可跟踪的终端/managed job 中启动；结束必须显式关闭：
python test/refactor-gui-server.py
# 另一个终端依次运行（涉及系统剪贴板的脚本必须串行）：
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-reader.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-app.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-app.py --native
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-copy.py
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-rich.py
# 可选：读取官方最终 Shiki DOM 的语言元数据
PYTHONDONTWRITEBYTECODE=1 python test/refactor-gui-dom.py
```

**边界：这不是 `3080` 真实 GUI 的端到端验收。** 官方 Chat host、多插件选择菜单优先级、真实 Lexical/IME、分页加载、RPC、模型回复、生产 profile 安装与跨设备持久化均不能由 fake ctx 证明。
