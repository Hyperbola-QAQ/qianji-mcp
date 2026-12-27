import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { Approvals, mutations } from "../src/approval.ts";
import { Portal } from "../src/owner.ts";

const origin = "https://ledger.example.org";
const portal = new Portal(
  new Approvals(origin, async () => undefined),
  { load: async () => undefined, enroll: async () => false, advance: async () => false },
  "0".repeat(64),
);
async function serve(path: string, method = "GET", headers: Record<string, string> = {}) {
  const res = await portal.route(new Request(origin + "/skill/" + path, {
    method, headers: { host: "ledger.example.org", ...headers },
  }));
  if (!res) throw Error("Unexpected MCP route");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  return res;
}

test("the downloadable package is identical to the local skill, including all its references", async () => {
  const zip = await serve("qianji.zip");
  expect(zip.status).toBe(200);
  expect(zip.headers.get("content-type")).toBe("application/zip");
  expect(zip.headers.get("content-disposition")).toContain("qianji.zip");
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  const root = new URL("../skills/qianji/", import.meta.url);
  const expected = ["SKILL.md", "agents/openai.yaml", "references/analysis.md",
    "references/approval.md", "references/bookkeeping.md", "scripts/compare.py"];
  expect(Object.keys(files).sort()).toEqual(expected.map(p => "qianji/" + p));
  for (const name of expected) {
    const text = strFromU8(files["qianji/" + name]!);
    expect(text).toBe(readFileSync(new URL(name, root), "utf8"));
    expect(text).toBe(await (await serve(name)).text());
    expect(text).not.toMatch(/mt_pat_|https?:\/\/|Bearer |QIANJI_\w+_PAT/);
  }
  const skill = strFromU8(files["qianji/SKILL.md"]!);
  expect(skill).toStartWith("---\nname: qianji\n");
  for (const name of readdirSync(new URL("references/", root))) {
    expect(skill).toContain("](references/" + name + ")");
    expect(files["qianji/references/" + name]).toBeDefined();
  }
});

test("guide and client templates use the deployed origin and distinct credential references", async () => {
  const guide = await serve("README.md");
  expect(guide.headers.get("content-type")).toContain("text/markdown");
  const text = await guide.text();
  expect(text).not.toMatch(/qianji\.example\.com|\]\(\.|mt_pat_|\{\{ORIGIN\}\}/);
  for (const file of ["qianji.zip", "SKILL.md", "clients/codex/config.toml",
    "clients/workbuddy/mcp.json", "clients/dsh/cordis.patch.yml"]) {
    expect(text).toContain("](" + origin + "/skill/" + file + ")");
  }
  const codex = Bun.TOML.parse(await (await serve("clients/codex/config.toml")).text()) as {
    mcp_servers: { qianji: Record<string, unknown> };
  };
  expect(codex.mcp_servers.qianji).toMatchObject({
    url: origin + "/mcp", bearer_token_env_var: "QIANJI_CODEX_PAT", default_tools_approval_mode: "writes",
  });
  expect(codex.mcp_servers.qianji.tools).toEqual(
    Object.fromEntries([...mutations].map(name => [name, { approval_mode: "prompt" }])),
  );
  const wb = await serve("clients/workbuddy/mcp.json");
  expect(wb.headers.get("content-type")).toContain("application/json");
  expect(await wb.json()).toEqual({ mcpServers: { qianji: {
    type: "http", url: origin + "/mcp", headers: { Authorization: "Bearer ${QIANJI_WORKBUDDY_PAT}" },
  } } });
  const dsh = Bun.YAML.parse(await (await serve("clients/dsh/cordis.patch.yml")).text());
  expect(dsh).toEqual([{ insert: [{
    id: "mcp-server-qianji", name: "@deepseek-ai/dsh-mcp-manager/server",
    config: {
      serverName: "qianji", transport: "streamable-http", url: origin + "/mcp",
      headers: { Authorization: "Bearer ${credential:QIANJI_DSH_PAT}" }, toolCallTimeoutMs: 120000,
    },
  }] }]);
});

test("only explicit public files are served on the configured host", async () => {
  for (const path of ["", "src/owner.ts", "clients/.env", "clients/README.md",
    "%2e%2e%2fpackage.json", "scripts/compare.py.bak", "SKILL.md/extra"]) {
    expect((await serve(path)).status).toBe(404);
  }
  expect((await serve("qianji.zip", "POST")).status).toBe(404);
  expect((await serve("SKILL.md?key=unexpected")).status).toBe(400);
  expect((await serve("qianji.zip", "GET", { host: "wrong.example.org" })).status).toBe(403);
  expect((await serve("SKILL.md", "GET", { origin: "https://other.example.org" })).status).toBe(403);
});
