import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey, type UnloadPlan } from "./unload-plan.ts";

export type RetentionStatus =
  "still-loaded" | "removed-retained" | "fully-released";

export type RetainedContextEntry = {
  key: string;
  name: string;
  kind: "skill" | "tool";
  tokens: number;
};

export type BeltMemberOutcome = {
  key: string;
  name: string;
  kind: "skill" | "tool";
  status: RetentionStatus;
  remainingOwners: string[];
  inContext: boolean;
  tokens: number;
};

export type UnloadRetentionByOwnerReport = {
  belt: string;
  members: BeltMemberOutcome[];
  stillLoaded: BeltMemberOutcome[];
  newlyRetained: BeltMemberOutcome[];
  fullyReleased: BeltMemberOutcome[];
  earlierRetained: RetainedContextEntry[];
  survivingLoadGroups: string[];
  newlyRetainedTokens: number;
  earlierRetainedTokens: number;
  message: string;
};

const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const displayName = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

const formatTokens = (tokens: number): string =>
  `${tokens} ${tokens === 1 ? "token" : "tokens"}`;

const cloneOutcome = (outcome: BeltMemberOutcome): BeltMemberOutcome => ({
  ...outcome,
  remainingOwners: [...outcome.remainingOwners],
});

/**
 * Pure report explaining what happens to each member of one unloaded belt,
 * using the supplied before-state and an existing unload plan.
 *
 * Does not modify the unload operation or offer to release retained text.
 */
export function explainUnloadRetentionByOwner(
  beforeState: SessionState,
  beltName: string,
  plan: UnloadPlan,
): UnloadRetentionByOwnerReport {
  if (!Object.hasOwn(beforeState.loads, beltName)) {
    throw new Error(`Belt "${beltName}" is not loaded in the before-state.`);
  }
  if (Object.hasOwn(plan.loads, beltName)) {
    throw new Error(`Unload plan still contains belt "${beltName}".`);
  }

  const beforeLoadedKeys = new Set<string>();
  for (const items of Object.values(beforeState.loads)) {
    for (const item of items) {
      beforeLoadedKeys.add(itemKey(item));
    }
  }

  const ownersByKey = new Map<string, string[]>();
  for (const [loadName, items] of Object.entries(plan.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      let owners = ownersByKey.get(key);
      if (!owners) {
        owners = [];
        ownersByKey.set(key, owners);
      }
      if (!owners.includes(loadName)) {
        owners.push(loadName);
      }
    }
  }
  for (const owners of ownersByKey.values()) {
    owners.sort(comparePlain);
  }

  const removedKeys = new Set(plan.removed.map(itemKey));
  const staysInContextKeys = new Set(
    plan.staysInContext.map((entry) => `${entry.kind}:${entry.name}`),
  );

  const uniqueMembers = new Map<string, LoadedItem>();
  for (const item of beforeState.loads[beltName]!) {
    const key = itemKey(item);
    if (!uniqueMembers.has(key)) {
      uniqueMembers.set(key, item);
    }
  }

  const members: BeltMemberOutcome[] = [];
  for (const key of [...uniqueMembers.keys()].sort(comparePlain)) {
    const item = uniqueMembers.get(key)!;
    const remainingOwners = [...(ownersByKey.get(key) ?? [])];
    const inContext = Object.hasOwn(beforeState.inContext, key);
    const tokens = inContext ? beforeState.inContext[key]!.tokens : 0;

    let status: RetentionStatus;
    if (remainingOwners.length > 0) {
      if (removedKeys.has(key)) {
        throw new Error(
          `Unload plan is inconsistent: "${displayName(item)}" is marked removed but still owned by ${remainingOwners.join(", ")}.`,
        );
      }
      status = "still-loaded";
    } else {
      if (!removedKeys.has(key)) {
        throw new Error(
          `Unload plan is inconsistent: "${displayName(item)}" has no surviving owner but is missing from removed.`,
        );
      }
      if (inContext !== staysInContextKeys.has(key)) {
        throw new Error(
          `Unload plan is inconsistent: retention state for "${displayName(item)}" does not match before-state context.`,
        );
      }
      status = inContext ? "removed-retained" : "fully-released";
    }

    members.push({
      key,
      name: displayName(item),
      kind: item.kind,
      status,
      remainingOwners,
      inContext,
      tokens,
    });
  }

  const stillLoaded = members
    .filter((member) => member.status === "still-loaded")
    .map(cloneOutcome);
  const newlyRetained = members
    .filter((member) => member.status === "removed-retained")
    .map(cloneOutcome);
  const fullyReleased = members
    .filter((member) => member.status === "fully-released")
    .map(cloneOutcome);

  const earlierRetained: RetainedContextEntry[] = Object.entries(
    beforeState.inContext,
  )
    .filter(([key]) => !beforeLoadedKeys.has(key))
    .sort(([a], [b]) => comparePlain(a, b))
    .map(([key, entry]) => ({
      key,
      name: entry.name,
      kind: entry.kind,
      tokens: entry.tokens,
    }));

  const survivingLoadGroups = Object.keys(plan.loads).sort(comparePlain);
  const newlyRetainedTokens = newlyRetained.reduce(
    (sum, member) => sum + member.tokens,
    0,
  );
  const earlierRetainedTokens = earlierRetained.reduce(
    (sum, entry) => sum + entry.tokens,
    0,
  );

  const parts: string[] = [];
  if (members.length === 0) {
    parts.push(`Unloaded ${beltName} (no members).`);
  } else {
    parts.push(`Unloaded ${beltName}.`);
  }
  if (stillLoaded.length > 0) {
    const list = stillLoaded
      .map((member) => `${member.name} (${member.remainingOwners.join(", ")})`)
      .join(", ");
    parts.push(`Still loaded through another owner: ${list}.`);
  }
  if (newlyRetained.length > 0) {
    const list = newlyRetained
      .map((member) => `${member.name} (${formatTokens(member.tokens)})`)
      .join(", ");
    parts.push(`Removed but still taking context: ${list}.`);
  }
  if (fullyReleased.length > 0) {
    const list = fullyReleased.map((member) => member.name).join(", ");
    parts.push(`Fully released: ${list}.`);
  }
  if (earlierRetained.length > 0) {
    const list = earlierRetained
      .map((entry) => `${entry.name} (${formatTokens(entry.tokens)})`)
      .join(", ");
    parts.push(`Retained from earlier unloads: ${list}.`);
  }

  return {
    belt: beltName,
    members,
    stillLoaded,
    newlyRetained,
    fullyReleased,
    earlierRetained,
    survivingLoadGroups,
    newlyRetainedTokens,
    earlierRetainedTokens,
    message: parts.join(" "),
  };
}
