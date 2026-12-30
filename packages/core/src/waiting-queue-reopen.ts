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
  const queue = createWaitingRequests({
    now: () => new Date(0),
    newId: () => "validation-only",
    saved: value,
  });
  return queue.snapshot();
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
      let added: WaitingRequest | undefined;
      await settings.update((current) => {
        const queue = createWaitingRequests({
          now: options.now,
          newId: options.newId,
          saved: current,
        });
        added = queue.add(input);
        return queue.snapshot();
      });
      if (added === undefined) {
        throw new Error("Waiting request update completed without a request");
      }
      return added;
    },

    async list() {
      return createWaitingRequests({
        now: options.now,
        newId: options.newId,
        saved: await settings.read(),
      }).list();
    },

    async agentWaitingMessage(id) {
      const request = (await this.list()).find((entry) => entry.id === id);
      return request ? agentWaitingMessage(request) : undefined;
    },
  };
}
