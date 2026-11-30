# 隔离真实 DSH 测试运行环境

本运行环境用**安装版真实 `dsh web`**（当前 `0.2.2-rc.2`）做 GUI 与复制验收，不使用 fake ctx/合成宿主替代。严格隔离工作区：不读取或修改生产 `~/.dsh`、生产 profile、生产凭据，也不连接或影响既有 `:3080` 实例。

所有可变数据都在 [.screenshots/real-host-20261117/runtime/](<../.screenshots/real-host-20261117/runtime/>)（已 gitignore）：

| 路径 | 用途 |
|---|---|
| `home/`、`tmp/`、`cache/`、`config/`、`data/` | 隔离的 `HOME`/`TMPDIR`/XDG |
| `dsh-home/` | 隔离 `DSH_HOME`（profile 与 session 存储） |
| `agents-home/` | 隔离 `DSH_AGENTS_HOME` |
| `workspace/` | 测试会话的工作区（空目录，不是生产 repo） |
| `overlay.yml` | 本次 `--patch` 覆盖层（绝对源码路径） |
| `provider/` | 复制到 runtime 的本地确定性 provider |
| `host-login-url` | 一次性登录 URL，**0600，含凭据，禁止写入报告/截图** |
| `host-meta.json`、`READY`、`logs/host.log`、`host.pid` | 非凭据状态与日志（token 已脱敏） |

## 设计

- 通过 `--patch <runtime>/overlay.yml` 直接按绝对源码路径挂载：
  - `dsh-annotate` 的 `index.mjs`（本地 frozen v0.18.2，`lib/client.js` SHA256 必须为 `bd94a586db4ed4e262cf177815229a3fc03679799b552a6bff4b546850563870`，否则脚本拒绝启动）；
  - `local_provider.mjs` 确定性本地 provider（无网络、无 API key），`agent-default-model` 指向 `audit-local`。
- 不调用 `scripts/install.mjs`，不执行 `plugin_manager`/profile 安装，不改当前 profile。
- 子进程只接收白名单 env（`PATH/LANG/TERM/TZ/USER` 等）和隔离目录变量；不继承任何外部 API key。
- 无遥测：overlay 关闭 `product-analytics`、`desktop-product-telemetry`、`otel`、`session-telemetry-otel`。
- 每次启动前确认 `127.0.0.1:38380` 空闲，且拒绝 `:3080`。

## 启动 / 停止 / 清理

```bash
# 启动（阻塞；请用 managed background job 或独立终端持有它）
python3 test/audit_host.py --fresh --port 38380

# 启动成功的唯一信号：
#   HOST_READY http://127.0.0.1:38380/
# 该行只在 Loader settle + auditStartupEntries 后打印；令牌不打印。
# 一次性登录 URL 在 runtime/host-login-url（0600），交给 Firefox 官方登录跳转。
```

- **停止**：对 managed job 发送 SIGTERM / `job_kill`；脚本会终止整个子进程组并删除 `READY`。
- **保留会话重启**：省略 `--fresh`；`--fresh` 只清空隔离 `DSH_HOME`/`DSH_AGENTS_HOME`。
- **清理**（必须先确认 host 已停止且 `:38380` 空闲）：
  ```bash
  rm -rf .screenshots/real-host-20261117/runtime
  ```
- **登录**：Firefox 使用 `host-login-url` 中的官方 URL；URL 含一次性 token，只允许留在 0600 文件与浏览器地址栏，禁止打印、截图或写报告。

## 合成数学数据

`local_provider.mjs` 对每次普通对话返回同一份确定性回复，包含：

- 普通 prose 与行内代码；
- 行内公式 `$x^2+y^2=z^2$`；
- 独立公式 `a^2+b^2=c^2`、`\int_0^1 x^2\,dx=\frac{a+b}{c+d}`；
- 两行两列 `aligned`；
- 带编号 `\mathbb{R}+x^2=y^2\tag{1}`；
- `cases`；
- 列表、引用与收尾段落。

`purpose: 'session-title'` 的辅助调用返回短标题，不返回整段数学。Terra 通过真实 GUI 新建会话并发一条 prompt 即可得到上述回复；无需伪造 DOM 或直接写生产 session。

## 自查证据（本次准备阶段）

- 真实 `dsh web` 启动成功，登录页 200，boot manifest 含 `dsh-annotate` 条目；
- `/plugins/??dsh-annotate/client.js&rev=…` 200，内容含 `PLUGIN_VERSION = '0.18.2'`、`katex-tag`、`prepareTexLeaves`；
- 同一 overlay 下真实 `dsh headless` 返回确定性数学回复，证明 provider 与 `agent-default-model` 路由可用；
- 启动脚本不打印 token；selftest 后已停止进程、释放端口并删除登录文件。

## 边界

- 真实宿主只证明安装版 DSH 上的行为，不证明生产 `:3080` 的当前 profile/缓存。
- 浏览器 profile、截图与复验脚本归 Terra；本目录只提供隔离 host 与数据。
- 生产防护：禁止把测试脚本指向 `:3080` 或生产 profile；禁止读取/复制 `~/.dsh` 的生产资料。
