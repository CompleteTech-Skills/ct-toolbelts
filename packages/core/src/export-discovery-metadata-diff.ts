export type ExportDiscoveryBelt = {
  readonly items: readonly {
    readonly kind: string;
    readonly [field: string]: unknown;
  }[];
  readonly tasks?: readonly string[];
  readonly category?: string;
  readonly license?: string;
};

export type ExportDiscoveryDifference = {
  field: "tasks" | "category" | "license" | "found_on";
  kind: "added" | "removed" | "changed" | "reordered";
  selectedPresent?: boolean;
  proposedPresent?: boolean;
  selectedPosition?: number;
  proposedPosition?: number;
  selected?: unknown;
  proposed?: unknown;
  added?: string[];
  removed?: string[];
};

export type AmbiguousExportPin = {
  repo: string;
  path: string;
  commit: string;
  selectedPositions: number[];
  proposedPositions: number[];
};

export type ExportDiscoveryMetadataDiff = {
  differences: ExportDiscoveryDifference[];
  ambiguousPins: AmbiguousExportPin[];
};

type SkillOccurrence = {
  repo: string;
  path: string;
  commit: string;
  position: number;
  foundOn: readonly string[] | undefined;
};

function pinKey(skill: Pick<SkillOccurrence, "repo" | "path" | "commit">) {
  return JSON.stringify([skill.repo, skill.path, skill.commit]);
}

function listDelta(
  selected: readonly string[],
  proposed: readonly string[],
): { added: string[]; removed: string[] } {
  const selectedSet = new Set(selected);
  const proposedSet = new Set(proposed);
  return {
    added: proposed.filter((site) => !selectedSet.has(site)),
    removed: selected.filter((site) => !proposedSet.has(site)),
  };
}

function compareOptionalList(
  field: "tasks",
  selected: readonly string[] | undefined,
  proposed: readonly string[] | undefined,
): ExportDiscoveryDifference | undefined {
  if (selected === undefined && proposed === undefined) return undefined;
  const selectedValues = selected ?? [];
  const proposedValues = proposed ?? [];
  const selectedPresent = selected !== undefined;
  const proposedPresent = proposed !== undefined;
  const delta = listDelta(selectedValues, proposedValues);
  if (
    selectedPresent === proposedPresent &&
    delta.added.length === 0 &&
    delta.removed.length === 0 &&
    selectedValues.length === proposedValues.length
  ) {
    if (
      selectedValues.every((value, index) => value === proposedValues[index])
    ) {
      return undefined;
    }
    return {
      field,
      kind: "reordered",
      selectedPresent,
      proposedPresent,
      selected: [...selectedValues],
      proposed: [...proposedValues],
    };
  }
  return {
    field,
    kind:
      selectedPresent !== proposedPresent
        ? proposedPresent
          ? "added"
          : "removed"
        : "changed",
    selectedPresent,
    proposedPresent,
    ...(selectedPresent ? { selected: [...selectedValues] } : {}),
    ...(proposedPresent ? { proposed: [...proposedValues] } : {}),
    ...delta,
  };
}

function compareOptionalScalar(
  field: "category" | "license",
  selected: string | undefined,
  proposed: string | undefined,
): ExportDiscoveryDifference | undefined {
  if (selected === proposed) return undefined;
  return {
    field,
    kind:
      selected === undefined
        ? "added"
        : proposed === undefined
          ? "removed"
          : "changed",
    selectedPresent: selected !== undefined,
    proposedPresent: proposed !== undefined,
    ...(selected !== undefined ? { selected } : {}),
    ...(proposed !== undefined ? { proposed } : {}),
  };
}

function collectSkills(belt: ExportDiscoveryBelt): SkillOccurrence[] {
  const skills: SkillOccurrence[] = [];
  belt.items.forEach((item, position) => {
    if (item.kind !== "skill") return;
    if (
      typeof item.repo !== "string" ||
      typeof item.path !== "string" ||
      typeof item.commit !== "string"
    ) {
      return;
    }
    skills.push({
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      position,
      foundOn: Array.isArray(item.found_on)
        ? (item.found_on as string[])
        : undefined,
    });
  });
  return skills;
}

function compareFoundOn(
  selected: SkillOccurrence,
  proposed: SkillOccurrence,
): ExportDiscoveryDifference | undefined {
  const selectedValues = selected.foundOn ?? [];
  const proposedValues = proposed.foundOn ?? [];
  const delta = listDelta(selectedValues, proposedValues);
  const sameMembers = delta.added.length === 0 && delta.removed.length === 0;

  if (sameMembers) {
    if (
      selectedValues.length === proposedValues.length &&
      selectedValues.every((value, index) => value === proposedValues[index])
    ) {
      return undefined;
    }
    return {
      field: "found_on",
      kind: "reordered",
      selectedPosition: selected.position,
      proposedPosition: proposed.position,
      selected: [...selectedValues],
      proposed: [...proposedValues],
    };
  }

  return {
    field: "found_on",
    kind: "changed",
    selectedPosition: selected.position,
    proposedPosition: proposed.position,
    selected: [...selectedValues],
    proposed: [...proposedValues],
    ...delta,
  };
}

/** Compare public discovery metadata in two already parsed belt snapshots. */
export function diffExportDiscoveryMetadata(
  selected: ExportDiscoveryBelt,
  proposed: ExportDiscoveryBelt,
): ExportDiscoveryMetadataDiff {
  const differences: ExportDiscoveryDifference[] = [];
  const tasks = compareOptionalList("tasks", selected.tasks, proposed.tasks);
  if (tasks) differences.push(tasks);
  for (const field of ["category", "license"] as const) {
    const difference = compareOptionalScalar(
      field,
      selected[field],
      proposed[field],
    );
    if (difference) differences.push(difference);
  }

  const selectedGroups = new Map<string, SkillOccurrence[]>();
  const proposedGroups = new Map<string, SkillOccurrence[]>();
  for (const [skills, groups] of [
    [collectSkills(selected), selectedGroups],
    [collectSkills(proposed), proposedGroups],
  ] as const) {
    for (const skill of skills) {
      const key = pinKey(skill);
      const group = groups.get(key) ?? [];
      group.push(skill);
      groups.set(key, group);
    }
  }

  const ambiguousPins: AmbiguousExportPin[] = [];
  const allPinKeys = [
    ...new Set([...selectedGroups.keys(), ...proposedGroups.keys()]),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  for (const key of allPinKeys) {
    const before = selectedGroups.get(key) ?? [];
    const after = proposedGroups.get(key) ?? [];
    if (before.length > 1 || after.length > 1) {
      const pin = before[0] ?? after[0]!;
      ambiguousPins.push({
        repo: pin.repo,
        path: pin.path,
        commit: pin.commit,
        selectedPositions: before.map((skill) => skill.position),
        proposedPositions: after.map((skill) => skill.position),
      });
      continue;
    }
    if (before.length === 1 && after.length === 1) {
      const difference = compareFoundOn(before[0]!, after[0]!);
      if (difference) differences.push(difference);
    }
  }

  return { differences, ambiguousPins };
}
