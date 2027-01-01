import { resolve } from "node:path";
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
  const cacheRoot = resolve(options.cacheRoot);
  const { readSnapshot } = options;
  const identities = requests.map((request) => ({
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
  }));
  const completed = new Array<boolean>(identities.length).fill(false);
  const outcomes: FolderBatchOutcome[] = identities.map((identity) => ({
    status: "failed",
    identity: { ...identity },
    error: new Error("Folder has not been cached yet"),
  }));
  const pending = new Map<number, Promise<void>>();

  function load(position: number): Promise<void> {
    const existing = pending.get(position);
    if (existing) return existing;
    const identity = identities[position]!;
    const attempt = (async () => {
      try {
        const value = await cacheSkillFolder({
          repository: identity.repository,
          folder: identity.folder,
          commit: identity.commit,
          cacheRoot,
          readSnapshot,
        });
        completed[position] = true;
        outcomes[position] = {
          status: "cached",
          identity: { ...identity },
          value: {
            path: value.path,
            files: [...value.files],
            identity: { ...value.identity },
          },
        };
      } catch (error) {
        completed[position] = false;
        outcomes[position] = {
          status: "failed",
          identity: { ...identity },
          error,
        };
      } finally {
        pending.delete(position);
      }
    })();
    pending.set(position, attempt);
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
          .filter((position) => pending.has(position) || !completed[position])
          .map(load),
      );
      return outcomes;
    },
  };
}
