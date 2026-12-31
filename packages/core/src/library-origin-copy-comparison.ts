import { createHash } from "node:crypto";
import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryEntry,
  LibraryReadProblem,
} from "./belt-library.ts";
import { readBelt, type Belt, type BeltItem } from "./belt-reader.ts";

export type LibraryCopyComparisonHandle = {
  get(id: string): Promise<LibraryEntry | undefined>;
  listDetailed?(): Promise<DetailedLibraryListing>;
};

export type CopyDifferenceKind =
  "field-changed" | "order-changed" | "version-pin-changed";

export type LibraryCopyDifference = {
  field: string;
  kind: CopyDifferenceKind;
  saved: unknown;
  imported: unknown;
};

export type LibraryOriginCopyState =
  | {
      status: "present";
      id: string;
      origin: BeltOrigin;
      name: string;
      version: string;
      storedAt: string;
      text: string;
      belt: Belt;
    }
  | {
      status: "missing";
      id: string;
      origin: BeltOrigin;
    }
  | {
      status: "empty";
      id: string;
      origin: BeltOrigin;
      storedAt?: string;
      reason: "empty-text";
      problems?: LibraryReadProblem[];
    }
  | {
      status: "unreadable";
      id: string;
      origin: BeltOrigin;
      reason:
        "read-failed" | "corrupt-record" | "invalid-belt" | "identity-mismatch";
      problems?: LibraryReadProblem[];
    };

export type LibraryOriginCopyComparisonStatus =
  "exact-match" | "formatting-only" | "different" | "incomplete";

export type LibraryOriginCopyComparison = {
  name: string;
  status: LibraryOriginCopyComparisonStatus;
  sameText: boolean;
  sameVersion: boolean;
  formattingOnly: boolean;
  saved: LibraryOriginCopyState;
  imported: LibraryOriginCopyState;
  differences: LibraryCopyDifference[];
  summary: string;
};

function beltId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readMode(origin: BeltOrigin): "local" | "portable" {
  return origin === "saved" ? "local" : "portable";
}

