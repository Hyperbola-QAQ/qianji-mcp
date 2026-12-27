import { SQL } from "bun";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { Approvals, type Check } from "./approval.ts";
import page from "./approve.html.txt" with { type: "text" };
import skill from "./skill/SKILL.md" with { type: "text" };
import readme from "./skill/README.md" with { type: "text" };

export interface OwnerKey {
  id: string;
  publicKey: string;
  counter: number;
}
export interface Keys {
  load(): Promise<OwnerKey | undefined>;
  enroll(key: OwnerKey): Promise<boolean>;
  advance(old: number, next: number): Promise<boolean>;
}

// Pin the account on first boot. Never follow subsequent PAT rebindings.
export async function openPortal(url: URL, origin: string, bootstrapHash: string, ownerPat: number) {
  if (
    !/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
    !/^[a-f0-9]{64}$/.test(bootstrapHash) ||
    !/^postgres(ql)?:$/.test(url.protocol) ||
    !Number.isSafeInteger(ownerPat) ||
    ownerPat < 1
  ) {
    throw Error("Invalid approval configuration");
  }
  const sql = new SQL({ url, adapter: "postgres", max: 2 });
  await sql.begin(async (tx) => {
    await tx.unsafe(
      "CREATE TABLE IF NOT EXISTS qj_owner (singleton BOOLEAN PRIMARY KEY CHECK(singleton), account_id BIGINT NOT NULL, credential TEXT, pub TEXT, counter BIGINT)",
    );
    await tx.unsafe(
      "CREATE TABLE IF NOT EXISTS qj_agents (pat_id BIGINT PRIMARY KEY REFERENCES pats(id) ON DELETE CASCADE, can_write BOOLEAN NOT NULL DEFAULT FALSE, remote BOOLEAN NOT NULL DEFAULT FALSE)",
    );
    const created = await tx`INSERT INTO qj_owner(singleton,account_id)
      SELECT true,account_id FROM pats WHERE id=${ownerPat} AND role='user' AND account_id IS NOT NULL
      ON CONFLICT DO NOTHING RETURNING singleton`;
    if (created.length) await tx`INSERT INTO qj_agents VALUES (${ownerPat},true,false)`;
    if (!(await tx`SELECT singleton FROM qj_owner`).length) throw Error("Missing bound owner");
  });
  const keys: Keys = {
    async load() {
      const [r] = await sql`SELECT credential,pub,counter FROM qj_owner WHERE credential IS NOT NULL`;
      if (r) return { id: r.credential, publicKey: r.pub, counter: Number(r.counter) };
    },
    async enroll(k) {
      return (
        (
          await sql`UPDATE qj_owner SET credential=${k.id},pub=${k.publicKey},counter=${k.counter}
        WHERE credential IS NULL RETURNING singleton`
        ).length === 1
      );
    },
    async advance(old, next) {
      return (
        (await sql`UPDATE qj_owner SET counter=${next} WHERE counter=${old} RETURNING singleton`).length === 1
      );
    },
  };
  const check: Check = async (p, external) => {
    if (p.role !== "user" || !p.accountId) return;
    const [r] = await sql`SELECT a.can_write,a.remote FROM qj_agents a JOIN pats p ON p.id=a.pat_id
      JOIN qj_owner o ON o.account_id=p.account_id WHERE p.id=${p.patId} AND p.account_id=${p.accountId} AND p.role='user'`;
    if (r && (!external || r.remote)) return r.can_write ? "write" : "read";
  };
  return new Portal(new Approvals(origin, check), keys, bootstrapHash, async () => {
    await sql.close();
  });
}

