# 单账号多设备模式

该模式要求 PostgreSQL 和一个已绑定的普通 PAT。启用前先完成管理网络内的初次绑定。
仅运行一个副本。将 3001 端口的 /mcp、/approve 和 /skill/ 路径前缀接入 HTTPS 反代，保留 Host、Origin、Content-Type 和 Content-Length，禁用请求体、认证头及响应体日志。3000 为私网管理端口，始终隔离。

公开文档由 [静态文件清单](src/skill-distribution.ts) 限定。/skill/qianji.zip 包含完整技能，/skill/README.md 链接三端配置模板。模板地址来自 QIANJI_MCP_AGENT_ORIGIN，技能内不固定地址，所有客户端均须自行配置独立授权。参见[接入说明](clients/README.md)。

- QIANJI_MCP_AGENT_ORIGIN 填 HTTPS 源站，例如 https://ledger.example.org，不带尾斜杠。未设置时保持上游兼容模式，没有审批保护，绝不能把旧监听端口转向公网。
- QIANJI_MCP_OWNER_PAT_ID 仅用于首次初始化。服务把账号固定到该 PAT 已绑定的钱迹账号，并授权该 PAT 本地读写。其余普通 PAT 默认拒绝。管理员 PAT 仅限私网管理工具。
- QIANJI_MCP_OWNER_HASH 填单独生成的随机 32 字节绑定码（先转为十六进制字符串）的 SHA-256 小写十六进制摘要，计算时不含换行。把原码离线交给本人，在可信浏览器访问 /approve 完成一次性通行密钥注册。注册前不能批准，注册后销毁原码。一个账号只允许一把通行密钥，建议使用支持跨设备同步的密钥。丢失时需管理员离线核实身份并重新配置，切勿直接清空公钥后复用旧码。

## 在服务容器中管理远程设备

用 bun src/agents.ts list 查看权限。issue NAME read 或 issue NAME write 向同一账号签发独立的 90 天远程 PAT。仅签发时输出一次，须将标准输出直接重定向到权限为 0600 的新文件，不要打印、记录或交给模型。scope ID read、scope ID write 可调整已有远程权限，revoke ID 立即撤销。不得把本机 PAT 分发给其他设备。

## 写入语义

只读允许 11 个查询工具。写入工具提交的参数经校验后留在内存中，返回申请编号。写入者查询 get_approval 获取结果。本人在 /approve 用通行密钥查看清单，核对原账单和请求参数，每次决定单独验证。批准后直接执行一次，无需 Agent 重发。共享队列最多 128 项。5 分钟内未批准的请求失效，结果在原到期时间后再保留 10 分钟。重启清空队列。日志只记录审批编号、PAT 编号、工具名和状态。

本地账号重新登录仍经私网 connect_qianji。解绑不对 Agent 开放。账单比较使用本地同步快照，无法阻止钱迹云端并发修改。批次可能部分成功。网络中断、状态未知或服务重启时先回查账单，禁止自动重试。应用级限流为 MCP 与审批合计每分钟 360 个请求，网关应按需要另设边缘防护。
