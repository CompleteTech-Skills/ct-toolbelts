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

type Waiter = {
  resolve: (snapshot: SkillFolderSnapshot) => void;
  reject: (error: unknown) => void;
};

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ?? new DOMException("The operation was aborted", "AbortError")
  );
}

/**
 * Wrap a snapshot reader so simultaneous uncached reads for the same
 * repository, exact folder, and full commit share a single pending read.
 *
 * Each caller receives an independent clone of snapshot bytes and metadata.
 * Retire the read when it settles or its last waiter cancels. The durable
 * disk cache remains responsible for reuse.
 */
export function createCoalescedSnapshotReader(
  readSnapshot: SnapshotReader,
): CoalescedSnapshotReader {
  if (typeof readSnapshot !== "function") {
    throw new TypeError("readSnapshot must be a function");
  }

  const inFlight = new Map<string, Set<Waiter>>();

  function retire(key: string, waiters: Set<Waiter>): void {
    // An abandoned source may settle after a retry has taken its place.
    if (inFlight.get(key) === waiters) inFlight.delete(key);
  }

  async function startRead(
    key: string,
    request: SkillFolderIdentity,
    waiters: Set<Waiter>,
  ): Promise<void> {
    try {
      const snapshot = await readSnapshot(request);
      if (!waiters.size) return;
      const copy = cloneSnapshot(snapshot);
      for (const waiter of waiters) waiter.resolve(copy);
    } catch (error) {
      for (const waiter of waiters) waiter.reject(error);
    } finally {
      retire(key, waiters);
    }
  }

  return async (
    identity: SkillFolderIdentity,
    options?: SnapshotReadOptions,
  ): Promise<SkillFolderSnapshot> => {
    const signal = options?.signal;
    if (signal?.aborted) throw abortReason(signal);

    const key = snapshotKey(identity);
    const existing = inFlight.get(key);
    const waiters = existing ?? new Set<Waiter>();
    if (!existing) inFlight.set(key, waiters);

    // Register even the first waiter before the reader can reenter or abort.
    let onAbort: (() => void) | undefined;
    const pending = new Promise<SkillFolderSnapshot>((resolve, reject) => {
      const waiter = { resolve, reject };
      waiters.add(waiter);
      if (!signal) return;
      onAbort = () => {
        if (!waiters.delete(waiter)) return;
        if (!waiters.size) retire(key, waiters);
        reject(abortReason(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });

    if (!existing && waiters.size) {
      const request = {
        repository: identity.repository,
        folder: identity.folder,
        commit: identity.commit,
      };
      void startRead(key, request, waiters);
    }

    try {
      return cloneSnapshot(await pending);
    } finally {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  };
}
