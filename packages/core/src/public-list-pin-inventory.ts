// Explains exact pin changes (skill commits, tool fingerprints, and tool
// origins) between a committed public belt list and a fresh build.
// Read-only reviewer helper: never writes lists or fetches referenced items.
// Leaves `isListCurrent` authoritative and validates both inputs with
// `parsePublicBeltList`.

import {
  isListCurrent,
  type BeltList,
  type BeltListEntry,
  type BeltListResult,
} from "./belt-list.ts";
import type { Belt, SkillItem, ToolServerItem } from "./belt-reader.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type FileChangeStatus = "added" | "removed" | "modified";

export type SkillPinEntry = {
  repo: string;
  path: string;
  commit: string;
  name: string;
};

export type SkillCommitChange = {
  repo: string;
  path: string;
  previousCommit: string;
  currentCommit: string;
  previousName: string;
  currentName: string;
};

export type ToolOrigin = {
  package?: string;
  url?: string;
};

export type ToolPinEntry = {
  server: string;
  name: string;
  fingerprint: string;
  origin: ToolOrigin;
};

export type ToolFingerprintChange = {
  server: string;
  name: string;
  previousFingerprint: string;
  currentFingerprint: string;
};

export type ToolOriginChange = {
  server: string;
  name: string;
  previousOrigin: ToolOrigin;
  currentOrigin: ToolOrigin;
};

export type FilePinChanges = {
  file: string;
  fileStatus: FileChangeStatus;
  skills: {
    added: SkillPinEntry[];
    removed: SkillPinEntry[];
    commitChanged: SkillCommitChange[];
  };
  tools: {
    added: ToolPinEntry[];
    removed: ToolPinEntry[];
    fingerprintChanged: ToolFingerprintChange[];
    originChanged: ToolOriginChange[];
  };
};

export type FileOnlyDriftReason =
  "sha256" | "metadata" | "order" | "added-empty" | "removed-empty";

export type FileOnlyDrift = {
  file: string;
  reasons: FileOnlyDriftReason[];
};

export type PublicListPinInventory =
  | {
      status: "current";
      isCurrent: true;
      files: [];
      fileOnlyDrift: [];
      formattingDrift: false;
    }
  | {
      status: "changed";
      isCurrent: false;
      files: FilePinChanges[];
      fileOnlyDrift: FileOnlyDrift[];
      formattingDrift: boolean;
    }
  | {
      status: "invalid";
      source: "committed" | "built";
      message: string;
    };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareCodeUnits);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function validateList(
  text: unknown,
): { ok: true; list: BeltList } | { ok: false; message: string } {
  if (typeof text !== "string") {
    return { ok: false, message: "Public belt list input must be a string." };
  }
  try {
    // Use existing full validation before parsing the raw records.
    parsePublicBeltList(text);
    const list = JSON.parse(text) as BeltList;
    return { ok: true, list };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function skillKey(item: SkillItem): string {
  return JSON.stringify([item.repo, item.path]);
}

function toolKey(server: string, name: string): string {
  return JSON.stringify([server, name]);
}

function toolOrigin(item: ToolServerItem): ToolOrigin {
  const out: ToolOrigin = {};
  if (item.package !== undefined) out.package = item.package;
  if (item.url !== undefined) out.url = item.url;
  return out;
}

function originsEqual(a: ToolOrigin, b: ToolOrigin): boolean {
  return a.package === b.package && a.url === b.url;
}

function compareSkillPin(a: SkillPinEntry, b: SkillPinEntry): number {
  return (
    compareCodeUnits(a.repo, b.repo) ||
    compareCodeUnits(a.path, b.path) ||
    compareCodeUnits(a.commit, b.commit) ||
    compareCodeUnits(a.name, b.name)
  );
}

function compareSkillCommitChange(
  a: SkillCommitChange,
  b: SkillCommitChange,
): number {
  return (
    compareCodeUnits(a.repo, b.repo) ||
    compareCodeUnits(a.path, b.path) ||
    compareCodeUnits(a.previousCommit, b.previousCommit) ||
    compareCodeUnits(a.currentCommit, b.currentCommit) ||
    compareCodeUnits(a.previousName, b.previousName) ||
    compareCodeUnits(a.currentName, b.currentName)
  );
}

function compareOrigin(a: ToolOrigin, b: ToolOrigin): number {
  return (
    compareCodeUnits(a.package ?? "", b.package ?? "") ||
    compareCodeUnits(a.url ?? "", b.url ?? "")
  );
}

function compareToolPin(a: ToolPinEntry, b: ToolPinEntry): number {
  return (
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.fingerprint, b.fingerprint) ||
    compareOrigin(a.origin, b.origin)
  );
}

function compareToolFingerprintChange(
  a: ToolFingerprintChange,
  b: ToolFingerprintChange,
): number {
  return (
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.previousFingerprint, b.previousFingerprint) ||
    compareCodeUnits(a.currentFingerprint, b.currentFingerprint)
  );
}

