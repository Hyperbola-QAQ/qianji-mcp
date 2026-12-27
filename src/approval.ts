import { randomUUID } from "node:crypto";
import type { AuthenticatedPat } from "./auth.ts";
import type { DataStore } from "./data-store.ts";
import type { MoneyTrackService } from "./qianji-service.ts";
import type { CallToolResult, InputRequiredResult } from "@modelcontextprotocol/server";

export type Grant = "read" | "write";
export type Check = (p: AuthenticatedPat, external: boolean) => Promise<Grant | undefined>;
type Action = () => Promise<CallToolResult | InputRequiredResult>;
type State = "pending" | "running" | "rejected" | "expired" | "completed" | "uncertain" | "cancelled";
interface Entry {
  id: string;
  patId: number;
  accountId: number;
  agent: string;
  name: string;
  details: string;
  expires: number;
  state: State;
  execute?: () => Promise<State>;
  result?: unknown;
}

export const reads = new Set([
  "list_books",
  "list_book_members",
  "list_assets",
  "list_debt_accounts",
  "list_categories",
  "list_tags",
  "get_user_info",
  "list_bills",
  "get_bills",
  "get_bill_statistics",
  "get_budget",
]);
export const mutations = new Set([
  "create_bills",
  "update_bills",
  "delete_bills",
  "create_transfer",
  "update_transfer",
  "create_refund",
  "update_refund",
  "delete_refund",
  "reimburse_bills",
  "delete_reimbursement",
  "cancel_reimbursements",
  "set_user_timezone",
  "refresh_cache",
]);

function targets(input: object): string[] {
  const ids = new Set<string>();
  for (const [key, value] of Object.entries(input)) {
    if (/^(?:billId|sourceBillId|refundBillId|reimbursementBillId)$/.test(key)) ids.add(value);
    if (key === "billIds" || key === "sourceBillIds") for (const id of value) ids.add(id);
    if (key === "updates") for (const update of value) ids.add(update.billId);
  }
  return [...ids];
}

// Single replica. Only the validated callback is retained. No request payload can be
// supplied at decision time. Losing the process invalidates outstanding approvals.
export class Approvals {
  private entries = new Map<string, Entry>();
  readonly origin: string;
  readonly check: Check;
  constructor(origin: string, check: Check) {
    this.origin = origin;
    this.check = check;
  }
  private transition(e: Entry, state: State) {
    e.state = state;
    if (state !== "pending") e.execute = undefined;
    console.info("approval", e.id, e.patId, e.name, state);
  }
  private sweep() {
    const now = Date.now();
    for (const e of this.entries.values()) {
      if (e.state === "pending" && e.expires <= now) this.transition(e, "expired");
      if (e.state !== "running" && e.expires + 600_000 <= now) this.entries.delete(e.id);
    }
  }
  async request(
    p: AuthenticatedPat,
    external: boolean,
    store: DataStore,
    service: MoneyTrackService,
    name: string,
    input: object,
    execute: Action,
  ) {
    const pat = await store.verifyPat(p.token);
    if (
      !mutations.has(name) ||
      !pat ||
      pat.id !== p.patId ||
      !pat.accountId ||
      pat.accountId !== p.accountId ||
      (await this.check(p, external)) !== "write"
    )
      throw Error("Forbidden");
    const accountId = pat.accountId;
    const ids = targets(input);
    const snapshot = async () => {
      const before = ids.length ? await service.getBills(accountId, ids) : [];
      if (before.length !== ids.length) throw Error("无法核实原账单，请刷新后确认");
      return JSON.stringify({ before, input }, null, 2);
    };
    const details = await snapshot();
    this.sweep();
    for (const item of this.entries.values()) {
      if (
        item.patId === pat.id &&
        item.name === name &&
        item.details === details &&
        ["pending", "running"].includes(item.state)
      )
        return this.status(p, item.id);
    }
    if (details.length > 128000 || this.entries.size >= 128) throw Error("审批队列已满或批次过大");
    const e: Entry = {
      id: randomUUID(),
      patId: pat.id,
      accountId,
      agent: pat.remark,
      name,
      details,
      expires: Date.now() + 300_000,
      state: "pending",
      execute: async () => {
        if ((await snapshot()) !== details || (await this.check(p, external)) !== "write") return "cancelled";
        const now = await store.verifyPat(p.token);
        if (!now || now.id !== pat.id || now.accountId !== accountId || Date.now() >= e.expires)
          return "cancelled";
        const result = await execute();
        if (!("content" in result) || result.isError) return "uncertain";
        e.result = result.structuredContent;
        return "completed";
      },
    };
    this.entries.set(e.id, e);
    this.transition(e, "pending");
    return this.status(p, e.id);
  }
  status(p: AuthenticatedPat, id: string) {
    this.sweep();
    const e = this.entries.get(id);
    if (!e || p.patId !== e.patId || p.accountId !== e.accountId)
      throw Error("审批记录不可用，请核对账单，勿自动重试");
    return {
      id,
      state: e.state,
      expires: new Date(e.expires).toISOString(),
      approvalUrl: this.origin + "/approve",
      result: e.result,
    };
  }
  pending() {
    this.sweep();
    return [...this.entries.values()]
      .filter((e) => e.state === "pending")
      .map(({ id, agent, name, details, expires }) => ({ id, agent, name, details, expires }));
  }
  async decide(id: string, approve: boolean) {
    this.sweep();
    const e = this.entries.get(id);
    if (!e || e.state !== "pending" || !e.execute) throw Error("审批已失效");
    const run = e.execute;
    // Consume synchronously before the first await, including on upstream failure.
    this.transition(e, approve ? "running" : "rejected");
    if (approve) {
      try {
        this.transition(e, await run());
      } catch {
        this.transition(e, "uncertain");
      }
    }
    return e.state as State;
  }
}
