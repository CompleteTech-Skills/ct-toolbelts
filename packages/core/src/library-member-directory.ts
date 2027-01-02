import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryEntry,
  LibraryReadProblem,
} from "./belt-library.ts";
import { readBelt } from "./belt-reader.ts";
import type { Belt } from "./belt-reader.ts";
import { reconcileLibraryIndividualRead } from "./library-individual-read-reconciliation.ts";

export type LibraryMemberReader = {
  listDetailed(): Promise<DetailedLibraryListing>;
  readOrThrow(id: string): Promise<LibraryEntry | undefined>;
};

export type LibraryMemberParser = (
  text: string,
  origin: BeltOrigin,
) => { ok: true; belt: Belt } | { ok: false; problems: readonly unknown[] };

export type LibraryUnreadableProblem = {
  file: string;
  origin?: BeltOrigin;
};

export type LibraryRejectedProblem = {
  file: string;
  origin: BeltOrigin;
  problems: LibraryReadProblem[];
};

export type LibraryMemberProblemReason = "missing" | "read-failed" | "replaced";

export type LibraryReplacedProblem = {
  id: string;
  file: string;
  origin: BeltOrigin;
  name: string;
  version: string;
  reason: LibraryMemberProblemReason;
};

export type LibraryMemberProblems = {
  unreadable: LibraryUnreadableProblem[];
  rejected: LibraryRejectedProblem[];
  replaced: LibraryReplacedProblem[];
};

export type LibrarySkillOccurrence = {
  id: string;
  origin: BeltOrigin;
  storedAt: string;
  beltName: string;
  beltVersion: string;
  repo: string;
  path: string;
  skillName: string;
  commit: string;
};

export type LibraryToolOccurrence = {
  id: string;
  origin: BeltOrigin;
  storedAt: string;
  beltName: string;
  beltVersion: string;
  server: string;
  toolName: string;
  fingerprint: string;
  package?: string;
  url?: string;
};

export type LibrarySkillCommitGroup = {
  commit: string;
  occurrences: LibrarySkillOccurrence[];
};

export type LibraryToolFingerprintGroup = {
  fingerprint: string;
  occurrences: LibraryToolOccurrence[];
};

export type LibrarySkillDirectoryEntry = {
  repo: string;
  path: string;
  commits: LibrarySkillCommitGroup[];
};

export type LibraryToolDirectoryEntry = {
  server: string;
  toolName: string;
  fingerprints: LibraryToolFingerprintGroup[];
};

export type LibraryMemberLookupStatus = "found" | "absent" | "incomplete";

export type LibrarySkillLookup = {
  repo: string;
  path: string;
  commit?: string;
  occurrences: LibrarySkillOccurrence[];
  byCommit: LibrarySkillCommitGroup[];
  complete: boolean;
  status: LibraryMemberLookupStatus;
  problems: LibraryMemberProblems;
};

export type LibraryToolLookup = {
  server: string;
  toolName: string;
  fingerprint?: string;
  occurrences: LibraryToolOccurrence[];
  byFingerprint: LibraryToolFingerprintGroup[];
  complete: boolean;
  status: LibraryMemberLookupStatus;
  problems: LibraryMemberProblems;
};

export type LibraryMemberDirectory = {
  readonly complete: boolean;
  readonly problems: LibraryMemberProblems;
  readonly skills: LibrarySkillDirectoryEntry[];
  readonly tools: LibraryToolDirectoryEntry[];
  findSkill(repo: string, path: string, commit?: string): LibrarySkillLookup;
  findTool(
    server: string,
    toolName: string,
    fingerprint?: string,
  ): LibraryToolLookup;
};

type ListedEntry = DetailedLibraryListing["entries"][number];

type VerifiedCopy = {
  entry: LibraryEntry;
  belt: Belt;
};

const defaultParser: LibraryMemberParser = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneReadProblem(problem: LibraryReadProblem): LibraryReadProblem {
  return {
    ...(problem.field !== undefined ? { field: problem.field } : {}),
    ...(problem.line !== undefined ? { line: problem.line } : {}),
    ...(problem.message !== undefined ? { message: problem.message } : {}),
    ...(problem.fix !== undefined ? { fix: problem.fix } : {}),
  };
}

function normalizeReadProblems(
  problems: readonly unknown[],
): LibraryReadProblem[] {
  return problems.map((problem): LibraryReadProblem => {
    if (!problem || typeof problem !== "object") return {};
    const value = problem as Record<string, unknown>;
    return {
      ...(typeof value.field === "string" ? { field: value.field } : {}),
      ...(typeof value.line === "number" && Number.isFinite(value.line)
        ? { line: value.line }
        : {}),
      ...(typeof value.message === "string" ? { message: value.message } : {}),
      ...(typeof value.fix === "string" ? { fix: value.fix } : {}),
    };
  });
}

