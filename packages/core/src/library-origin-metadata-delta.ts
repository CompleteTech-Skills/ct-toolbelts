import type { LibraryEntry } from "./belt-library.ts";
import { readBelt, type Belt, type SkillItem } from "./belt-reader.ts";

export type LibraryMetadataDeltaKind =
  "added" | "removed" | "changed" | "reordered";

export type LibraryMetadataDelta = {
  field: string;
  kind: LibraryMetadataDeltaKind;
  savedPresent: boolean;
  importedPresent: boolean;
  saved?: unknown;
  imported?: unknown;
  added?: string[];
  removed?: string[];
};

export type LibraryOriginMetadataDelta =
  | {
      status: "unreadable";
      saved: LibraryEntry;
      imported: LibraryEntry;
      readable: { saved: boolean; imported: boolean };
      problems: { saved: string[]; imported: string[] };
      differences: [];
      ambiguousSkills: [];
    }
  | {
      status: "same" | "different" | "ambiguous";
      saved: LibraryEntry;
      imported: LibraryEntry;
      readable: { saved: true; imported: true };
      problems: { saved: []; imported: [] };
      differences: LibraryMetadataDelta[];
      ambiguousSkills: string[];
    };

function stable(values: readonly string[]): string {
  return JSON.stringify(values);
}

function skillKey(item: SkillItem): string {
  return JSON.stringify([item.repo, item.path, item.commit]);
}

function addScalarDelta(
  differences: LibraryMetadataDelta[],
  field: string,
  saved: string | undefined,
  imported: string | undefined,
): void {
  if (saved === imported) return;
  differences.push({
    field,
    kind:
      saved === undefined
        ? "added"
        : imported === undefined
          ? "removed"
          : "changed",
    savedPresent: saved !== undefined,
    importedPresent: imported !== undefined,
    ...(saved !== undefined ? { saved } : {}),
    ...(imported !== undefined ? { imported } : {}),
  });
}

function addListDelta(
  differences: LibraryMetadataDelta[],
  field: string,
  saved: readonly string[] | undefined,
  imported: readonly string[] | undefined,
): void {
  if (saved === undefined && imported === undefined) return;
  const savedValues = saved ?? [];
  const importedValues = imported ?? [];
  const savedPresent = saved !== undefined;
  const importedPresent = imported !== undefined;
  if (savedPresent !== importedPresent) {
    differences.push({
      field,
      kind: importedPresent ? "added" : "removed",
      savedPresent,
      importedPresent,
      ...(savedPresent ? { saved: [...savedValues] } : {}),
      ...(importedPresent ? { imported: [...importedValues] } : {}),
      added: importedPresent ? [...importedValues] : [],
      removed: savedPresent ? [...savedValues] : [],
    });
    return;
  }
  if (stable(savedValues) === stable(importedValues)) return;
  const savedSet = new Set(savedValues);
  const importedSet = new Set(importedValues);
  const added = importedValues.filter((value) => !savedSet.has(value));
  const removed = savedValues.filter((value) => !importedSet.has(value));
  const sameMembers = added.length === 0 && removed.length === 0;
  differences.push({
    field,
    kind: sameMembers ? "reordered" : "changed",
    savedPresent,
    importedPresent,
    saved: [...savedValues],
    imported: [...importedValues],
    added,
    removed,
  });
}

function indexSkills(items: readonly SkillItem[]) {
  const grouped = new Map<string, SkillItem[]>();
  for (const item of items) {
    const key = skillKey(item);
    const group = grouped.get(key) ?? [];
    group.push(item);
    grouped.set(key, group);
  }
  return grouped;
}

