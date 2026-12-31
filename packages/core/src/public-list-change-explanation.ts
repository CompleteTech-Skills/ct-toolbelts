import { buildBeltList, type BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListBeltChange =
  "text-only" | "items" | "metadata" | "items-and-metadata";

export type PublicListChangedFile = {
  file: string;
  previousSha256: string;
  currentSha256: string;
  sourceDigestChanged: boolean;
  beltChange: PublicListBeltChange;
  previousVersion: string;
  currentVersion: string;
  sameVersion: boolean;
  pinChanged: boolean;
};

export type PublicListChangeExplanation =
  | {
      status: "unchanged";
      added: [];
      removed: [];
      changed: [];
    }
  | {
      status: "changed";
      added: { file: string; sha256: string }[];
      removed: { file: string; sha256: string }[];
      changed: PublicListChangedFile[];
    }
  | { status: "invalid"; message: string };

function validatedSnapshot(text: string): BeltList {
  // The public list reader checks the full schema and belt contents. Retain the
  // validated source records as the reader's search projection omits them.
  parsePublicBeltList(text);
  return JSON.parse(text) as BeltList;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => jsonEqual(value, b[index]))
    );
  }
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord).sort();
  const bKeys = Object.keys(bRecord).sort();
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key, index) =>
        key === bKeys[index] && jsonEqual(aRecord[key], bRecord[key]),
    )
  );
}

function pins(belt: BeltList["belts"][number]["belt"]): string[] {
  const out: string[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill")
      out.push(JSON.stringify(["skill", item.repo, item.path, item.commit]));
    else {
      out.push(JSON.stringify(["server", item.server, item.package, item.url]));
      for (const tool of item.tools) {
        out.push(
          JSON.stringify(["tool", item.server, tool.name, tool.fingerprint]),
        );
      }
    }
  }
  return out.sort();
}

function classifyBeltChange(
  previous: BeltList["belts"][number]["belt"],
  current: BeltList["belts"][number]["belt"],
): PublicListBeltChange {
  const itemsChanged = !jsonEqual(previous.items, current.items);
  const { items: _previousItems, ...previousMetadata } = previous;
  const { items: _currentItems, ...currentMetadata } = current;
  const metadataChanged = !jsonEqual(previousMetadata, currentMetadata);
  if (itemsChanged && metadataChanged) return "items-and-metadata";
  if (itemsChanged) return "items";
  if (metadataChanged) return "metadata";
  return "text-only";
}

/** Explain changes between a committed public list and a fresh belt build. */
export function explainPublicListChanges(
  previousText: string,
  currentFiles: readonly { name: string; text: string }[],
): PublicListChangeExplanation {
  let previous: BeltList;
  try {
    previous = validatedSnapshot(previousText);
  } catch (error) {
    return {
      status: "invalid",
      message: `Previous public list is invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const built = buildBeltList(currentFiles);
  if (!built.ok) {
    return {
      status: "invalid",
      message: `Fresh public list could not be built: ${built.problems.map(({ file, message }) => `${file}: ${message}`).join("; ")}`,
    };
  }

  let current: BeltList;
  try {
    current = validatedSnapshot(built.text);
  } catch (error) {
    return {
      status: "invalid",
      message: `Fresh public list is invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const previousByFile = new Map(
    previous.belts.map((entry) => [entry.file, entry]),
  );
  const currentByFile = new Map(
    current.belts.map((entry) => [entry.file, entry]),
  );
  const added = current.belts
    .filter((entry) => !previousByFile.has(entry.file))
    .map(({ file, sha256 }) => ({ file, sha256 }));
  const removed = previous.belts
    .filter((entry) => !currentByFile.has(entry.file))
    .map(({ file, sha256 }) => ({ file, sha256 }));
  removed.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const changed: PublicListChangedFile[] = [];

  for (const currentEntry of current.belts) {
    const previousEntry = previousByFile.get(currentEntry.file);
    if (!previousEntry) continue;
    const sourceDigestChanged = previousEntry.sha256 !== currentEntry.sha256;
    const beltChanged = !jsonEqual(previousEntry.belt, currentEntry.belt);
    if (!sourceDigestChanged && !beltChanged) continue;
    changed.push({
      file: currentEntry.file,
      previousSha256: previousEntry.sha256,
      currentSha256: currentEntry.sha256,
      sourceDigestChanged,
      beltChange: classifyBeltChange(previousEntry.belt, currentEntry.belt),
      previousVersion: previousEntry.belt.version,
      currentVersion: currentEntry.belt.version,
      sameVersion: previousEntry.belt.version === currentEntry.belt.version,
      pinChanged: !jsonEqual(pins(previousEntry.belt), pins(currentEntry.belt)),
    });
  }

  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return { status: "unchanged", added: [], removed: [], changed: [] };
  }
  return { status: "changed", added, removed, changed };
}
