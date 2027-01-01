import { DEFAULT_OFFLINE_PIN_READ_CONCURRENCY } from "./folder-pin-offline-inventory.ts";
import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
  type SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

export type FolderBatchRequest = SkillFolderIdentity;

export type FolderBatchOutcome =
  | {
      status: "cached";
      identity: SkillFolderIdentity;
      value: CachedSkillFolder;
    }
  | { status: "failed"; identity: SkillFolderIdentity; error: unknown };

export type FolderBatchOptions = {
  cacheRoot: string;
  readSnapshot: (identity: SkillFolderIdentity) => Promise<SkillFolderSnapshot>;
  /** Maximum folder cache attempts in flight at once. Defaults to 4. */
  maxConcurrency?: number;
};

export type FolderBatch = {
  readonly outcomes: readonly FolderBatchOutcome[];
  retry(positions: readonly number[]): Promise<readonly FolderBatchOutcome[]>;
};

/** Cache a batch while retaining positional outcomes and pinned retry identities. */
export async function cacheSkillFolderBatch(
  requests: readonly FolderBatchRequest[],
  options: FolderBatchOptions,
): Promise<FolderBatch> {
  const {
    cacheRoot,
    readSnapshot,
    maxConcurrency = DEFAULT_OFFLINE_PIN_READ_CONCURRENCY,
  } = options;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError("maxConcurrency must be a positive integer");
  }
  const identities = requests.map((request) => ({
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
  }));
  const outcomes: FolderBatchOutcome[] = identities.map((identity) => ({
    status: "failed",
    identity: { ...identity },
    error: new Error("Folder has not been cached yet"),
  }));
  const pending = new Map<number, Promise<void>>();
  const queue: Array<() => void> = [];
  let active = 0;

  function drain(): void {
    while (active < maxConcurrency && queue.length > 0) {
      const start = queue.shift()!;
      active += 1;
      start();
    }
  }

  function load(position: number): Promise<void> {
    const existing = pending.get(position);
    if (existing) return existing;
    const identity = identities[position]!;
    let resolveAttempt!: () => void;
    const attempt = new Promise<void>((resolve) => {
      resolveAttempt = resolve;
    });
    pending.set(position, attempt);
    queue.push(() => {
      void (async () => {
        try {
          const value = await cacheSkillFolder({
            repository: identity.repository,
            folder: identity.folder,
            commit: identity.commit,
            cacheRoot,
            readSnapshot,
          });
          outcomes[position] = {
            status: "cached",
            identity: { ...identity },
            value,
          };
        } catch (error) {
          outcomes[position] = {
            status: "failed",
            identity: { ...identity },
            error,
          };
        } finally {
          pending.delete(position);
          active -= 1;
          drain();
          resolveAttempt();
        }
      })();
    });
    drain();
    return attempt;
  }

  await Promise.all(identities.map((_, position) => load(position)));

  return {
    outcomes,
    async retry(positions) {
      const selected = new Set<number>();
      for (const position of positions) {
        if (
          !Number.isInteger(position) ||
          position < 0 ||
          position >= identities.length
        )
          throw new RangeError(`Invalid folder batch position: ${position}`);
        selected.add(position);
      }
      await Promise.all(
        [...selected]
          .filter(
            (position) =>
              pending.has(position) || outcomes[position]!.status === "failed",
          )
          .map(load),
      );
      return outcomes;
    },
  };
}