function cloneProblems(problems: LibraryMemberProblems): LibraryMemberProblems {
  return {
    unreadable: problems.unreadable.map((item) => ({
      file: item.file,
      ...(item.origin !== undefined ? { origin: item.origin } : {}),
    })),
    rejected: problems.rejected.map((item) => ({
      file: item.file,
      origin: item.origin,
      problems: item.problems.map(cloneReadProblem),
    })),
    replaced: problems.replaced.map((item) => ({
      id: item.id,
      file: item.file,
      origin: item.origin,
      name: item.name,
      version: item.version,
      reason: item.reason,
    })),
  };
}

function cloneSkillOccurrence(
  item: LibrarySkillOccurrence,
): LibrarySkillOccurrence {
  return {
    id: item.id,
    origin: item.origin,
    storedAt: item.storedAt,
    beltName: item.beltName,
    beltVersion: item.beltVersion,
    repo: item.repo,
    path: item.path,
    skillName: item.skillName,
    commit: item.commit,
  };
}

function cloneToolOccurrence(
  item: LibraryToolOccurrence,
): LibraryToolOccurrence {
  return {
    id: item.id,
    origin: item.origin,
    storedAt: item.storedAt,
    beltName: item.beltName,
    beltVersion: item.beltVersion,
    server: item.server,
    toolName: item.toolName,
    fingerprint: item.fingerprint,
    ...(item.package !== undefined ? { package: item.package } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
  };
}

function compareSkillOccurrences(
  a: LibrarySkillOccurrence,
  b: LibrarySkillOccurrence,
): number {
  return (
    compareText(a.commit, b.commit) ||
    compareText(a.origin, b.origin) ||
    compareText(a.id, b.id) ||
    compareText(a.storedAt, b.storedAt) ||
    compareText(a.skillName, b.skillName)
  );
}

function compareToolOccurrences(
  a: LibraryToolOccurrence,
  b: LibraryToolOccurrence,
): number {
  return (
    compareText(a.fingerprint, b.fingerprint) ||
    compareText(a.origin, b.origin) ||
    compareText(a.id, b.id) ||
    compareText(a.storedAt, b.storedAt) ||
    compareText(a.toolName, b.toolName)
  );
}

function matchesListedEntry(listed: ListedEntry, entry: LibraryEntry): boolean {
  return (
    entry.id === listed.id &&
    entry.origin === listed.origin &&
    entry.name === listed.name &&
    entry.version === listed.version &&
    entry.storedAt === listed.storedAt
  );
}

function buildDirectory(
  verifiedCopies: readonly VerifiedCopy[],
  rawProblems: LibraryMemberProblems,
): LibraryMemberDirectory {
  const skillsByRepo = new Map<
    string,
    Map<string, Map<string, LibrarySkillOccurrence[]>>
  >();
  const toolsByServer = new Map<
    string,
    Map<string, Map<string, LibraryToolOccurrence[]>>
  >();

  for (const { entry, belt } of verifiedCopies) {
    for (const item of belt.items) {
      if (item.kind === "skill") {
        let byPath = skillsByRepo.get(item.repo);
        if (!byPath) {
          byPath = new Map();
          skillsByRepo.set(item.repo, byPath);
        }
        let byCommit = byPath.get(item.path);
        if (!byCommit) {
          byCommit = new Map();
          byPath.set(item.path, byCommit);
        }
        let list = byCommit.get(item.commit);
        if (!list) {
          list = [];
          byCommit.set(item.commit, list);
        }
        list.push({
          id: entry.id,
          origin: entry.origin,
          storedAt: entry.storedAt,
          beltName: entry.name,
          beltVersion: entry.version,
          repo: item.repo,
          path: item.path,
          skillName: item.name,
          commit: item.commit,
        });
      } else if (item.kind === "tool") {
        let byTool = toolsByServer.get(item.server);
        if (!byTool) {
          byTool = new Map();
          toolsByServer.set(item.server, byTool);
        }
        for (const tool of item.tools) {
          let byFingerprint = byTool.get(tool.name);
          if (!byFingerprint) {
            byFingerprint = new Map();
            byTool.set(tool.name, byFingerprint);
          }
          let list = byFingerprint.get(tool.fingerprint);
          if (!list) {
            list = [];
            byFingerprint.set(tool.fingerprint, list);
          }
          list.push({
            id: entry.id,
            origin: entry.origin,
            storedAt: entry.storedAt,
            beltName: entry.name,
            beltVersion: entry.version,
            server: item.server,
            toolName: tool.name,
            fingerprint: tool.fingerprint,
            ...(item.package !== undefined ? { package: item.package } : {}),
            ...(item.url !== undefined ? { url: item.url } : {}),
          });
        }
      }
    }
  }

  for (const byPath of skillsByRepo.values()) {
    for (const byCommit of byPath.values()) {
      for (const list of byCommit.values()) {
        list.sort(compareSkillOccurrences);
      }
    }
  }

  for (const byTool of toolsByServer.values()) {
    for (const byFingerprint of byTool.values()) {
      for (const list of byFingerprint.values()) {
        list.sort(compareToolOccurrences);
      }
    }
  }

  const storedProblems: LibraryMemberProblems = {
    unreadable: rawProblems.unreadable
      .map((item) => ({
        file: item.file,
        ...(item.origin !== undefined ? { origin: item.origin } : {}),
      }))
      .sort((a, b) => compareText(a.file, b.file)),
    rejected: rawProblems.rejected
      .map((item) => ({
        file: item.file,
        origin: item.origin,
        problems: item.problems.map(cloneReadProblem),
      }))
      .sort((a, b) => compareText(a.file, b.file)),
    replaced: rawProblems.replaced
      .map((item) => ({
        id: item.id,
        file: item.file,
        origin: item.origin,
        name: item.name,
        version: item.version,
        reason: item.reason,
      }))
      .sort(
        (a, b) =>
          compareText(a.file, b.file) ||
          compareText(a.reason, b.reason) ||
          compareText(a.id, b.id),
      ),
  };

  const complete =
    storedProblems.unreadable.length === 0 &&
    storedProblems.rejected.length === 0 &&
    storedProblems.replaced.length === 0;

  function snapshotSkills(): LibrarySkillDirectoryEntry[] {
    const out: LibrarySkillDirectoryEntry[] = [];
    for (const repo of [...skillsByRepo.keys()].sort(compareText)) {
      const byPath = skillsByRepo.get(repo)!;
      for (const path of [...byPath.keys()].sort(compareText)) {
        const byCommit = byPath.get(path)!;
        const commits = [...byCommit.keys()]
          .sort(compareText)
          .map((commit) => ({
            commit,
            occurrences: byCommit.get(commit)!.map(cloneSkillOccurrence),
          }));
        out.push({ repo, path, commits });
      }
    }
    return out;
  }

  function snapshotTools(): LibraryToolDirectoryEntry[] {
    const out: LibraryToolDirectoryEntry[] = [];
    for (const server of [...toolsByServer.keys()].sort(compareText)) {
      const byTool = toolsByServer.get(server)!;
      for (const toolName of [...byTool.keys()].sort(compareText)) {
        const byFingerprint = byTool.get(toolName)!;
        const fingerprints = [...byFingerprint.keys()]
          .sort(compareText)
          .map((fingerprint) => ({
            fingerprint,
            occurrences: byFingerprint
              .get(fingerprint)!
              .map(cloneToolOccurrence),
          }));
        out.push({ server, toolName, fingerprints });
      }
    }
    return out;
  }

  function findSkill(
    repo: string,
    path: string,
    commit?: string,
  ): LibrarySkillLookup {
    const byCommitMap = skillsByRepo.get(repo)?.get(path);
    const byCommit: LibrarySkillCommitGroup[] = [];
    const occurrences: LibrarySkillOccurrence[] = [];

    if (byCommitMap) {
      const keys =
        commit !== undefined
          ? byCommitMap.has(commit)
            ? [commit]
            : []
          : [...byCommitMap.keys()].sort(compareText);
      for (const pin of keys) {
        const cloned = byCommitMap.get(pin)!.map(cloneSkillOccurrence);
        byCommit.push({ commit: pin, occurrences: cloned });
        occurrences.push(...cloned.map(cloneSkillOccurrence));
      }
    }

    const status: LibraryMemberLookupStatus =
      occurrences.length > 0 ? "found" : complete ? "absent" : "incomplete";
    return {
      repo,
      path,
      ...(commit !== undefined ? { commit } : {}),
      occurrences,
      byCommit,
      complete,
      status,
      problems: cloneProblems(storedProblems),
    };
  }

  function findTool(
    server: string,
    toolName: string,
    fingerprint?: string,
  ): LibraryToolLookup {
    const byFingerprintMap = toolsByServer.get(server)?.get(toolName);
    const byFingerprint: LibraryToolFingerprintGroup[] = [];
    const occurrences: LibraryToolOccurrence[] = [];

    if (byFingerprintMap) {
      const keys =
        fingerprint !== undefined
          ? byFingerprintMap.has(fingerprint)
            ? [fingerprint]
            : []
          : [...byFingerprintMap.keys()].sort(compareText);
      for (const pin of keys) {
        const cloned = byFingerprintMap.get(pin)!.map(cloneToolOccurrence);
        byFingerprint.push({ fingerprint: pin, occurrences: cloned });
        occurrences.push(...cloned.map(cloneToolOccurrence));
      }
    }

    const status: LibraryMemberLookupStatus =
      occurrences.length > 0 ? "found" : complete ? "absent" : "incomplete";
    return {
      server,
      toolName,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      occurrences,
      byFingerprint,
      complete,
      status,
      problems: cloneProblems(storedProblems),
    };
  }

  return {
    get complete(): boolean {
      return complete;
    },
    get problems(): LibraryMemberProblems {
      return cloneProblems(storedProblems);
    },
    get skills(): LibrarySkillDirectoryEntry[] {
      return snapshotSkills();
    },
    get tools(): LibraryToolDirectoryEntry[] {
      return snapshotTools();
    },
    findSkill,
    findTool,
  };
}

/**
 * Read a detailed library listing, read each copy individually, verify each
 * copy with the existing revision check, and return a read-only reverse
 * directory of skill folders and named server tools.
 */
export async function readLibraryMemberDirectory(
  library: LibraryMemberReader,
  options?: { parse?: LibraryMemberParser },
): Promise<LibraryMemberDirectory> {
  const parse = options?.parse ?? defaultParser;
  const listing = await library.listDetailed();

  const unreadable: LibraryUnreadableProblem[] = listing.unreadable.map(
    (item) => ({
      file: item.file,
      ...(item.origin !== undefined ? { origin: item.origin } : {}),
    }),
  );
  const rejected: LibraryRejectedProblem[] = listing.rejected.map((item) => ({
    file: item.file,
    origin: item.origin,
    problems: item.problems.map(cloneReadProblem),
  }));
  const replaced: LibraryReplacedProblem[] = [];

  const candidates: { entry: LibraryEntry; belt: Belt }[] = [];

  for (const listed of listing.entries) {
    let current: LibraryEntry | undefined;
    try {
      current = await library.readOrThrow(listed.id);
    } catch {
      replaced.push({
        id: listed.id,
        file: `${listed.id}.json`,
        origin: listed.origin,
        name: listed.name,
        version: listed.version,
        reason: "read-failed",
      });
      continue;
    }

    if (!current) {
      replaced.push({
        id: listed.id,
        file: `${listed.id}.json`,
        origin: listed.origin,
        name: listed.name,
        version: listed.version,
        reason: "missing",
      });
      continue;
    }

    if (!matchesListedEntry(listed, current)) {
      replaced.push({
        id: listed.id,
        file: `${listed.id}.json`,
        origin: listed.origin,
        name: listed.name,
        version: listed.version,
        reason: "replaced",
      });
      continue;
    }

    let parsed: ReturnType<LibraryMemberParser>;
    try {
      parsed = parse(current.text, current.origin);
    } catch {
      unreadable.push({
        file: `${current.id}.json`,
        origin: current.origin,
      });
      continue;
    }

    if (!parsed.ok) {
      rejected.push({
        file: `${current.id}.json`,
        origin: current.origin,
        problems: normalizeReadProblems(parsed.problems),
      });
      continue;
    }

    if (
      parsed.belt.name !== current.name ||
      parsed.belt.version !== current.version
    ) {
      replaced.push({
        id: current.id,
        file: `${current.id}.json`,
        origin: current.origin,
        name: current.name,
        version: current.version,
        reason: "replaced",
      });
      continue;
    }

    candidates.push({ entry: current, belt: parsed.belt });
  }

  const verified: VerifiedCopy[] = [];
  for (const candidate of candidates) {
    const check = await reconcileLibraryIndividualRead(
      candidate.entry,
      library,
    );
    if (check.status === "missing") {
      replaced.push({
        id: candidate.entry.id,
        file: `${candidate.entry.id}.json`,
        origin: candidate.entry.origin,
        name: candidate.entry.name,
        version: candidate.entry.version,
        reason: "missing",
      });
      continue;
    }
    if (check.status === "read-failed") {
      replaced.push({
        id: candidate.entry.id,
        file: `${candidate.entry.id}.json`,
        origin: candidate.entry.origin,
        name: candidate.entry.name,
        version: candidate.entry.version,
        reason: "read-failed",
      });
      continue;
    }
    if (
      check.status !== "unchanged" ||
      check.entry.storedAt !== candidate.entry.storedAt ||
      check.entry.origin !== candidate.entry.origin ||
      check.entry.name !== candidate.entry.name
    ) {
      replaced.push({
        id: candidate.entry.id,
        file: `${candidate.entry.id}.json`,
        origin: candidate.entry.origin,
        name: candidate.entry.name,
        version: candidate.entry.version,
        reason: "replaced",
      });
      continue;
    }
    verified.push(candidate);
  }

  return buildDirectory(verified, { unreadable, rejected, replaced });
}
