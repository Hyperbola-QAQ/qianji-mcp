# 钱迹 · Codex、WorkBuddy 和 DeepSeek Harness

每个 Agent 用自己的普通 PAT 连接同一个钱迹服务。技能包只包含操作说明、Codex 元数据和可选的离线计算脚本。安装技能不会开通账本权限。无需 OAuth 或 Plugin。

| 入口 | 用途 |
| --- | --- |
| [下载 qianji.zip](https://qianji.example.com/skill/qianji.zip) | 完整技能目录，解压后应只有一层 `qianji/SKILL.md` |
| [查看 SKILL.md](../skills/qianji/SKILL.md) | 先检查核心指引，完整技能含 references 和 scripts |
| `https://qianji.example.com/mcp` | Streamable HTTP 服务器，连接名统一为 `qianji` |
| [本人审批页](https://qianji.example.com/approve) | 仅本人在浏览器操作，Agent 不登录 |

从源码安装时，复制仓库的 `skills/qianji`，用实际 HTTPS 源站替换示例域名。在线模板已使用当前部署地址。先核实域名和管理员，再配置凭据。已有同名连接时请沿用它，尤其不要把仅限本机的 PAT 发往公网。

## 1. 选择客户端

### Codex

- 把 `qianji` 目录放入个人技能目录 `~/.codex/skills/`。也可用支持的共享目录 `~/.agents/skills/`，两处只装一份。
- 新设备将 [config.toml 片段](./codex/config.toml) 合并至 `~/.codex/config.toml`，让 Codex 进程能读取独立环境变量 `QIANJI_CODEX_PAT`。单独存入令牌值，不带 `Bearer ` 前缀。本机已使用隧道和凭据助手时跳过这步。
- `agents/openai.yaml` 只声明 `qianji` 依赖，不替换已有地址。让客户端重新加载技能与 MCP 后，用 `$qianji` 显式调用，或直接说“帮我查钱迹本月收支”。

### WorkBuddy

- 在“技能 → 添加技能 → 上传技能”选择完整 ZIP。也可以将解压出的 `qianji` 目录安装到用户技能目录 `~/.workbuddy/skills/`。
- 先保护**用户级** MCP 配置。WorkBuddy 5.11.8 随附的命令行工具在检查连接时会把展开后的令牌写回配置文件。请将配置目录和文件限制为仅本人可读写，在 Linux 或 macOS 上分别使用 `0700` 和 `0600`，并排除共享和云同步。若要求令牌不能落盘，先不要用这个模板。
- 在“插件 → MCP 服务器 → 配置 MCP”中把 [mcp.json 示例](./workbuddy/mcp.json) 的 `mcpServers.qianji` 合入用户配置，保留原有服务器。传输类型为 `http`，请求头为 `Authorization`。使用独立的环境变量 `QIANJI_WORKBUDDY_PAT`，从继承该变量的环境启动客户端。不要把真实令牌放在项目中。
- 若 401，先检查客户端是否支持请求头变量展开及进程是否继承变量。换发后检查配置是否已写入旧值，必要时恢复模板占位符再启动。检查时不要将含请求头的配置复制到聊天中。

### dsh（DeepSeek Harness）

- 将 `qianji` 目录放在 `$DSH_HOME/skills/`，默认是 `~/.dsh/skills/`。已在 `~/.agents/skills/` 安装时不必再复制。
- 使用带 MCP 管理器的 Web 或桌面 profile，在 dsh 的凭据存储中设置 `QIANJI_DSH_PAT`，也可通过该进程独立的环境变量提供。使用 [cordis.patch.yml 追加片段](./dsh/cordis.patch.yml)，保留 `${credential:QIANJI_DSH_PAT}` 原文。
- 可先在本地用 `dsh web --patch ./cordis.patch.yml --dump-config` 检查组合是否成功。完整配置可能包含其他敏感信息，不要上传。使用 `dsh web --patch ./cordis.patch.yml` 加载，或将片段追加到所用 profile 的 `cordis.patch.yml`。只选一种，避免重复注册。若已有同名服务，直接在管理器中编辑它。

## 2. 验证与日常使用

- 凭据按客户端隔离。只向每个客户端提供自己的变量，别把三个 PAT 一起放在全局启动脚本、技能目录、仓库、URL 或聊天中。
- 检查工具清单，再问“只读列出可用账本数量，不显示名称和 ID”。查账成功后可试“比较这个月和上月同期的餐饮支出”。不要通过创建测试账单验收。
- 当前版本只读 PAT 有 11 个查询工具。公网读写 PAT 有 25 个工具，含 `get_approval`。本机私网读写多一个重新登录工具 `connect_qianji`，共 26 个。以实际权限和工具清单为准。
- 写入申请仅在本人确认后执行。先在可信浏览器完成本人通行密钥绑定。凭据和绑定码都不要交给 Agent。以原 PAT 查询状态，只有 `completed` 表示完成。情况不明先查账，不重复提交。
- 401 检查凭据、是否过期和是否允许远程连接。403 检查部署域名、Origin 和权限。429 降低查询频次。旧工具清单请重新加载客户端。设备丢失时撤销对应 PAT，不影响其他设备。
