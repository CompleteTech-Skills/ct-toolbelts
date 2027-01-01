import {
  agentWaitingMessage,
  createWaitingRequests,
  type WaitingInput,
  type WaitingRequest,
} from "./waiting-requests.ts";
import { openSettingsFile, type SettingsFiles } from "./settings-file.ts";

type WaitingSnapshot = {
  format: 1;
  requests: WaitingRequest[];
};

const emptySnapshot: WaitingSnapshot = { format: 1, requests: [] };

function validateSnapshot(value: unknown): WaitingSnapshot {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).length !== 2 ||
    !("format" in value) ||
    value.format !== 1 ||
    !("requests" in value) ||
    !Array.isArray(value.requests)
  ) {
    throw new TypeError("Saved waiting requests snapshot is malformed");
  }
  const waiting: unknown[] = [];
  const refused = new Map<string, WaitingRequest>();
  const ids = new Set<string>();
  for (const request of value.requests) {
    if (
      typeof request !== "object" ||
      request === null ||
      !("status" in request) ||
      !("answeredAt" in request)
    ) {
      waiting.push(request);
      continue;
    }
    if (request.status === "waiting" && request.answeredAt === null) {
      waiting.push(request);
      continue;
    }
    if (
      request.status !== "refused" ||
      typeof request.answeredAt !== "string" ||
      !Number.isFinite(Date.parse(request.answeredAt)) ||
      new Date(Date.parse(request.answeredAt)).toISOString() !==
        request.answeredAt
    ) {
      throw new TypeError("Saved waiting request has an unsupported answer");
    }
    if (typeof request.id !== "string" || ids.has(request.id)) {
      throw new TypeError("Saved waiting requests contain a duplicate id");
    }
    ids.add(request.id);
    const validated = createWaitingRequests({
      now: () => new Date(0),
      newId: () => "validation-only",
      saved: {
        format: 1,
        requests: [{ ...request, status: "waiting", answeredAt: null }],
      },
    }).snapshot().requests[0];
    if (!validated) throw new TypeError("Saved refusal is malformed");
    refused.set(request.id, {
      ...validated,
      status: "refused",
      answeredAt: request.answeredAt,
    });
  }
  const queue = createWaitingRequests({
    now: () => new Date(0),
    newId: () => "validation-only",
    saved: { format: 1, requests: waiting },
  });
  for (const request of queue.snapshot().requests) {
    if (ids.has(request.id)) {
      throw new TypeError("Saved waiting requests contain a duplicate id");
    }
    ids.add(request.id);
  }
  return {
    format: 1,
    requests: [...refused.values(), ...queue.snapshot().requests],
  };
}

type DeclineSelection = {
  itemId: string;
  operation: WaitingInput["operation"];
  version: string;
};

function isPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function waitingOnly(snapshot: WaitingSnapshot): WaitingSnapshot {
  return {
    format: 1,
    requests: snapshot.requests.filter(
      (request) => request.status === "waiting",
    ),
  };
}

function withRefusals(
  queue: ReturnType<typeof createWaitingRequests>,
  current: WaitingSnapshot,
): WaitingSnapshot {
  return {
    format: 1,
    requests: [
      ...current.requests.filter((request) => request.status === "refused"),
      ...queue.snapshot().requests,
    ],
  };
}

/** Reopen the pending request list through a locked settings file. */
export function createWaitingQueueReopen(options: {
  path: string;
  files: SettingsFiles;
  now: () => Date;
  newId: () => string;
}): {
  add(input: WaitingInput): Promise<WaitingRequest>;
  list(): Promise<readonly WaitingRequest[]>;
  agentWaitingMessage(id: string): Promise<string | undefined>;
  decline(
    id: string | undefined,
    selection: DeclineSelection | undefined,
  ): Promise<"declined" | "already-answered" | "not-found" | "stale">;
} {
  if (
    typeof options.now !== "function" ||
    typeof options.newId !== "function"
  ) {
    throw new TypeError("now and newId must be functions");
  }

  const settings = openSettingsFile({
    path: options.path,
    files: options.files,
    check: validateSnapshot,
    empty: emptySnapshot,
  });

  return {
    async add(input) {
      // Copying fields would otherwise turn an invalid form into a plain object.
      if (!isPlainObject(input)) {
        throw new TypeError("Waiting request input must be an object");
      }
      const { kind, itemId, itemName, version, operation, reason } = input;
      let added: WaitingRequest | undefined;
      await settings.update((current) => {
        const queue = createWaitingRequests({
          now: options.now,
          newId: options.newId,
          saved: waitingOnly(current),
        });
        added = queue.add({
          kind,
          itemId,
          itemName,
          version,
          operation,
          reason,
        });
        return withRefusals(queue, current);
      });
      if (added === undefined) {
        throw new Error("Waiting request update completed without a request");
      }
      return added;
    },

    async list() {
      const current = await settings.read();
      const waiting = createWaitingRequests({
        now: options.now,
        newId: options.newId,
        saved: waitingOnly(current),
      }).list();
      return Object.freeze([
        ...current.requests.filter((request) => request.status === "refused"),
        ...waiting,
      ]);
    },

    async agentWaitingMessage(id) {
      const request = (await this.list()).find((entry) => entry.id === id);
      return request?.status === "waiting"
        ? agentWaitingMessage(request)
        : undefined;
    },

    async decline(id, selection) {
      if (typeof id !== "string" || !id || !selection) return "not-found";
      const { itemId, operation, version } = selection;
      let result: "declined" | "already-answered" | "not-found" | "stale" =
        "not-found";
      await settings.update((current) => {
        const existing = current.requests.find((request) => request.id === id);
        if (!existing) {
          result = "not-found";
          return current;
        }
        if (
          existing.itemId !== itemId ||
          existing.operation !== operation ||
          existing.version !== version
        ) {
          result = "stale";
          return current;
        }
        if (existing.status !== "waiting") {
          result = "already-answered";
          return current;
        }

        let answeredAt: Date | undefined;
        const queue = createWaitingRequests({
          now: () => {
            answeredAt = options.now();
            return answeredAt;
          },
          newId: options.newId,
          saved: waitingOnly(current),
        });
        const answer = queue.answer(id, "no", "person");
        if (answer.status !== "answered") {
          result =
            answer.status === "not-found" ? "not-found" : "already-answered";
          return current;
        }
        result = "declined";
        if (!answeredAt || !Number.isFinite(answeredAt.getTime())) {
          throw new TypeError("now() must return a valid Date");
        }
        const refused: WaitingRequest = {
          ...existing,
          status: "refused",
          answeredAt: answeredAt.toISOString(),
        };
        return {
          format: 1,
          requests: [
            ...current.requests.filter(
              (request) => request.status === "refused",
            ),
            refused,
            ...queue.snapshot().requests.filter((request) => request.id !== id),
          ],
        };
      });
      return result;
    },
  };
}
