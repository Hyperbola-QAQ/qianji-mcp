# 钱迹 Agent 接入

1. 由管理员为每个 Agent 单独签发只读或可提交写入申请的 PAT。
2. 客户端选择 Streamable HTTP，地址为 {{ORIGIN}}/mcp。通过密钥配置设置 Authorization 请求头，格式为 Bearer 后接一个空格和专属 PAT。无需 OAuth。
3. 将 [SKILL.md]({{ORIGIN}}/skill/SKILL.md) 保存到客户端支持的 qianji 技能目录，核对后启用。技能文档不负责自动授权。
4. 验证 tools/list。只读设备看不到写入工具。写入请求必须由本人访问 [审批页]({{ORIGIN}}/approve) 使用通行密钥确认。查询结果时请使用同一个 PAT。
5. 设备丢失或停用请立即撤销对应 PAT。不要共用令牌。
