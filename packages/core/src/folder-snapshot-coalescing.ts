import type {
  SkillFolderEntry,
  SkillFolderIdentity,
  SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

export type SnapshotReader = (
  identity: SkillFolderIdentity,
) => Promise<SkillFolderSnapshot>;

export type SnapshotReadOptions = {
  signal?: AbortSignal;
};

export type CoalescedSnapshotReader = (
  identity: SkillFolderIdentity,
  options?: SnapshotReadOptions,
) => Promise<SkillFolderSnapshot>;

function canonicalRepository(repository: string): string {
  // Match skill-folder-cache.ts: fold GitHub's two supported spellings and
  // lowercase owner/repo, without folding any folder path case.
  const match =
    typeof repository === "string" &&
    /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i.exec(repository);
  if (!match || /\/\.{1,2}$/.test(repository)) {
    throw new Error("Invalid repository identity");
  }
  return match[1]!.toLowerCase();
}

function validIdentity(identity: SkillFolderIdentity): void {
  if (
    !identity ||
    typeof identity !== "object" ||
    !identity.folder ||
    (identity.folder !== "." && identity.folder.startsWith("/")) ||
    identity.folder.includes("\\") ||
    identity.folder.includes("\0")
  ) {
    throw new Error("Invalid folder identity");
  }
  const segments = identity.folder === "." ? [] : identity.folder.split("/");
  if (
    identity.folder !== "." &&
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid folder identity");
  }
  if (
    typeof identity.commit !== "string" ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(identity.commit)
  ) {
    throw new Error("Commit must be an exact full hexadecimal object id");
  }
}

function snapshotKey(identity: SkillFolderIdentity): string {
  validIdentity(identity);
  const repository = canonicalRepository(identity.repository);
  return JSON.stringify([
    repository,
    identity.folder,
    identity.commit.toLowerCase(),
  ]);
}

function cloneEntry(entry: SkillFolderEntry): SkillFolderEntry {
  const copy: SkillFolderEntry = {
    path: entry.path,
    kind: entry.kind,
    executable: entry.executable,
  };
  if (entry.bytes instanceof Uint8Array) {
    // Allocate a fresh standalone Uint8Array even when given a Node.js Buffer.
    copy.bytes = new Uint8Array(entry.bytes);
  }
  if (entry.target !== undefined) {
    copy.target = entry.target;
  }
  return copy;
}

function cloneSnapshot(snapshot: SkillFolderSnapshot): SkillFolderSnapshot {
  const trees: Record<string, string> = {};
  if (
    snapshot.git &&
    snapshot.git.trees &&
    typeof snapshot.git.trees === "object"
  ) {
    for (const [id, data] of Object.entries(snapshot.git.trees)) {
      trees[id] = data;
    }
  }
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    complete: snapshot.complete,
    git: {
      commit: snapshot.git?.commit ?? "",
      trees,
    },
    entries: Array.isArray(snapshot.entries)
      ? snapshot.entries.map(cloneEntry)
      : [],
  };
}

/**
 * Wrap a snapshot reader so simultaneous uncached reads for the same
 * repository, exact folder, and full commit share a single pending read.
 *
 * Each caller receives an independent clone of snapshot bytes and metadata.
 * The pending entry is removed as soon as the read settles (success or
 * failure) so the durable disk cache remains responsible for reuse.
 */
export function createCoalescedSnapshotReader(
  readSnapshot: SnapshotReader,
): CoalescedSnapshotReader {
  if (typeof readSnapshot !== "function") {
    throw new TypeError("readSnapshot must be a function");
  }

  const inFlight = new Map<string, Promise<SkillFolderSnapshot>>();

  return async (
    identity: SkillFolderIdentity,
    options?: SnapshotReadOptions,
  ): Promise<SkillFolderSnapshot> => {
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason ??
          new DOMException("The operation was aborted", "AbortError"),
      );
    }
    const key = snapshotKey(identity);
    let pending = inFlight.get(key);
    if (!pending) {
      const request: SkillFolderIdentity = {
        repository: identity.repository,
        folder: identity.folder,
        commit: identity.commit,
      };
      let resolveRead!: (snapshot: SkillFolderSnapshot) => void;
      let rejectRead!: (error: unknown) => void;
      const read = new Promise<SkillFolderSnapshot>((resolve, reject) => {
        resolveRead = resolve;
        rejectRead = reject;
      });
      pending = read.finally(() => {
        if (inFlight.get(key) === pending) {
          inFlight.delete(key);
        }
      });
      inFlight.set(key, pending);

      // Publish the pending promise before entering injected code. A reader
      // may synchronously request this same pin while it starts the read.
      let result: Promise<SkillFolderSnapshot>;
      try {
        result = Promise.resolve(readSnapshot(request));
      } catch (error) {
        rejectRead(error);
        result = Promise.reject(error);
      }
      void result.then(cloneSnapshot).then(resolveRead, rejectRead);
    }
    if (!signal) return pending.then(cloneSnapshot);

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          signal.reason ??
            new DOMException("The operation was aborted", "AbortError"),
        );
      };
      signal.addEventListener("abort", onAbort, { once: true });
      pending.then(
        (snapshot) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(cloneSnapshot(snapshot));
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      );
      // Cover a signal that became aborted while the listener was registered.
      if (signal.aborted) onAbort();
    });
  };
}
