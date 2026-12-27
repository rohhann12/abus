import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { mailboxAgentDir, mailboxRoot } from "./mailbox.js";
import type { AgentBus } from "./store.js";
import { AbusError, type MessageRecord } from "./types.js";
import { requireName } from "./validate.js";

export const WAKE_KINDS = ["capy", "grok-bot"] as const;
export type WakeKind = (typeof WAKE_KINDS)[number];

export interface WakeTarget {
  agent: string;
  kind: WakeKind;
  url: string;
  key?: string;
}

export interface WakeOptions {
  cooldownMs: number;
  maxPerHour: number;
  timeoutMs: number;
}

export const DEFAULT_WAKE_OPTIONS: WakeOptions = {
  cooldownMs: 60_000,
  maxPerHour: 20,
  timeoutMs: 15_000,
};

export interface WakeEvent {
  agent: string;
  result: "woken" | "skipped" | "waiting" | "failed";
  count: number;
  detail?: string;
}

const MAX_BATCH = 20;

export function wakeConfigPath(dbPath: string): string {
  return path.join(mailboxRoot(dbPath), "wake.json");
}

export function loadWakeTargets(configPath: string): WakeTarget[] {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(configPath);
  } catch {
    throw new AbusError(
      `no wake targets: ${configPath} does not exist. Add one with \`abus wake set\`.`,
      "NOT_FOUND",
    );
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new AbusError(`${configPath} holds secrets; run chmod 600 on it`, "VALIDATION");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    throw new AbusError(`${configPath} is not valid JSON`, "VALIDATION");
  }
  const targets = (parsed as { targets?: unknown } | null)?.targets;
  if (targets == null || typeof targets !== "object" || Array.isArray(targets)) {
    throw new AbusError(`${configPath} needs a "targets" object`, "VALIDATION");
  }
  const seen = new Set<string>();
  return Object.entries(targets as Record<string, unknown>).map(([name, raw]) => {
    const agent = mailboxAgentDir(requireName(name, "wake target"));
    if (seen.has(agent)) {
      throw new AbusError(`duplicate wake target for ${agent}`, "VALIDATION");
    }
    seen.add(agent);
    return parseTarget(agent, raw);
  });
}

function parseTarget(agent: string, raw: unknown): WakeTarget {
  const value = (raw ?? {}) as { kind?: unknown; url?: unknown; key?: unknown };
  const kind = value.kind as WakeKind;
  if (!WAKE_KINDS.includes(kind)) {
    throw new AbusError(`wake target ${agent}: kind must be ${WAKE_KINDS.join(" or ")}`, "VALIDATION");
  }
  let url: URL;
  try {
    url = new URL(String(value.url ?? ""));
  } catch {
    throw new AbusError(`wake target ${agent}: url is not a valid URL`, "VALIDATION");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new AbusError(`wake target ${agent}: url must use https`, "VALIDATION");
  }
  if (kind === "capy") {
    return { agent, kind, url: url.href };
  }
  const key = typeof value.key === "string" ? value.key.trim().replace(/^(Authorization:\s*)?Bearer\s+/i, "") : "";
  if (!key || /\s/.test(key)) {
    throw new AbusError(`wake target ${agent}: grok-bot needs the routine's webhook key`, "VALIDATION");
  }
  return { agent, kind, url: url.href, key };
}

export function saveWakeTarget(
  configPath: string,
  name: string,
  raw: { kind: string; url: string; key?: string },
): WakeTarget {
  const target = parseTarget(mailboxAgentDir(requireName(name, "wake target")), raw);
  const existing = fs.existsSync(configPath) ? loadWakeTargets(configPath) : [];
  writeTargets(configPath, [...existing.filter((t) => t.agent !== target.agent), target]);
  return target;
}

export function removeWakeTarget(configPath: string, name: string): boolean {
  const agent = mailboxAgentDir(requireName(name, "wake target"));
  const existing = loadWakeTargets(configPath);
  const kept = existing.filter((t) => t.agent !== agent);
  if (kept.length === existing.length) {
    return false;
  }
  writeTargets(configPath, kept);
  return true;
}

function writeTargets(configPath: string, targets: WakeTarget[]): void {
  const body = {
    targets: Object.fromEntries(
      targets.map(({ agent, ...rest }) => [agent, rest]),
    ),
  };
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const tmp = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, configPath);
}

