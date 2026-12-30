// Recover the exact belt behind a discovery match without searching by display
// name. Saved and imported matches resolve against supplied library entries;
// public matches resolve against an already downloaded public belt list.
//
// Resolution returns belt data only. It never changes ranking, grants trust,
// approves or loads a belt, or performs network or filesystem I/O.

import { createHash } from "node:crypto";
import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";
import type { BeltList, BeltListEntry } from "./belt-list.ts";
import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";
import type { BeltMatch, BeltSource } from "./belt-search.ts";
import { checkPublicBelt, isPublicBeltFileName } from "./public-belt-file.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type ResolveBeltMatchOptions = {
  match: BeltMatch;
  libraryEntries?: readonly LibraryEntry[];
  publicList?: BeltList | string;
};

export type BeltRefreshReason =
  "unavailable" | "missing" | "changed" | "invalid";

export type ResolvedBelt = {
  status: "resolved";
  source: BeltSource;
  id: string;
  name: string;
  version: string;
  belt: Belt;
  storedAt?: string;
  file?: string;
  sha256?: string;
  refreshRequired: false;
};

export type RefreshRequiredResult = {
  status: "refresh-required";
  source: BeltSource;
  id: string;
  reason: BeltRefreshReason;
  message: string;
  refreshRequired: true;
  problems?: readonly BeltProblem[];
};

export type BeltResolutionResult = ResolvedBelt | RefreshRequiredResult;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const BELT_FILE_PREFIX = "belts/";
const PUBLIC_ID_PREFIX = "belt:";
const PUBLIC_LIST_ORIGIN = "public-list";
const PUBLIC_LIST_SOURCE = "public-belt-list";

// Matches the private identity formula in belt-library.ts: sha256(origin\0name).
function localBeltId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

// Matches the public identity formula in public-list-search-entries.ts.
function parsePublicListId(
  id: string,
): { file: string; fileName: string } | undefined {
  if (!id.startsWith(PUBLIC_ID_PREFIX)) return undefined;
  let decoded: unknown;
  try {
    decoded = JSON.parse(id.slice(PUBLIC_ID_PREFIX.length));
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(decoded) ||
    decoded.length !== 2 ||
    decoded[0] !== PUBLIC_LIST_ORIGIN ||
    typeof decoded[1] !== "string"
  ) {
    return undefined;
  }
  const file = decoded[1];
  if (!file.startsWith(BELT_FILE_PREFIX)) return undefined;
  const fileName = file.slice(BELT_FILE_PREFIX.length);
  if (!isPublicBeltFileName(fileName)) return undefined;
  const canonical = `${PUBLIC_ID_PREFIX}${JSON.stringify([PUBLIC_LIST_ORIGIN, file])}`;
  if (canonical !== id) return undefined;
  return { file, fileName };
}

function isBeltSource(value: unknown): value is BeltSource {
  return value === "saved" || value === "imported" || value === "public";
}

function refreshRequired(
  source: BeltSource,
  id: string,
  reason: BeltRefreshReason,
  message: string,
  problems?: readonly BeltProblem[],
): RefreshRequiredResult {
  const result: RefreshRequiredResult = {
    status: "refresh-required",
    source,
    id,
    reason,
    message,
    refreshRequired: true,
  };
  if (problems !== undefined) {
    result.problems = problems;
  }
  return result;
}

