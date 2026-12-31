import type { BeltListEntry } from "./belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";

export type PublicListEntrySize = { file: string; bytes: number };

export type PublicListSizeBreakdown = {
  totalBytes: number;
  maxBytes: number;
  remainingBytes: number;
  excessBytes: number;
  wrapperBytes: number;
  separatorBytes: number;
  entries: PublicListEntrySize[];
  largest: PublicListEntrySize[];
};

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).byteLength;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function serializedEntry(entry: BeltListEntry): string {
  return JSON.stringify(entry, null, 2)
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

/**
 * Attribute bytes in the exact pretty-printed public list format. Entries are
 * ordered by filename as in buildBeltList, so callers can combine entries
 * from individually valid builds to estimate a prospective combined list.
 */
export function publicListSizeBreakdown(
  entries: readonly BeltListEntry[],
): PublicListSizeBreakdown {
  const ordered = [...entries].sort((a, b) => compareCodeUnits(a.file, b.file));
  const sizedEntries = ordered.map((entry) => ({
    file: entry.file,
    bytes: byteLength(serializedEntry(entry)),
  }));
  const separatorBytes =
    byteLength(",\n") * Math.max(0, sizedEntries.length - 1);
  const prefix = '{\n  "list_version": 1,\n  "belts": [\n';
  const suffix = "\n  ]\n}\n";
  const wrapperBytes =
    sizedEntries.length === 0
      ? byteLength('{\n  "list_version": 1,\n  "belts": []\n}\n')
      : byteLength(prefix) + byteLength(suffix);
  const totalBytes =
    wrapperBytes +
    separatorBytes +
    sizedEntries.reduce((sum, entry) => sum + entry.bytes, 0);
  const largestBytes = sizedEntries.reduce(
    (largest, entry) => Math.max(largest, entry.bytes),
    0,
  );
  const largest =
    largestBytes === 0
      ? []
      : sizedEntries.filter((entry) => entry.bytes === largestBytes);

  return {
    totalBytes,
    maxBytes: PUBLIC_LIST_MAX_BYTES,
    remainingBytes: PUBLIC_LIST_MAX_BYTES - totalBytes,
    excessBytes: Math.max(0, totalBytes - PUBLIC_LIST_MAX_BYTES),
    wrapperBytes,
    separatorBytes,
    entries: sizedEntries,
    largest,
  };
}
