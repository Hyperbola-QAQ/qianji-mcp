/** Operator CLI inside the private service container. Keep issue stdout out of logs. */
import { SQL } from "bun";
import { generatePatToken } from "./data-store.ts";

const [action, target, scope] = process.argv.slice(2);
if (!process.env.QIANJI_MCP_DATABASE_URL || !process.env.QIANJI_MCP_AGENT_ORIGIN)
  throw Error("Agent mode required");
const db = new SQL(process.env.QIANJI_MCP_DATABASE_URL);
try {
  const result = await db.begin(async (tx) => {
    if (action === "list")
      return await tx`SELECT p.id,p.remark,p.expires_at,a.can_write,a.remote FROM pats p
      JOIN qj_agents a ON a.pat_id=p.id ORDER BY p.id`;
    if (action === "issue") {
      if (!target || !["read", "write"].includes(scope) || !/^[a-zA-Z0-9_.-]{1,64}$/.test(target))
        throw Error("issue NAME read|write");
      const [owner] = await tx`SELECT account_id FROM qj_owner FOR UPDATE`;
      if (!owner || (await tx`SELECT id FROM pats WHERE remark=${target}`).length)
        throw Error("Missing owner or duplicate label");
      const token = generatePatToken();
      const now = Math.floor(Date.now() / 1000);
      const [p] = await tx`INSERT INTO pats (token,account_id,remark,role,created_at,expires_at)
        VALUES (${token},${owner.account_id},${target},'user',${now},${now + 90 * 86400}) RETURNING id`;
      await tx`INSERT INTO qj_agents VALUES (${p.id},${scope === "write"},true)`;
      return token;
    }
    if (!/^[1-9]\d*$/.test(target)) throw Error("Expected remote PAT id");
    if (action === "scope" && ["read", "write"].includes(scope))
      return await tx`UPDATE qj_agents SET can_write=${scope === "write"}
      WHERE pat_id=${target} AND remote RETURNING pat_id`;
    if (action === "revoke")
      return await tx`DELETE FROM pats p USING qj_agents a WHERE a.remote AND p.id=a.pat_id AND p.id=${target} AND p.role='user' RETURNING p.id`;
    throw Error("list | issue NAME read|write | scope ID read|write | revoke ID");
  });
  if (typeof result === "string") console.log(result);
  else if (!result.length) throw Error("No matching agent");
  else console.log(JSON.stringify(result));
} catch {
  console.error("Agent operation failed. Check arguments, unique label and current grants before retrying.");
  process.exitCode = 1;
} finally {
  await db.close();
}