function isEmptyBeltProblems(problems: readonly LibraryReadProblem[]): boolean {
  return (
    problems.length === 1 &&
    problems[0]?.field === "$" &&
    problems[0]?.message === "Belt is empty."
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameArrayElements(
  a: readonly unknown[],
  b: readonly unknown[],
): boolean {
  if (a.length !== b.length) return false;
  const sa = a.map(stableJson).sort();
  const sb = b.map(stableJson).sort();
  return sa.every((item, index) => item === sb[index]);
}

function itemIdentity(item: BeltItem): string {
  return item.kind === "skill"
    ? JSON.stringify(["skill", item.repo, item.path])
    : JSON.stringify(["tool", item.server]);
}

function toolKey(name: string): string {
  return name;
}

function compareStringArrayField(
  field: string,
  saved: readonly string[] | undefined,
  imported: readonly string[] | undefined,
  differences: LibraryCopyDifference[],
): void {
  if (saved === undefined && imported === undefined) return;
  if (stableJson(saved) === stableJson(imported)) return;
  if (saved && imported && sameArrayElements(saved, imported)) {
    differences.push({
      field,
      kind: "order-changed",
      saved: [...saved],
      imported: [...imported],
    });
    return;
  }
  differences.push({
    field,
    kind: "field-changed",
    saved: saved ? [...saved] : undefined,
    imported: imported ? [...imported] : undefined,
  });
}

function compareToolServerTools(
  prefix: string,
  savedTools: readonly { name: string; fingerprint: string }[],
  importedTools: readonly { name: string; fingerprint: string }[],
  differences: LibraryCopyDifference[],
): void {
  const savedOrder = savedTools.map((tool) => tool.name);
  const importedOrder = importedTools.map((tool) => tool.name);
  const savedByName = new Map(
    savedTools.map((tool) => [toolKey(tool.name), tool]),
  );
  const importedByName = new Map(
    importedTools.map((tool) => [toolKey(tool.name), tool]),
  );

  const savedCommonOrder = savedOrder.filter((name) =>
    importedByName.has(name),
  );
  const importedCommonOrder = importedOrder.filter((name) =>
    savedByName.has(name),
  );
  if (stableJson(savedCommonOrder) !== stableJson(importedCommonOrder)) {
    differences.push({
      field: `${prefix}.tools`,
      kind: "order-changed",
      saved: savedOrder,
      imported: importedOrder,
    });
  }

  for (const [name, savedTool] of savedByName) {
    const importedTool = importedByName.get(name);
    if (!importedTool) {
      differences.push({
        field: `${prefix}.tools[${JSON.stringify(name)}]`,
        kind: "field-changed",
        saved: savedTool,
        imported: undefined,
      });
      continue;
    }
    if (savedTool.fingerprint !== importedTool.fingerprint) {
      differences.push({
        field: `${prefix}.tools[${JSON.stringify(name)}].fingerprint`,
        kind: "version-pin-changed",
        saved: savedTool.fingerprint,
        imported: importedTool.fingerprint,
      });
    }
  }

  for (const [name, importedTool] of importedByName) {
    if (!savedByName.has(name)) {
      differences.push({
        field: `${prefix}.tools[${JSON.stringify(name)}]`,
        kind: "field-changed",
        saved: undefined,
        imported: importedTool,
      });
    }
  }
}

function compareBelts(saved: Belt, imported: Belt): LibraryCopyDifference[] {
  const differences: LibraryCopyDifference[] = [];
  const scalarFields: readonly (
    | "format_version"
    | "name"
    | "version"
    | "description"
    | "license"
    | "category"
  )[] = [
    "format_version",
    "name",
    "version",
    "description",
    "license",
    "category",
  ];
  for (const field of scalarFields) {
    if (saved[field] !== imported[field]) {
      differences.push({
        field,
        kind: "field-changed",
        saved: saved[field],
        imported: imported[field],
      });
    }
  }

  compareStringArrayField("tasks", saved.tasks, imported.tasks, differences);

  const savedKeys = saved.items.map(itemIdentity);
  const importedKeys = imported.items.map(itemIdentity);
  const savedByKey = new Map(
    saved.items.map((item) => [itemIdentity(item), item]),
  );
  const importedByKey = new Map(
    imported.items.map((item) => [itemIdentity(item), item]),
  );

  const savedCommonKeys = savedKeys.filter((key) => importedByKey.has(key));
  const importedCommonKeys = importedKeys.filter((key) => savedByKey.has(key));
  if (stableJson(savedCommonKeys) !== stableJson(importedCommonKeys)) {
    differences.push({
      field: "items",
      kind: "order-changed",
      saved: savedKeys,
      imported: importedKeys,
    });
  }

  for (const [key, savedItem] of savedByKey) {
    const importedItem = importedByKey.get(key);
    const label = `items[${key}]`;
    if (!importedItem) {
      differences.push({
        field: label,
        kind: "field-changed",
        saved: savedItem,
        imported: undefined,
      });
      continue;
    }

    if (savedItem.kind === "skill" && importedItem.kind === "skill") {
      if (savedItem.name !== importedItem.name) {
        differences.push({
          field: `${label}.name`,
          kind: "field-changed",
          saved: savedItem.name,
          imported: importedItem.name,
        });
      }
      if (savedItem.commit !== importedItem.commit) {
        differences.push({
          field: `${label}.commit`,
          kind: "version-pin-changed",
          saved: savedItem.commit,
          imported: importedItem.commit,
        });
      }
      compareStringArrayField(
        `${label}.found_on`,
        savedItem.found_on,
        importedItem.found_on,
        differences,
      );
    } else if (savedItem.kind === "tool" && importedItem.kind === "tool") {
      if (savedItem.package !== importedItem.package) {
        differences.push({
          field: `${label}.package`,
          kind: "version-pin-changed",
          saved: savedItem.package,
          imported: importedItem.package,
        });
      }
      if (savedItem.url !== importedItem.url) {
        differences.push({
          field: `${label}.url`,
          kind: "field-changed",
          saved: savedItem.url,
          imported: importedItem.url,
        });
      }
      compareToolServerTools(
        label,
        savedItem.tools,
        importedItem.tools,
        differences,
      );
    }
  }

  for (const [key, importedItem] of importedByKey) {
    if (!savedByKey.has(key)) {
      differences.push({
        field: `items[${key}]`,
        kind: "field-changed",
        saved: undefined,
        imported: importedItem,
      });
    }
  }

  return differences;
}

function summarize(
  name: string,
  status: LibraryOriginCopyComparisonStatus,
  saved: LibraryOriginCopyState,
  imported: LibraryOriginCopyState,
  differences: readonly LibraryCopyDifference[],
): string {
  if (status === "exact-match") {
    return `Saved and imported copies of ${name} match byte for byte.`;
  }
  if (status === "formatting-only") {
    return `Saved and imported copies of ${name} have the same validated fields and item order, differing only in text formatting or comments.`;
  }
  if (status === "incomplete") {
    return `Cannot fully compare saved and imported copies of ${name}: saved is ${saved.status}, imported is ${imported.status}.`;
  }
  const fields = differences.map((diff) => diff.field).join(", ");
  const versionNote =
    saved.status === "present" &&
    imported.status === "present" &&
    saved.version === imported.version
      ? ` even though both report version ${saved.version}`
      : "";
  return `Saved and imported copies of ${name} differ in ${fields}${versionNote}.`;
}

async function readOriginCopy(
  library: LibraryCopyComparisonHandle,
  name: string,
  origin: BeltOrigin,
  getDetailed: () => Promise<DetailedLibraryListing | undefined>,
): Promise<LibraryOriginCopyState> {
  const id = beltId(origin, name);
  let entry: LibraryEntry | undefined;
  try {
    entry = await library.get(id);
  } catch {
    return { status: "unreadable", id, origin, reason: "read-failed" };
  }

  if (!entry) {
    let detailed: DetailedLibraryListing | undefined;
    try {
      detailed = await getDetailed();
    } catch {
      return { status: "unreadable", id, origin, reason: "read-failed" };
    }
    if (detailed) {
      const file = `${id}.json`;
      const rejected = detailed.rejected.find((item) => item.file === file);
      if (rejected) {
        if (isEmptyBeltProblems(rejected.problems)) {
          return {
            status: "empty",
            id,
            origin,
            reason: "empty-text",
            problems: rejected.problems.map((problem) => ({ ...problem })),
          };
        }
        return {
          status: "unreadable",
          id,
          origin,
          reason: "invalid-belt",
          problems: rejected.problems.map((problem) => ({ ...problem })),
        };
      }
      if (detailed.unreadable.some((item) => item.file === file)) {
        return { status: "unreadable", id, origin, reason: "corrupt-record" };
      }
    }
    return { status: "missing", id, origin };
  }

  if (entry.origin !== origin || entry.id !== id) {
    return { status: "unreadable", id, origin, reason: "identity-mismatch" };
  }

  if (typeof entry.text !== "string") {
    return { status: "unreadable", id, origin, reason: "corrupt-record" };
  }

  if (entry.text.trim().length === 0) {
    return {
      status: "empty",
      id,
      origin,
      storedAt: entry.storedAt,
      reason: "empty-text",
    };
  }

  const parsed = readBelt(entry.text, readMode(origin));
  if (!parsed.ok) {
    return {
      status: "unreadable",
      id,
      origin,
      reason: "invalid-belt",
      problems: parsed.problems.map((problem) => ({ ...problem })),
    };
  }

  if (parsed.belt.name !== name) {
    return { status: "unreadable", id, origin, reason: "identity-mismatch" };
  }

  return {
    status: "present",
    id,
    origin,
    name: parsed.belt.name,
    version: parsed.belt.version,
    storedAt: entry.storedAt,
    text: entry.text,
    belt: parsed.belt,
  };
}

/** Read and compare saved and imported library copies sharing a belt name without writing. */
export async function compareLibraryOriginCopies(
  library: LibraryCopyComparisonHandle,
  name: string,
): Promise<LibraryOriginCopyComparison> {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new Error("Belt name must be a non-empty string.");
  }

  let detailedPromise: Promise<DetailedLibraryListing | undefined> | undefined;
  const getDetailed = () => {
    if (!detailedPromise) {
      detailedPromise = library.listDetailed
        ? library.listDetailed()
        : Promise.resolve(undefined);
    }
    return detailedPromise;
  };

  const [saved, imported] = await Promise.all([
    readOriginCopy(library, name, "saved", getDetailed),
    readOriginCopy(library, name, "imported", getDetailed),
  ]);

  if (saved.status !== "present" || imported.status !== "present") {
    return {
      name,
      status: "incomplete",
      sameText: false,
      sameVersion: false,
      formattingOnly: false,
      saved,
      imported,
      differences: [],
      summary: summarize(name, "incomplete", saved, imported, []),
    };
  }

  const sameText = saved.text === imported.text;
  const sameVersion = saved.version === imported.version;
  if (sameText) {
    return {
      name,
      status: "exact-match",
      sameText: true,
      sameVersion,
      formattingOnly: false,
      saved,
      imported,
      differences: [],
      summary: summarize(name, "exact-match", saved, imported, []),
    };
  }

  const differences = compareBelts(saved.belt, imported.belt);
  const status: LibraryOriginCopyComparisonStatus =
    differences.length === 0 ? "formatting-only" : "different";
  return {
    name,
    status,
    sameText: false,
    sameVersion,
    formattingOnly: status === "formatting-only",
    saved,
    imported,
    differences,
    summary: summarize(name, status, saved, imported, differences),
  };
}
