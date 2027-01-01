/** Track requests waiting for a person's answer without expiring into approval. */

export type WaitingInput = {
  kind: "approval" | "score" | "flagged";
  itemId: string;
  itemName: string;
  version: string;
  operation: "download" | "load";
  reason: string;
};

export type WaitingRequest = WaitingInput & {
  id: string;
  askedAt: string;
  status: "waiting" | "approved" | "refused";
  answeredAt: string | null;
};

type RequestKey = {
  kind: WaitingInput["kind"];
  itemId: string;
  version: string;
  operation: "download" | "load";
};

const kinds = new Set<string>(["approval", "score", "flagged"]);
const operations = new Set<string>(["download", "load"]);
const snapshotKeys = new Set<string>(["format", "requests"]);
const requestKeys = new Set<string>([
  "kind",
  "itemId",
  "itemName",
  "version",
  "operation",
  "reason",
  "id",
  "askedAt",
  "status",
  "answeredAt",
]);
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(value);
  if (keys.length !== expected.size) return false;
  return keys.every((key) => expected.has(key));
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isKind(value: unknown): value is WaitingInput["kind"] {
  return typeof value === "string" && kinds.has(value);
}

function isOperation(value: unknown): value is WaitingInput["operation"] {
  return typeof value === "string" && operations.has(value);
}