function compareToolOriginChange(
  a: ToolOriginChange,
  b: ToolOriginChange,
): number {
  return (
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.name, b.name) ||
    compareOrigin(a.previousOrigin, b.previousOrigin) ||
    compareOrigin(a.currentOrigin, b.currentOrigin)
  );
}

function groupSkills(belt: Belt | undefined): Map<string, SkillPinEntry[]> {
  const map = new Map<string, SkillPinEntry[]>();
  if (belt === undefined) return map;
  for (const item of belt.items) {
    if (item.kind !== "skill") continue;
    const key = skillKey(item);
    const list = map.get(key) ?? [];
    list.push({
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      name: item.name,
    });
    map.set(key, list);
  }
  return map;
}

function groupTools(belt: Belt | undefined): Map<string, ToolPinEntry[]> {
  const map = new Map<string, ToolPinEntry[]>();
  if (belt === undefined) return map;
  for (const item of belt.items) {
    if (item.kind !== "tool") continue;
    const origin = toolOrigin(item);
    for (const tool of item.tools) {
      const key = toolKey(item.server, tool.name);
      const list = map.get(key) ?? [];
      list.push({
        server: item.server,
        name: tool.name,
        fingerprint: tool.fingerprint,
        origin: { ...origin },
      });
      map.set(key, list);
    }
  }
  return map;
}

type ExactMatchQueue = { indices: number[]; next: number };

function exactMatchQueues<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
): Map<string, ExactMatchQueue> {
  const queues = new Map<string, ExactMatchQueue>();
  for (let index = 0; index < entries.length; index++) {
    const key = keyOf(entries[index]!);
    const queue = queues.get(key);
    if (queue === undefined) queues.set(key, { indices: [index], next: 0 });
    else queue.indices.push(index);
  }
  return queues;
}

function takeExactMatch(
  queues: Map<string, ExactMatchQueue>,
  key: string,
): number | undefined {
  const queue = queues.get(key);
  if (queue === undefined || queue.next >= queue.indices.length)
    return undefined;
  const index = queue.indices[queue.next]!;
  queue.next++;
  return index;
}

function diffSkills(
  previousBelt: Belt | undefined,
  currentBelt: Belt | undefined,
): FilePinChanges["skills"] {
  const prevMap = groupSkills(previousBelt);
  const currMap = groupSkills(currentBelt);
  const keys = new Set([...prevMap.keys(), ...currMap.keys()]);

  const added: SkillPinEntry[] = [];
  const removed: SkillPinEntry[] = [];
  const commitChanged: SkillCommitChange[] = [];

  for (const key of [...keys].sort(compareCodeUnits)) {
    const prevList = [...(prevMap.get(key) ?? [])].sort(compareSkillPin);
    const currList = [...(currMap.get(key) ?? [])].sort(compareSkillPin);

    // Pair exact (repo, path, commit) matches first so reordering never reports drift.
    const unmatchedPrev: SkillPinEntry[] = [];
    const usedCurr = new Set<number>();
    const exactQueues = exactMatchQueues(currList, (curr) => curr.commit);
    for (const prev of prevList) {
      const matchIndex = takeExactMatch(exactQueues, prev.commit);
      if (matchIndex !== undefined) {
        usedCurr.add(matchIndex);
      } else {
        unmatchedPrev.push(prev);
      }
    }
    const unmatchedCurr = currList.filter((_, index) => !usedCurr.has(index));

    const pairedCount = Math.min(unmatchedPrev.length, unmatchedCurr.length);
    for (let i = 0; i < pairedCount; i++) {
      const prev = unmatchedPrev[i]!;
      const curr = unmatchedCurr[i]!;
      commitChanged.push({
        repo: prev.repo,
        path: prev.path,
        previousCommit: prev.commit,
        currentCommit: curr.commit,
        previousName: prev.name,
        currentName: curr.name,
      });
    }
    for (let i = pairedCount; i < unmatchedPrev.length; i++) {
      removed.push(unmatchedPrev[i]!);
    }
    for (let i = pairedCount; i < unmatchedCurr.length; i++) {
      added.push(unmatchedCurr[i]!);
    }
  }

  added.sort(compareSkillPin);
  removed.sort(compareSkillPin);
  commitChanged.sort(compareSkillCommitChange);
  return { added, removed, commitChanged };
}

