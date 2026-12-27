import { test, expect } from "bun:test";
import { Store } from "../src/data-store.ts";
import { createHttpApplication, loadConfig } from "../src/http-server.ts";
import { MoneyTrackService } from "../src/qianji-service.ts";
import { QianjiClient } from "../src/qianji-client.ts";
import { Approvals, type Grant } from "../src/approval.ts";
import { Portal } from "../src/owner.ts";

function fixture() {
  const store = new Store(":memory:");
  const admin = store.ensureAdminPat("mt_pat_" + "a".repeat(64));
  const writer = store.createPat("Workstation", null);
  const account = store.bindPat(writer.id, "sim", "test", "device");
  const reader = store.createPat("Phone", null, account.id);
  const service = new MoneyTrackService(
    store,
    new QianjiClient({
      fetch: async () => {
        throw Error("offline");
      },
    }),
  );
  let grant: Grant = "write";
  const queue = new Approvals("https://example.org", async (p) => (p.patId === writer.id ? grant : "read"));
  const portal = new Portal(
    queue,
    { load: async () => undefined, enroll: async () => false, advance: async () => false },
    "0".repeat(64),
  );
  const app = createHttpApplication(
    loadConfig({ QIANJI_MCP_ADMIN_PAT: admin.token }),
    store,
    service,
    undefined,
    portal,
  );
  async function request(token: string, name?: string, args: object = {}, external = true, path = "/mcp") {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: name ? "tools/call" : "tools/list",
      params: name ? { name, arguments: args } : {},
    });
    const res = await app.fetch(
      new Request("https://example.org" + path, {
        method: "POST",
        body,
        headers: {
          host: "example.org",
          authorization: "Bearer " + token,
          accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        },
      }),
      external,
    );
    const s = await res.text();
    if (res.status !== 200) return { status: res.status };
    const data = JSON.parse(
      s.startsWith("{")
        ? s
        : s
            .split("\n")
            .filter((x) => x.startsWith("data:"))
            .at(-1)!
            .slice(5),
    );
    return data.result ?? data;
  }
  return {
    admin,
    writer,
    reader,
    queue,
    request,
    store,
    account,
    service,
    downgrade() {
      grant = "read";
    },
    async close() {
      await app.close();
      store.close();
    },
  };
}

test("public surface denies management, hides mutations and blocks direct calls for read-only agents", async () => {
  const f = fixture();
  try {
    expect((await f.request(f.admin.token)).status).toBe(401);
    expect((await f.request(f.writer.token, undefined, {}, true, "/connect")).status).toBe(404);
    const tools = (await f.request(f.reader.token)).tools;
    expect(tools.length).toBe(11);
    expect(tools.every((x: { annotations: { readOnlyHint: boolean } }) => x.annotations.readOnlyHint)).toBe(true);
    for (const name of [
      "set_user_timezone",
      "delete_bills",
      "create_pat",
      "connect_qianji",
      "disconnect_qianji",
    ]) {
      const r = await f.request(f.reader.token, name, { timezone: "UTC" });
      expect(Boolean(r.error || r.isError)).toBe(true);
    }
    expect(f.queue.pending()).toHaveLength(0);
    const writer = (await f.request(f.writer.token)).tools.map((t: { name: string }) => t.name);
    expect(writer).toContain("create_bills");
    expect(writer).not.toContain("connect_qianji");
    expect(writer).not.toContain("disconnect_qianji");
  } finally {
    await f.close();
  }
});

test("both sockets require approval, deduplicate, reject replay and isolate status by PAT", async () => {
  const f = fixture();
  try {
    const submit = async (external: boolean) =>
      (await f.request(f.writer.token, "set_user_timezone", { timezone: "UTC" }, external)).structuredContent;
    const a = await submit(false);
    expect(a.state).toBe("pending");
    expect((await submit(true)).id).toBe(a.id);
    expect(f.store.requireAccount(f.account.id).timeZone).not.toBe("UTC");
    const both = await Promise.allSettled([f.queue.decide(a.id, true), f.queue.decide(a.id, true)]);
    expect(both.filter((v) => v.status === "fulfilled")).toHaveLength(1);
    expect(f.store.requireAccount(f.account.id).timeZone).toBe("UTC");
    expect((await f.request(f.writer.token, "get_approval", { id: a.id })).structuredContent.state).toBe(
      "completed",
    );
    expect(() =>
      f.queue.status(
        {
          token: f.reader.token,
          role: "user",
          accountId: f.account.id,
          patId: f.reader.id,
          resource: new URL(f.queue.origin),
        },
        a.id,
      ),
    ).toThrow();
  } finally {
    await f.close();
  }
});

for (const mode of ["expired", "rejected", "downgraded", "revoked"]) {
  test("a " + mode + " request cannot execute", async () => {
    const f = fixture();
    const now = Date.now;
    try {
      const { id } = (await f.request(f.writer.token, "set_user_timezone", { timezone: "UTC" })).structuredContent;
      if (mode === "expired") Date.now = () => now() + 301000;
      if (mode === "downgraded") f.downgrade();
      if (mode === "revoked") f.store.deletePat(f.writer.id);
      if (mode === "expired") await expect(f.queue.decide(id, true)).rejects.toThrow();
      else
        expect(await f.queue.decide(id, mode !== "rejected")).toBe(mode === "rejected" ? "rejected" : "cancelled");
      expect(f.store.requireAccount(f.account.id).timeZone).not.toBe("UTC");
    } finally {
      Date.now = now;
      await f.close();
    }
  });
}

test("only approved normalized bill input executes, uncertain results never retry", async () => {
  const f = fixture();
  try {
    let writes = 0;
    f.service.createBills = async (_, bills) => {
      writes++;
      expect(bills[0].money).toBe(25);
      throw Error("lost upstream response");
    };
    const args = { bills: [{ type: 0, money: 25, categoryId: "5", remark: "test" }] };
    const r = await f.request(f.writer.token, "create_bills", args);
    expect(r.structuredContent.state).toBe("pending");
    expect(writes).toBe(0);
    expect(JSON.parse(f.queue.pending()[0].details).input.bills[0].money).toBe(25);
    expect(await f.queue.decide(r.structuredContent.id, true)).toBe("uncertain");
    await expect(f.queue.decide(r.structuredContent.id, true)).rejects.toThrow();
    expect(writes).toBe(1);
  } finally {
    await f.close();
  }
});
test("changed cached bill cancels delete; agent credentials cannot approve", async () => {
  const f = fixture();
  try {
    let money = 12;
    f.service.getBills = async () => [{ id: "42", money }];
    const { id } = (await f.request(f.writer.token, "delete_bills", { billIds: ["42"] })).structuredContent;
    expect((await f.request(f.writer.token, undefined, {}, true, "/approve")).status).toBe(403);
    money = 42;
    expect(await f.queue.decide(id, true)).toBe("cancelled");
  } finally {
    await f.close();
  }
});
