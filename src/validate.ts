import {
  AbusError,
  INBOX_STATUSES,
  MESSAGE_STATUSES,
  MESSAGE_TYPES,
  type InboxStatus,
  type MessageStatus,
  type MessageType,
} from "./types.js";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;

export function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new AbusError(`${field} is required`, "VALIDATION");
  }
  return value.trim();
}

export function requireName(value: unknown, field: string): string {
  const name = requireNonEmpty(value, field);
  if (!NAME_RE.test(name)) {
    throw new AbusError(
      `${field} must start with a letter or digit and use only letters, digits, '.', '_', ':', or '-'`,
      "VALIDATION",
    );
  }
  return name;
}

export function requireKey(value: unknown, field: string): string {
  const key = requireNonEmpty(value, field);
  if (!KEY_RE.test(key)) {
    throw new AbusError(
      `${field} must start with a letter or digit and use only letters, digits, '.', '_', ':', '/', or '-'`,
      "VALIDATION",
    );
  }
  return key;
}

export function parseMessageType(value: unknown): MessageType {
  const type = requireNonEmpty(value, "type");
  if (!MESSAGE_TYPES.includes(type as MessageType)) {
    throw new AbusError(
      `type must be one of: ${MESSAGE_TYPES.join(", ")}`,
      "VALIDATION",
    );
  }
  return type as MessageType;
}

export function parseMessageStatus(value: unknown): MessageStatus {
  const status = requireNonEmpty(value, "status");
  if (!MESSAGE_STATUSES.includes(status as MessageStatus)) {
    throw new AbusError(
      `status must be one of: ${MESSAGE_STATUSES.join(", ")}`,
      "VALIDATION",
    );
  }
  return status as MessageStatus;
}

export function parseInboxStatus(value: unknown): InboxStatus {
  const status = requireNonEmpty(value, "status");
  if (!INBOX_STATUSES.includes(status as InboxStatus)) {
    throw new AbusError(
      `status must be one of: ${INBOX_STATUSES.join(", ")}`,
      "VALIDATION",
    );
  }
  return status as InboxStatus;
}

export function parseCapabilities(value: unknown): string[] {
  if (value == null || value === "") {
    return [];
  }
  if (Array.isArray(value)) {
    return uniqueStrings(value.map((item) => String(item).trim()).filter(Boolean));
  }
  if (typeof value === "string") {
    return uniqueStrings(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    );
  }
  throw new AbusError("capabilities must be a CSV string or string array", "VALIDATION");
}

export function parseArtifacts(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed)) {
          throw new Error("not an array");
        }
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      } catch {
        throw new AbusError("artifacts must be a JSON array or list of paths", "VALIDATION");
      }
    }
    return [trimmed];
  }
  throw new AbusError("artifacts must be a list of paths", "VALIDATION");
}

export function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map((item) => String(item));
  } catch {
    return [];
  }
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}