function diffTools(
  previousBelt: Belt | undefined,
  currentBelt: Belt | undefined,
): FilePinChanges["tools"] {
  const prevMap = groupTools(previousBelt);
  const currMap = groupTools(currentBelt);
  const keys = new Set([...prevMap.keys(), ...currMap.keys()]);

  const added: ToolPinEntry[] = [];
  const removed: ToolPinEntry[] = [];
  const fingerprintChanged: ToolFingerprintChange[] = [];
  const originChanged: ToolOriginChange[] = [];

  for (const key of [...keys].sort(compareCodeUnits)) {
    const prevList = [...(prevMap.get(key) ?? [])].sort(compareToolPin);
    const currList = [...(currMap.get(key) ?? [])].sort(compareToolPin);

    // Pair exact (server, name, fingerprint, origin) matches first.
    const unmatchedPrev: ToolPinEntry[] = [];
    const usedCurr = new Set<number>();
    const exactQueues = exactMatchQueues(currList, (curr) =>
      JSON.stringify([curr.fingerprint, curr.origin.package, curr.origin.url]),
    );
    for (const prev of prevList) {
      const matchIndex = takeExactMatch(
        exactQueues,
        JSON.stringify([
          prev.fingerprint,
          prev.origin.package,
          prev.origin.url,
        ]),
      );
      if (matchIndex !== undefined) {
        usedCurr.add(matchIndex);
      } else {
        unmatchedPrev.push(prev);
      }
    }
    const unmatchedCurr = currList.filter((_, index) => !usedCurr.has(index));

    const pairedCount = Math.min(unmatchedPrev.length, unmatchedCurr.length);
    for (let i = 0; i < pairedCount; i++) {
      const prev = unmatchedPrev[i]!;
      const curr = unmatchedCurr[i]!;
      if (prev.fingerprint !== curr.fingerprint) {
        fingerprintChanged.push({
          server: prev.server,
          name: prev.name,
          previousFingerprint: prev.fingerprint,
          currentFingerprint: curr.fingerprint,
        });
      }
      if (!originsEqual(prev.origin, curr.origin)) {
        originChanged.push({
          server: prev.server,
          name: prev.name,
          previousOrigin: { ...prev.origin },
          currentOrigin: { ...curr.origin },
        });
      }
    }
    for (let i = pairedCount; i < unmatchedPrev.length; i++) {
      removed.push(unmatchedPrev[i]!);
    }
    for (let i = pairedCount; i < unmatchedCurr.length; i++) {
      added.push(unmatchedCurr[i]!);
    }
  }

  added.sort(compareToolPin);
  removed.sort(compareToolPin);
  fingerprintChanged.sort(compareToolFingerprintChange);
  originChanged.sort(compareToolOriginChange);
  return { added, removed, fingerprintChanged, originChanged };
}

function hasPinChanges(entry: FilePinChanges): boolean {
  return (
    entry.skills.added.length > 0 ||
    entry.skills.removed.length > 0 ||
    entry.skills.commitChanged.length > 0 ||
    entry.tools.added.length > 0 ||
    entry.tools.removed.length > 0 ||
    entry.tools.fingerprintChanged.length > 0 ||
    entry.tools.originChanged.length > 0
  );
}

function beltMetadataJson(belt: Belt): string {
  const { items: _items, ...metadata } = belt;
  return canonicalJson(metadata);
}

function itemOrderKeys(belt: Belt): string[] {
  const keys: string[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      keys.push(JSON.stringify(["skill", item.repo, item.path]));
    } else {
      keys.push(JSON.stringify(["tool-server", item.server]));
      for (const tool of item.tools) {
        keys.push(JSON.stringify(["tool", item.server, tool.name]));
      }
    }
  }
  return keys;
}

function itemMetadataJson(belt: Belt): string {
  const metadata = belt.items.flatMap((item): string[] =>
    item.kind === "skill"
      ? [
          canonicalJson([
            JSON.stringify(["skill", item.repo, item.path]),
            {
              name: item.name,
              ...(item.found_on ? { found_on: item.found_on } : {}),
            },
          ]),
        ]
      : [],
  );
  metadata.sort(compareCodeUnits);
  return canonicalJson(metadata);
}