function compareBelts(saved: Belt, imported: Belt) {
  const differences: LibraryMetadataDelta[] = [];
  for (const field of ["description", "license", "category"] as const) {
    addScalarDelta(differences, field, saved[field], imported[field]);
  }
  addListDelta(differences, "tasks", saved.tasks, imported.tasks);

  const savedSkills = saved.items.filter(
    (item): item is SkillItem => item.kind === "skill",
  );
  const importedSkills = imported.items.filter(
    (item): item is SkillItem => item.kind === "skill",
  );
  const savedByKey = indexSkills(savedSkills);
  const importedByKey = indexSkills(importedSkills);
  const savedByLocation = new Map<string, SkillItem[]>();
  const importedByLocation = new Map<string, SkillItem[]>();
  for (const [items, groups] of [
    [savedSkills, savedByLocation],
    [importedSkills, importedByLocation],
  ] as const) {
    for (const item of items) {
      const location = JSON.stringify([item.repo, item.path]);
      const group = groups.get(location) ?? [];
      group.push(item);
      groups.set(location, group);
    }
  }
  const ambiguousSkills: string[] = [];
  for (const [location, before] of savedByLocation) {
    const after = importedByLocation.get(location) ?? [];
    if (
      before.length === 1 &&
      after.length === 1 &&
      before[0]!.commit !== after[0]!.commit
    ) {
      ambiguousSkills.push(location);
    }
  }
  ambiguousSkills.sort();

  const savedOrder = savedSkills
    .map(skillKey)
    .filter((key) => importedByKey.has(key));
  const importedOrder = importedSkills
    .map(skillKey)
    .filter((key) => savedByKey.has(key));
  if (stable(savedOrder) !== stable(importedOrder)) {
    differences.push({
      field: "skills.order",
      kind: "reordered",
      savedPresent: true,
      importedPresent: true,
      saved: savedOrder,
      imported: importedOrder,
    });
  }

  const allKeys = new Set([...savedByKey.keys(), ...importedByKey.keys()]);
  for (const key of [...allKeys].sort()) {
    const before = savedByKey.get(key) ?? [];
    const after = importedByKey.get(key) ?? [];
    if (before.length > 1 || after.length > 1) continue;
    const candidate = before[0] ?? after[0];
    const location =
      candidate && JSON.stringify([candidate.repo, candidate.path]);
    if (location && ambiguousSkills.includes(location)) continue;
    const field = `skills[${key}]`;
    if (before.length === 0) {
      differences.push({
        field,
        kind: "added",
        savedPresent: false,
        importedPresent: true,
        imported: after[0],
      });
      continue;
    }
    if (after.length === 0) {
      differences.push({
        field,
        kind: "removed",
        savedPresent: true,
        importedPresent: false,
        saved: before[0],
      });
      continue;
    }
    addScalarDelta(
      differences,
      `${field}.name`,
      before[0]!.name,
      after[0]!.name,
    );
    addListDelta(
      differences,
      `${field}.found_on`,
      before[0]!.found_on,
      after[0]!.found_on,
    );
  }
  return { differences, ambiguousSkills };
}

/** Compare supplied saved/imported snapshots by parsed belt metadata, without writing. */
export function compareLibraryOriginMetadataDelta(
  saved: LibraryEntry,
  imported: LibraryEntry,
): LibraryOriginMetadataDelta {
  const savedRead = readBelt(saved.text, "local");
  const importedRead = readBelt(imported.text, "portable");
  if (!savedRead.ok || !importedRead.ok) {
    return {
      status: "unreadable",
      saved,
      imported,
      readable: { saved: savedRead.ok, imported: importedRead.ok },
      problems: {
        saved: savedRead.ok
          ? []
          : savedRead.problems.map((problem) => problem.message),
        imported: importedRead.ok
          ? []
          : importedRead.problems.map((problem) => problem.message),
      },
      differences: [],
      ambiguousSkills: [],
    };
  }
  const { differences, ambiguousSkills } = compareBelts(
    savedRead.belt,
    importedRead.belt,
  );
  return {
    status:
      ambiguousSkills.length > 0
        ? "ambiguous"
        : differences.length === 0
          ? "same"
          : "different",
    saved,
    imported,
    readable: { saved: true, imported: true },
    problems: { saved: [], imported: [] },
    differences,
    ambiguousSkills,
  };
}
