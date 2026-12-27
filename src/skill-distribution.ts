import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";

// Only these repository assets are public. No client-supplied filesystem paths.
const skillFiles = [
  "SKILL.md",
  "agents/openai.yaml",
  "references/analysis.md",
  "references/bookkeeping.md",
  "references/approval.md",
  "scripts/compare.py",
];
const templates = ["codex/config.toml", "workbuddy/mcp.json", "dsh/cordis.patch.yml"];
const example = "https://qianji.example.com";
const source = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

export function skillDistribution(origin: string) {
  const assets = new Map<string, string>();
  const files: Record<string, Uint8Array> = {};
  for (const name of skillFiles) {
    const text = source("skills/qianji/" + name);
    files["qianji/" + name] = strToU8(text);
    assets.set("/skill/" + name, text);
  }
  const archive = zipSync(files, { mtime: new Date(2000, 0, 1), level: 6 });
  for (const name of templates) {
    assets.set("/skill/clients/" + name, source("clients/" + name).replaceAll(example, origin));
  }
  const guide = source("clients/README.md")
    .replaceAll(example, origin)
    .replaceAll("](../skills/qianji/", "](" + origin + "/skill/")
    .replaceAll("](./", "](" + origin + "/skill/clients/");
  assets.set("/skill/README.md", guide);

  return (path: string, headers: Record<string, string>) => {
    if (path === "/skill/qianji.zip") {
      return new Response(archive, {
        headers: { ...headers, "content-type": "application/zip", "content-disposition": 'attachment; filename="qianji.zip"' },
      });
    }
    const text = assets.get(path);
    if (text === undefined) return new Response(null, { status: 404, headers });
    const mime = path.endsWith(".md") ? "text/markdown" : path.endsWith(".json") ? "application/json" : "text/plain";
    return new Response(text, { headers: { ...headers, "content-type": mime + "; charset=utf-8" } });
  };
}