function resolveLocal(
  source: BeltOrigin,
  id: string,
  expectedName: string,
  expectedVersion: string,
  entrySources: readonly string[] | undefined,
  libraryEntries: readonly LibraryEntry[] | undefined,
): BeltResolutionResult {
  if (entrySources !== undefined && !entrySources.includes(source)) {
    return refreshRequired(
      source,
      id,
      "changed",
      "Selected belt result origin does not match its entry sources. Refresh discovery results.",
    );
  }
  if (!SHA256_HEX_RE.test(id)) {
    return refreshRequired(
      source,
      id,
      "invalid",
      "Selected local belt result has an invalid identity. Refresh discovery results.",
    );
  }
  if (libraryEntries === undefined) {
    return refreshRequired(
      source,
      id,
      "unavailable",
      "Local belt library entries are unavailable. Refresh discovery results.",
    );
  }

  const matching = libraryEntries.filter((entry) => entry.id === id);
  if (matching.length === 0) {
    return refreshRequired(
      source,
      id,
      "missing",
      "Selected local belt is no longer in the library. Refresh discovery results.",
    );
  }
  if (matching.length > 1) {
    return refreshRequired(
      source,
      id,
      "changed",
      "Multiple local library entries share this belt identity. Refresh discovery results.",
    );
  }

  const record = matching[0]!;
  if (record.origin !== source) {
    return refreshRequired(
      source,
      id,
      "changed",
      "Local library entry origin no longer matches the selected result. Refresh discovery results.",
    );
  }
  if (
    typeof record.name !== "string" ||
    typeof record.version !== "string" ||
    typeof record.text !== "string" ||
    localBeltId(record.origin, record.name) !== id
  ) {
    return refreshRequired(
      source,
      id,
      "invalid",
      "Local library entry identity is invalid. Refresh discovery results.",
    );
  }

  const mode = record.origin === "saved" ? "local" : "portable";
  const parsed = readBelt(record.text, mode);
  if (!parsed.ok) {
    return refreshRequired(
      source,
      id,
      "invalid",
      "Local library entry belt text could not be read. Refresh discovery results.",
      parsed.problems,
    );
  }

  const { belt } = parsed;
  if (
    belt.name !== record.name ||
    belt.version !== record.version ||
    localBeltId(record.origin, belt.name) !== id
  ) {
    return refreshRequired(
      source,
      id,
      "changed",
      "Local library entry contents no longer match its record metadata. Refresh discovery results.",
    );
  }

  if (belt.name !== expectedName || belt.version !== expectedVersion) {
    return refreshRequired(
      source,
      id,
      "changed",
      "Selected local belt has changed since discovery. Refresh discovery results.",
    );
  }

  return {
    status: "resolved",
    source,
    id: record.id,
    name: belt.name,
    version: belt.version,
    storedAt: record.storedAt,
    belt,
    refreshRequired: false,
  };
}

function readPublicEntries(
  publicList: BeltList | string,
):
  | { ok: true; belts: readonly BeltListEntry[] }
  | { ok: false; message: string } {
  if (typeof publicList === "string") {
    try {
      parsePublicBeltList(publicList);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: `Public belt list is invalid: ${detail}. Refresh discovery results.`,
      };
    }
    const decoded = JSON.parse(publicList) as BeltList;
    return { ok: true, belts: decoded.belts };
  }

  if (
    publicList === null ||
    typeof publicList !== "object" ||
    Array.isArray(publicList) ||
    publicList.list_version !== 1 ||
    !Array.isArray(publicList.belts)
  ) {
    return {
      ok: false,
      message: "Public belt list is invalid. Refresh discovery results.",
    };
  }

  return { ok: true, belts: publicList.belts };
}