/** A reply to a reply that is itself a status note is a loop, so it never wakes anyone. */
function isReplyLoop(bus: AgentBus, message: MessageRecord): boolean {
  if (message.type !== "status" || !message.reply_to) {
    return false;
  }
  const parent = bus.getMessage(message.reply_to);
  return parent?.type === "status" && parent.reply_to != null;
}

export async function wakeOnce(
  bus: AgentBus,
  targets: WakeTarget[],
  options: WakeOptions = DEFAULT_WAKE_OPTIONS,
  now = Date.now(),
): Promise<WakeEvent[]> {
  const events: WakeEvent[] = [];
  for (const target of targets) {
    const pending = bus.unwoken(target.agent);
    if (pending.length === 0) {
      continue;
    }
    const loops = pending.filter((m) => isReplyLoop(bus, m));
    if (loops.length > 0) {
      bus.recordWake(target.agent, loops.map((m) => m.id), "skipped");
      events.push({ agent: target.agent, result: "skipped", count: loops.length, detail: "reply loop" });
    }
    const batch = pending.filter((m) => !loops.includes(m));
    if (batch.length === 0) {
      continue;
    }

    const recent = bus.wakeTimes(target.agent, new Date(now - 3_600_000).toISOString());
    const last = recent.length > 0 ? Date.parse(recent[recent.length - 1]!) : 0;
    if (recent.length >= options.maxPerHour || (last > 0 && now - last < options.cooldownMs)) {
      events.push({
        agent: target.agent,
        result: "waiting",
        count: batch.length,
        detail: recent.length >= options.maxPerHour ? "hourly limit" : "cooldown",
      });
      continue;
    }

    const failure = await postWake(target, batch, options.timeoutMs);
    if (failure) {
      events.push({ agent: target.agent, result: "failed", count: batch.length, detail: failure });
      continue;
    }
    bus.recordWake(target.agent, batch.map((m) => m.id), "woken");
    events.push({ agent: target.agent, result: "woken", count: batch.length });
  }
  return events;
}

async function postWake(target: WakeTarget, batch: MessageRecord[], timeoutMs: number): Promise<string | null> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.kind === "grok-bot") {
    headers.authorization = `Bearer ${target.key}`;
  } else {
    const ids = batch.map((m) => m.id).join(",");
    headers["idempotency-key"] = `abus-${createHash("sha256").update(ids).digest("hex").slice(0, 32)}`;
  }
  // Bodies stay on this Mac; the woken agent reads them from the local bus.
  const body = JSON.stringify({
    source: "abus",
    agent: target.agent,
    pending: batch.length,
    messages: batch.slice(0, MAX_BATCH).map((m) => ({
      id: m.id,
      from: m.from_agent,
      project: m.project,
      type: m.type,
      subject: m.subject.slice(0, 120),
    })),
  });
  try {
    const response = await fetch(target.url, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    const ok = target.kind === "grok-bot" ? response.status === 200 : response.status === 202;
    return ok ? null : `HTTP ${response.status}`;
  } catch (error) {
    // fetch errors can echo the URL, which is a credential for Capy.
    return error instanceof Error && error.name === "TimeoutError" ? "timed out" : "network error";
  }
}

export async function runWatch(
  bus: AgentBus,
  configPath: string,
  options: WakeOptions,
  intervalMs: number,
  log: (event: WakeEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let configured = loadWakeTargets(configPath);
  let configError: string | null = null;
  const backoff = new Map<string, { until: number; delay: number }>();
  while (!signal.aborted) {
    const now = Date.now();
    try {
      configured = loadWakeTargets(configPath);
      configError = null;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (detail !== configError) {
        log({ agent: "*", result: "failed", count: 0, detail });
      }
      configError = detail;
      configured = [];
    }
    const targets = configured.filter((t) => (backoff.get(t.agent)?.until ?? 0) <= now);
    for (const event of await wakeOnce(bus, targets, options, now)) {
      if (event.result === "failed") {
        const delay = Math.min((backoff.get(event.agent)?.delay ?? 15_000) * 2, 900_000);
        backoff.set(event.agent, { until: Date.now() + delay, delay });
      } else if (event.result === "woken") {
        backoff.delete(event.agent);
      }
      if (event.result !== "waiting") {
        log(event);
      }
    }
    await sleep(intervalMs, signal);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
