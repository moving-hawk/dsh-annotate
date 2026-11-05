# 审计测试运行环境说明

本测试运行环境用于 GUI 自动化与交互测试。严格隔离工作区，不读取或修改生产 `~/.dsh` 配置、用户现有浏览器配置，亦不连接或影响既有 `:3080` 实例。

所有可变数据均存放在工作区临时目录 [.screenshots/audit-runtime/](<../.screenshots/audit-runtime/>)（已加入 [.gitignore](<../.gitignore>)）：包含独立 `HOME`、`TMPDIR`、`DSH_HOME`、`DSH_AGENTS_HOME`、浏览器缓存及运行日志。

## 测试目标服务

| 目标标识 | 访问地址 | 说明 |
|---|---|---|
| fixture | `http://127.0.0.1:38173/fixture/app.html` | 合成宿主环境，仅挂载官方 Markdown 渲染器；追加 `?native=1` 启用公共交互路径 |
| fixture reader | `http://127.0.0.1:38173/fixture/reader.html` | Reader 独立测试页面 |
| fixture renderer | `http://127.0.0.1:38173/fixture/renderer.html` | 官方 `MarkdownText` 纯渲染测试页面 |
| real host | `http://127.0.0.1:38380/` | 真实 `dsh web` 宿主，挂载隔离的 `DSH_HOME` 与本地确定性 provider |

## 服务启动与停止

### 1. 静态 Fixture 服务（端口 38173）
```bash
python test/refactor-gui-server.py
```

### 2. 隔离真实宿主服务（端口 38380，阻塞运行，建议使用后台任务或独立终端）
- **首次初始化启动（必需 `--fresh`）**：临时环境在清理后或首次创建时，必须加上 `--fresh` 参数，脚本才会自动向隔离 profile 链接 `dsh-annotate` 插件并选定 bundle：
  ```bash
  /usr/sbin/python test/audit_host.py --fresh --port 38380
  ```
- **保留历史数据重启**：若仅重启宿主且需保留当前测试会话与已安装插件配置，省略 `--fresh`：
  ```bash
  /usr/sbin/python test/audit_host.py --port 38380
  ```

- **停止服务**：对进程发送 `SIGTERM` 或停止对应的后台任务（[audit_host.py](<audit_host.py>) 会自动清理子进程组）。
- **凭据与模型隔离**：宿主进程严格采用环境变量白名单（仅保留基础 `PATH/LANG/TERM/TZ` 及临时目录环境变量），不继承外部 API Key。宿主使用本地确定性 provider [local_provider.mjs](<local_provider.mjs>) 生成回复，无外部网络请求。
- **登录凭据保护**：一次性登录链接由脚本自动安全存储在临时凭据文件中，严禁将登录链接或 token 写入公开报告。

## GUI 交互控制器

```bash
# 启动交互式浏览器控制器
/usr/sbin/python test/gui_control.py --target fixture   # 或 --target host
```

- 支持单步命令交互（输入 `help` 查看命令列表，`quit` 退出并关闭浏览器）。
- 支持脚本执行（`--script FILE`）或单条执行（`-c 'shot t1_initial'`）。
- 截图默认保存至 [.screenshots/audit-20261105/](<../.screenshots/audit-20261105/>)（可通过 `--shots DIR` 覆盖）。
- **黑盒约束**：控制器 [gui_control.py](<gui_control.py>) 仅模拟真实 GUI 操作（点击、输入、按键、双击、拖拽、选区、原生滚动等）与只读观察（文本、HTML、属性、截图），严禁通过 JavaScript 脚本直接篡改页面状态。

## 测试边界与注意事项

1. **环境边界**：Fixture 产生的数据仅作为合成测试证据，不可作为真实宿主的端到端验收依据；真实宿主行为由 `:38380` 验证。
2. **生产环境防护**：绝对严禁将测试脚本指向生产 `:3080` 或生产 profile。