function driftReasons(
  previous: BeltListEntry,
  current: BeltListEntry,
): FileOnlyDriftReason[] {
  const reasons: FileOnlyDriftReason[] = [];
  if (previous.sha256 !== current.sha256) {
    reasons.push("sha256");
  }
  if (
    beltMetadataJson(previous.belt) !== beltMetadataJson(current.belt) ||
    itemMetadataJson(previous.belt) !== itemMetadataJson(current.belt)
  ) {
    reasons.push("metadata");
  }
  if (
    canonicalJson(itemOrderKeys(previous.belt)) !==
    canonicalJson(itemOrderKeys(current.belt))
  ) {
    reasons.push("order");
  }
  return reasons;
}

function sharedFileOrder(
  previous: readonly BeltListEntry[],
  current: readonly BeltListEntry[],
): string[] {
  const currentFiles = new Set(current.map((entry) => entry.file));
  return previous
    .map((entry) => entry.file)
    .filter((file) => currentFiles.has(file));
}

function standardListText(list: BeltList): string {
  return `${JSON.stringify(list, null, 2)}\n`;
}

/**
 * Explain exact pin changes (skills paired by repository and path, tools
 * paired by server and name) between a committed public belt list and a fresh
 * `buildBeltList` result.
 */
export function inventoryPublicListPinChanges(
  committedText: string,
  built: BeltListResult,
): PublicListPinInventory {
  if (!built || typeof built !== "object" || built.ok !== true) {
    const problems =
      built &&
      typeof built === "object" &&
      "problems" in built &&
      Array.isArray(built.problems)
        ? built.problems
            .map((problem) => `${problem.file}: ${problem.message}`)
            .join("; ")
        : "Fresh public list build did not succeed.";
    return {
      status: "invalid",
      source: "built",
      message: `Fresh public list is invalid: ${problems}`,
    };
  }

  const builtChecked = validateList(built.text);
  if (!builtChecked.ok) {
    return {
      status: "invalid",
      source: "built",
      message: `Fresh public list is invalid: ${builtChecked.message}`,
    };
  }

  const committedChecked = validateList(committedText);
  if (!committedChecked.ok) {
    return {
      status: "invalid",
      source: "committed",
      message: `Committed public list is invalid: ${committedChecked.message}`,
    };
  }

  if (isListCurrent(committedText, built.text)) {
    return {
      status: "current",
      isCurrent: true,
      files: [],
      fileOnlyDrift: [],
      formattingDrift: false,
    };
  }

  const previousByFile = new Map(
    committedChecked.list.belts.map((entry) => [entry.file, entry]),
  );
  const currentByFile = new Map(
    builtChecked.list.belts.map((entry) => [entry.file, entry]),
  );
  const allFiles = [
    ...new Set([...previousByFile.keys(), ...currentByFile.keys()]),
  ].sort(compareCodeUnits);

  const files: FilePinChanges[] = [];
  const fileOnlyDrift: FileOnlyDrift[] = [];

  for (const file of allFiles) {
    const previous = previousByFile.get(file);
    const current = currentByFile.get(file);
    const fileStatus: FileChangeStatus =
      previous === undefined
        ? "added"
        : current === undefined
          ? "removed"
          : "modified";

    const change: FilePinChanges = {
      file,
      fileStatus,
      skills: diffSkills(previous?.belt, current?.belt),
      tools: diffTools(previous?.belt, current?.belt),
    };

    if (hasPinChanges(change)) {
      files.push(change);
      continue;
    }

    if (previous === undefined) {
      fileOnlyDrift.push({ file, reasons: ["added-empty"] });
    } else if (current === undefined) {
      fileOnlyDrift.push({ file, reasons: ["removed-empty"] });
    } else {
      const reasons = driftReasons(previous, current);
      if (reasons.length > 0) {
        fileOnlyDrift.push({ file, reasons });
      }
    }
  }

  const previousSharedOrder = sharedFileOrder(
    committedChecked.list.belts,
    builtChecked.list.belts,
  );
  const currentSharedOrder = sharedFileOrder(
    builtChecked.list.belts,
    committedChecked.list.belts,
  );
  const orderChanged =
    canonicalJson(previousSharedOrder) !== canonicalJson(currentSharedOrder);
  const normalizedCommittedText = committedText.replaceAll("\r\n", "\n");
  const formattingDrift =
    orderChanged ||
    normalizedCommittedText !== standardListText(committedChecked.list);

  return {
    status: "changed",
    isCurrent: false,
    files,
    fileOnlyDrift,
    formattingDrift,
  };
}
