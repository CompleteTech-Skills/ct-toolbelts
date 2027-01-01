import type { BeltListResult } from "./belt-list.ts";

export type PublicListDuplicateByteCost = {
  totalFileBytes: number;
  skillEntryBytes: number;
  pinGroupCount: number;
  repeatedPinOccurrenceCount: number;
  repeatedPinBytesBeyondFirst: number;
  repeatedIdenticalRowBytes: number;
  repeatedMetadataVariantBytes: number;
  groups: PublicListPinByteGroup[];
};

export type PublicListPinByteGroup = {
  repo: string;
  path: string;
  commit: string;
  occurrenceCount: number;
  repeatedBytesBeyondFirst: number;
  repeatedIdenticalRowBytes: number;
  repeatedMetadataVariantBytes: number;
};

type SkillEntry = {
  kind: "skill";
  name: string;
  repo: string;
  path: string;
  commit: string;
  found_on?: string[];
};

function serializedRow(entry: SkillEntry): string {
  return JSON.stringify(entry, null, 2)
    .split("\n")
    .map((line) => `          ${line}`)
    .join("\n");
}

/**
 * Measure repeated skill pins in a successful buildBeltList result. Entry
 * bytes use the builder's two-space JSON layout, with list-level indentation.
 */
export function measurePublicListDuplicateByteCost(
  built: BeltListResult,
): PublicListDuplicateByteCost {
  if (!built.ok) {
    throw new TypeError(
      "cannot measure an unsuccessful public belt list build",
    );
  }

  const expectedText = `${JSON.stringify(built.list, null, 2)}\n`;
  if (built.text !== expectedText) {
    throw new TypeError(
      "public belt list build text does not match its serialized list",
    );
  }

  const pins = new Map<
    string,
    {
      repo: string;
      path: string;
      commit: string;
      occurrenceCount: number;
      rows: Set<string>;
      repeatedBytesBeyondFirst: number;
      repeatedIdenticalRowBytes: number;
      repeatedMetadataVariantBytes: number;
    }
  >();
  let skillEntryBytes = 0;
  let repeatedPinOccurrenceCount = 0;
  let repeatedPinBytesBeyondFirst = 0;
  let repeatedIdenticalRowBytes = 0;
  let repeatedMetadataVariantBytes = 0;

  for (const beltEntry of built.list.belts) {
    for (const item of beltEntry.belt.items) {
      if (item.kind !== "skill") continue;
      const row = serializedRow(item);
      const rowBytes = new TextEncoder().encode(row).byteLength;
      skillEntryBytes += rowBytes;

      const pin = JSON.stringify([item.repo, item.path, item.commit]);
      let group = pins.get(pin);
      if (group === undefined) {
        pins.set(pin, {
          repo: item.repo,
          path: item.path,
          commit: item.commit,
          occurrenceCount: 1,
          rows: new Set([row]),
          repeatedBytesBeyondFirst: 0,
          repeatedIdenticalRowBytes: 0,
          repeatedMetadataVariantBytes: 0,
        });
        continue;
      }

      group.occurrenceCount++;
      repeatedPinOccurrenceCount++;
      repeatedPinBytesBeyondFirst += rowBytes;
      group.repeatedBytesBeyondFirst += rowBytes;
      if (group.rows.has(row)) {
        repeatedIdenticalRowBytes += rowBytes;
        group.repeatedIdenticalRowBytes += rowBytes;
      } else {
        repeatedMetadataVariantBytes += rowBytes;
        group.repeatedMetadataVariantBytes += rowBytes;
        group.rows.add(row);
      }
    }
  }

  return {
    totalFileBytes: new TextEncoder().encode(built.text).byteLength,
    skillEntryBytes,
    pinGroupCount: pins.size,
    repeatedPinOccurrenceCount,
    repeatedPinBytesBeyondFirst,
    repeatedIdenticalRowBytes,
    repeatedMetadataVariantBytes,
    groups: [...pins.values()].map(
      ({
        repo,
        path,
        commit,
        occurrenceCount,
        repeatedBytesBeyondFirst: repeatedBytes,
        repeatedIdenticalRowBytes: identicalBytes,
        repeatedMetadataVariantBytes: variantBytes,
      }) => ({
        repo,
        path,
        commit,
        occurrenceCount,
        repeatedBytesBeyondFirst: repeatedBytes,
        repeatedIdenticalRowBytes: identicalBytes,
        repeatedMetadataVariantBytes: variantBytes,
      }),
    ),
  };
}
