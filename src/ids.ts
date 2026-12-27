import { randomUUID } from "node:crypto";

export function newMessageId(): string {
  return `msg_${randomUUID().replaceAll("-", "")}`;
}

export function newThreadId(): string {
  return `thr_${randomUUID().replaceAll("-", "")}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