function resolvePublic(
  id: string,
  expectedName: string,
  expectedVersion: string,
  isPrivate: boolean,
  entrySources: readonly string[] | undefined,
  publicList: BeltList | string | undefined,
): BeltResolutionResult {
  if (isPrivate) {
    return refreshRequired(
      "public",
      id,
      "changed",
      "Private entries cannot be resolved as public belts. Refresh discovery results.",
    );
  }
  if (
    entrySources !== undefined &&
    !entrySources.includes(PUBLIC_LIST_SOURCE)
  ) {
    return refreshRequired(
      "public",
      id,
      "changed",
      "Selected public belt result does not originate from the public belt list. Refresh discovery results.",
    );
  }

  const parsedId = parsePublicListId(id);
  if (parsedId === undefined) {
    return refreshRequired(
      "public",
      id,
      "invalid",
      "Selected public belt result has an invalid identity. Refresh discovery results.",
    );
  }

  if (publicList === undefined) {
    return refreshRequired(
      "public",
      id,
      "unavailable",
      "Downloaded public belt list is unavailable. Refresh discovery results.",
    );
  }

  const loaded = readPublicEntries(publicList);
  if (!loaded.ok) {
    return refreshRequired("public", id, "invalid", loaded.message);
  }

  const targetLower = parsedId.fileName.toLowerCase();
  const seenLower = new Set<string>();
  const matching: BeltListEntry[] = [];
  for (const record of loaded.belts) {
    if (
      record === null ||
      typeof record !== "object" ||
      typeof record.file !== "string"
    ) {
      return refreshRequired(
        "public",
        id,
        "invalid",
        "Public belt list contains an invalid entry. Refresh discovery results.",
      );
    }
    if (!record.file.startsWith(BELT_FILE_PREFIX)) {
      return refreshRequired(
        "public",
        id,
        "invalid",
        "Public belt list contains an invalid file path. Refresh discovery results.",
      );
    }
    const fileName = record.file.slice(BELT_FILE_PREFIX.length);
    const lowerFile = fileName.toLowerCase();
    if (seenLower.has(lowerFile)) {
      return refreshRequired(
        "public",
        id,
        lowerFile === targetLower ? "changed" : "invalid",
        "Public belt list contains duplicate entries ignoring case. Refresh discovery results.",
      );
    }
    seenLower.add(lowerFile);
    if (record.file === parsedId.file) {
      matching.push(record);
    }
  }

  if (matching.length === 0) {
    return refreshRequired(
      "public",
      id,
      "missing",
      "Selected public belt is no longer in the downloaded public belt list. Refresh discovery results.",
    );
  }

  const record = matching[0]!;
  if (typeof record.sha256 !== "string" || !SHA256_HEX_RE.test(record.sha256)) {
    return refreshRequired(
      "public",
      id,
      "invalid",
      "Public belt list entry has an invalid digest. Refresh discovery results.",
    );
  }

  let beltText: string;
  try {
    beltText = JSON.stringify(record.belt);
  } catch {
    return refreshRequired(
      "public",
      id,
      "invalid",
      "Public belt list entry could not be read. Refresh discovery results.",
    );
  }

  const checked = checkPublicBelt(parsedId.fileName, beltText);
  if (!checked.ok) {
    return refreshRequired(
      "public",
      id,
      "invalid",
      "Public belt entry could not be validated. Refresh discovery results.",
      checked.problems,
    );
  }

  const { belt } = checked;
  if (belt.name !== expectedName || belt.version !== expectedVersion) {
    return refreshRequired(
      "public",
      id,
      "changed",
      "Selected public belt has changed since discovery. Refresh discovery results.",
    );
  }

  return {
    status: "resolved",
    source: "public",
    id,
    name: belt.name,
    version: belt.version,
    file: record.file,
    sha256: record.sha256,
    belt,
    refreshRequired: false,
  };
}

/**
 * Recover the exact belt behind a discovery match without searching by display
 * name. Local ("saved" | "imported") matches resolve against supplied library
 * entries; public matches resolve against an already downloaded public belt
 * list. Returns belt data only and signals when the caller must refresh.
 */
export function resolveBeltMatch(
  options: ResolveBeltMatchOptions,
): BeltResolutionResult {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  const { match } = options;
  if (match === null || typeof match !== "object") {
    throw new TypeError("options.match must be an object");
  }
  const { candidate } = match;
  if (candidate === null || typeof candidate !== "object") {
    throw new TypeError("options.match.candidate must be an object");
  }
  if (!isBeltSource(candidate.source)) {
    throw new TypeError(
      "options.match.candidate.source must be saved, imported, or public",
    );
  }
  const { entry } = candidate;
  if (entry === null || typeof entry !== "object") {
    throw new TypeError("options.match.candidate.entry must be an object");
  }
  if (entry.kind?.value !== "belt") {
    throw new TypeError("options.match.candidate.entry must be a belt");
  }
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    throw new TypeError("options.match.candidate.entry.id must be a string");
  }
  if (typeof entry.name !== "string" || entry.name.length === 0) {
    throw new TypeError("options.match.candidate.entry.name must be a string");
  }

  if (typeof entry.version !== "string" || entry.version.length === 0) {
    return refreshRequired(
      candidate.source,
      entry.id,
      "changed",
      "Selected belt result has no version to verify. Refresh discovery results.",
    );
  }

  const entrySources = entry.sources?.value;
  if (candidate.source === "public") {
    return resolvePublic(
      entry.id,
      entry.name,
      entry.version,
      entry.private === true,
      entrySources,
      options.publicList,
    );
  }

  return resolveLocal(
    candidate.source,
    entry.id,
    entry.name,
    entry.version,
    entrySources,
    options.libraryEntries,
  );
}