function isIsoTimestamp(value: unknown): value is string {
  if (!nonblank(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  return new Date(parsed).toISOString() === value;
}

function readTimestamp(now: () => Date): string {
  const date = now();
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new TypeError("now() must return a valid Date");
  }
  return date.toISOString();
}

function tupleKey(key: RequestKey): string {
  return JSON.stringify([key.kind, key.itemId, key.version, key.operation]);
}

function cloneRequest(request: WaitingRequest): WaitingRequest {
  return Object.freeze({
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    id: request.id,
    askedAt: request.askedAt,
    status: request.status,
    answeredAt: request.answeredAt,
  });
}

function validateInput(input: unknown): WaitingInput {
  if (!isPlainObject(input)) {
    throw new TypeError("Waiting request input must be an object");
  }
  if (!isKind(input.kind)) {
    throw new TypeError("Unknown waiting request kind");
  }
  if (!isOperation(input.operation)) {
    throw new TypeError("Unknown waiting request operation");
  }
  if (!nonblank(input.itemId)) {
    throw new TypeError("itemId must be a non-blank string");
  }
  if (!nonblank(input.itemName)) {
    throw new TypeError("itemName must be a non-blank string");
  }
  if (!nonblank(input.version)) {
    throw new TypeError("version must be a non-blank string");
  }
  if (!nonblank(input.reason)) {
    throw new TypeError("reason must be a non-blank string");
  }
  return {
    kind: input.kind,
    itemId: input.itemId,
    itemName: input.itemName,
    version: input.version,
    operation: input.operation,
    reason: input.reason,
  };
}

function validateSaved(saved: unknown): WaitingRequest[] {
  if (!isPlainObject(saved) || !hasExactKeys(saved, snapshotKeys)) {
    throw new TypeError("Saved waiting requests snapshot is malformed");
  }
  if (saved.format !== 1) {
    throw new TypeError("Saved waiting requests format must be 1");
  }
  if (!Array.isArray(saved.requests)) {
    throw new TypeError("Saved waiting requests must be an array");
  }

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const restored: WaitingRequest[] = [];

  for (const entry of saved.requests) {
    if (!isPlainObject(entry) || !hasExactKeys(entry, requestKeys)) {
      throw new TypeError("Saved waiting request entry is malformed");
    }
    if (!isKind(entry.kind)) {
      throw new TypeError("Saved waiting request has unknown kind");
    }
    if (!isOperation(entry.operation)) {
      throw new TypeError("Saved waiting request has unknown operation");
    }
    if (
      !nonblank(entry.itemId) ||
      !nonblank(entry.itemName) ||
      !nonblank(entry.version) ||
      !nonblank(entry.reason) ||
      !nonblank(entry.id)
    ) {
      throw new TypeError("Saved waiting request has blank field");
    }
    if (!isIsoTimestamp(entry.askedAt)) {
      throw new TypeError("Saved waiting request has invalid askedAt");
    }
    if (entry.status !== "waiting") {
      throw new TypeError("Saved waiting request status must be waiting");
    }
    if (entry.answeredAt !== null) {
      throw new TypeError("Saved waiting request answeredAt must be null");
    }
    if (seenIds.has(entry.id)) {
      throw new TypeError("Saved waiting requests contain a duplicate id");
    }
    const key = tupleKey({
      kind: entry.kind,
      itemId: entry.itemId,
      version: entry.version,
      operation: entry.operation,
    });
    if (seenKeys.has(key)) {
      throw new TypeError("Saved waiting requests contain a duplicate request");
    }
    seenIds.add(entry.id);
    seenKeys.add(key);

    restored.push({
      kind: entry.kind,
      itemId: entry.itemId,
      itemName: entry.itemName,
      version: entry.version,
      operation: entry.operation,
      reason: entry.reason,
      id: entry.id,
      askedAt: entry.askedAt,
      status: "waiting",
      answeredAt: null,
    });
  }

  return restored;
}

/** Create an in-memory store for requests that wait for a person to answer. */
export function createWaitingRequests(o: {
  now: () => Date;
  newId: () => string;
  saved?: unknown;
}): {
  add(input: WaitingInput): WaitingRequest;
  list(): readonly WaitingRequest[];
  answer(
    id: string,
    answer: "yes" | "no",
    by: "person" | "agent",
  ): { status: "answered" | "refused" | "not-found" };
  take(id: string, now: RequestKey): boolean;
  snapshot(): { format: 1; requests: WaitingRequest[] };
} {
  if (!isPlainObject(o)) {
    throw new TypeError("Options must be an object");
  }
  if (typeof o.now !== "function" || typeof o.newId !== "function") {
    throw new TypeError("now and newId must be functions");
  }

  const byId = new Map<string, WaitingRequest>();
  const usedIds = new Set<string>();
  const takenIds = new Set<string>();

  if (o.saved !== undefined) {
    for (const entry of validateSaved(o.saved)) {
      byId.set(entry.id, entry);
      usedIds.add(entry.id);
    }
  }

  return {
    add(input: WaitingInput): WaitingRequest {
      const valid = validateInput(input);
      for (const existing of byId.values()) {
        if (
          existing.status === "waiting" &&
          existing.kind === valid.kind &&
          existing.itemId === valid.itemId &&
          existing.version === valid.version &&
          existing.operation === valid.operation
        ) {
          return cloneRequest(existing);
        }
      }

      const id = o.newId();
      if (!nonblank(id)) {
        throw new TypeError("newId() must return a non-blank string");
      }
      if (usedIds.has(id)) {
        throw new TypeError(`Duplicate waiting request id: ${id}`);
      }

      const request: WaitingRequest = {
        ...valid,
        id,
        askedAt: readTimestamp(o.now),
        status: "waiting",
        answeredAt: null,
      };
      usedIds.add(id);
      byId.set(id, request);
      return cloneRequest(request);
    },

    list(): readonly WaitingRequest[] {
      return Object.freeze(
        Array.from(byId.values(), (request) => cloneRequest(request)),
      );
    },

    answer(
      id: string,
      answer: "yes" | "no",
      by: "person" | "agent",
    ): { status: "answered" | "refused" | "not-found" } {
      const request = byId.get(id);
      if (!request) {
        return Object.freeze({ status: "not-found" as const });
      }
      if (request.status !== "waiting") {
        return Object.freeze({ status: "refused" as const });
      }
      if (by !== "person" || (answer !== "yes" && answer !== "no")) {
        return Object.freeze({ status: "refused" as const });
      }
      request.answeredAt = readTimestamp(o.now);
      request.status = answer === "yes" ? "approved" : "refused";
      return Object.freeze({ status: "answered" as const });
    },

    take(id: string, now: RequestKey): boolean {
      if (!isPlainObject(now)) return false;
      const request = byId.get(id);
      if (!request || request.status !== "approved" || takenIds.has(id)) {
        return false;
      }
      if (
        request.kind !== now.kind ||
        request.itemId !== now.itemId ||
        request.version !== now.version ||
        request.operation !== now.operation
      ) {
        return false;
      }
      takenIds.add(id);
      return true;
    },

    snapshot(): { format: 1; requests: WaitingRequest[] } {
      const waiting: WaitingRequest[] = [];
      for (const request of byId.values()) {
        if (request.status === "waiting") {
          waiting.push(cloneRequest(request));
        }
      }
      return Object.freeze({
        format: 1 as const,
        requests: Object.freeze(waiting) as WaitingRequest[],
      });
    },
  };
}

/** Build a plain-text message telling the agent a request is waiting. */
export function agentWaitingMessage(request: WaitingRequest): string {
  const sanitizedName = request.itemName.replace(unsafeTextPattern, "");
  const name = sanitizedName.length > 0 ? sanitizedName : "This item";
  const sanitizedVersion = request.version.replace(unsafeTextPattern, "");
  const version = sanitizedVersion.length > 0 ? sanitizedVersion : "unknown";
  return `The ${request.operation} request for ${name} (version ${version}) is waiting for the user. It was not loaded. Do not treat it as approved. You can carry on with other work.`;
}