type Challenge = { challenge: string; action: string; id: string; expires: number };
const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000",
};
export class Portal {
  readonly queue: Approvals;
  private keys: Keys;
  private hash: string;
  readonly close: () => Promise<void>;
  private challenges = new Map<string, Challenge>();
  private window = 0;
  private count = 0;
  constructor(queue: Approvals, keys: Keys, hash: string, close = async () => {}) {
    this.queue = queue;
    this.keys = keys;
    this.hash = hash;
    this.close = close;
  }
  async route(req: Request): Promise<Response | undefined> {
    const url = new URL(req.url);
    const origin = this.queue.origin;
    const rpID = new URL(origin).hostname;
    const error = (status: number) => new Response(null, { status, headers });
    if (req.headers.get("host") !== rpID || (req.headers.has("origin") && req.headers.get("origin") !== origin))
      return error(403);
    if (url.search || url.hash) return error(400);
    if (req.method === "GET" && ["/skill/SKILL.md", "/skill/README.md"].includes(url.pathname)) {
      return new Response((url.pathname.endsWith("SKILL.md") ? skill : readme).replaceAll("{{ORIGIN}}", origin), {
        headers: { ...headers, "content-type": "text/markdown; charset=utf-8" },
      });
    }
    if (url.pathname === "/approve" && req.method === "GET") {
      const nonce = randomUUID();
      return new Response(page.replaceAll("{{NONCE}}", nonce), {
        headers: {
          ...headers,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'nonce-" +
            nonce +
            "'; style-src 'nonce-" +
            nonce +
            "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        },
      });
    }
    if (!["/approve", "/mcp"].includes(url.pathname)) return error(404);
    if (this.window < Date.now()) {
      this.window = Date.now() + 60000;
      this.count = 0;
    }
    if (++this.count > 360) return error(429);
    if (req.method === "POST") {
      const n = Number(req.headers.get("content-length") ?? -1);
      if (n < 1 || !Number.isSafeInteger(n) || n > (url.pathname === "/approve" ? 65536 : 262144))
        return error(413);
      if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? "")) return error(415);
    }
    if (url.pathname === "/mcp") return undefined;
    if (req.method !== "POST" || req.headers.get("origin") !== origin || req.headers.has("authorization"))
      return error(403);
    try {
      const { action, id = "", code, ticket, response } = await req.json();
      const key = await this.keys.load();
      const reply = (data: unknown) => Response.json(data, { headers });
      if (!ticket) {
        for (const [k, v] of this.challenges) if (v.expires <= Date.now()) this.challenges.delete(k);
        if (this.challenges.size >= 100) return error(429);
        let options;
        if (action === "enroll") {
          if (
            key ||
            typeof code !== "string" ||
            !timingSafeEqual(createHash("sha256").update(code).digest(), Buffer.from(this.hash, "hex"))
          )
            return error(403);
          options = await generateRegistrationOptions({
            rpID,
            rpName: "钱迹审批",
            userName: "owner",
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
          });
        } else {
          if (!key || !["list", "approve", "reject"].includes(action)) return error(403);
          if (action !== "list" && !this.queue.pending().some((v) => v.id === id)) return error(409);
          options = await generateAuthenticationOptions({
            rpID,
            allowCredentials: [{ id: key.id }],
            userVerification: "required",
          });
        }
        const nonce = randomUUID();
        this.challenges.set(nonce, { action, id, challenge: options.challenge, expires: Date.now() + 90000 });
        return reply({ ticket: nonce, options });
      }
      const c = this.challenges.get(ticket);
      this.challenges.delete(ticket);
      if (!c || c.expires <= Date.now() || c.id !== id || c.action !== action) return error(403);
      const expected = {
        expectedOrigin: origin,
        expectedRPID: rpID,
        expectedChallenge: c.challenge,
        requireUserVerification: true,
      };
      if (c.action === "enroll" && !key) {
        const result = await verifyRegistrationResponse({ ...expected, response });
        if (!result.verified) return error(403);
        const k = result.registrationInfo.credential;
        if (
          !(await this.keys.enroll({
            id: k.id,
            publicKey: Buffer.from(k.publicKey).toString("base64url"),
            counter: k.counter,
          }))
        )
          return error(409);
        return reply({ state: "registered" });
      }
      if (!key || response.id !== key.id || c.action === "enroll") return error(403);
      const result = await verifyAuthenticationResponse({
        ...expected,
        response,
        credential: {
          id: key.id,
          publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")),
          counter: key.counter,
        },
      });
      if (!result.verified || !(await this.keys.advance(key.counter, result.authenticationInfo.newCounter)))
        return error(403);
      if (c.action === "list") return reply({ items: this.queue.pending() });
      return reply({ state: await this.queue.decide(c.id, c.action === "approve") });
    } catch {
      return error(403);
    }
  }
}
