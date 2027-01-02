import type { Belt, BeltItem } from "./belt-reader.ts";
import { readBelt } from "./belt-reader.ts";
import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";

export type LibraryMember =
  | {
      kind: "skill";
      repo: string;
      path: string;
      name: string;
      commit: string;
    }
  | {
      kind: "tool";
      server: string;
      name: string;
      fingerprint: string;
    };

export type ServerOrigin =
  | { kind: "package"; value: string }
  | { kind: "url"; value: string }
  | { kind: "local-only" };
export type ServerOriginChange = {
  server: string;
  from: ServerOrigin;
  to: ServerOrigin;
  tools: string[];
};

type SkillChange = {
  repo: string;
  path: string;
  name: string;
  from: string;
  to: string;
};
type ToolChange = {
  server: string;
  name: string;
  from: string;
  to: string;
};

export type OptionalValueChange<T> =
  | { readonly status: "added"; readonly to: T }
  | { readonly status: "removed"; readonly from: T }
  | { readonly status: "changed"; readonly from: T; readonly to: T };

export type BeltMetadataChange =
  | {
      readonly field: "description" | "license" | "category";
      readonly change: OptionalValueChange<string>;
    }
  | {
      readonly field: "tasks";
      readonly change: OptionalValueChange<readonly string[]>;
    };

export type SkillMetadataChange = {
  readonly repo: string;
  readonly path: string;
  readonly name: string;
  readonly changedName?: { readonly from: string; readonly to: string };
  readonly foundOn?: OptionalValueChange<readonly string[]>;
};

export type LibraryMetadataChanges = {
  readonly belt: readonly BeltMetadataChange[];
  readonly skills: readonly SkillMetadataChange[];
};

type ParsedBelt =
  { ok: true; belt: Belt } | { ok: false; problems: readonly unknown[] };
export type LibraryReplacementReview =
  | {
      status: "invalid";
      which: "stored" | "proposed";
      problems: readonly unknown[];
    }
  | {
      status: "different-entry";
      oldName: string;
      proposedName: string;
      oldOrigin: BeltOrigin;
      proposedOrigin: BeltOrigin;
      oldVersion: string;
      proposedVersion: string;
    }
  | {
      status: "different-origin";
      name: string;
      oldOrigin: BeltOrigin;
      proposedOrigin: BeltOrigin;
      oldVersion: string;
      proposedVersion: string;
    }
  | {
      status: "preview";
      name: string;
      origin: BeltOrigin;
      oldVersion: string;
      proposedVersion: string;
      formattingOnly: boolean;
      changedSkills: SkillChange[];
      changedTools: ToolChange[];
      changedServerOrigins: ServerOriginChange[];
      changedMetadata: LibraryMetadataChanges;
      added: LibraryMember[];
      removed: LibraryMember[];
    };

function parse(text: string, origin: BeltOrigin): ParsedBelt {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function skillKey(item: Extract<BeltItem, { kind: "skill" }>): string {
  return JSON.stringify([item.repo, item.path]);
}

function toolKey(server: string, name: string): string {
  return JSON.stringify([server, name]);
}

function memberKey(member: LibraryMember): string {
  return member.kind === "skill"
    ? JSON.stringify(["skill", member.repo, member.path])
    : JSON.stringify(["tool", member.server, member.name]);
}

function members(belt: Belt): LibraryMember[] {
  const result: LibraryMember[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      result.push({
        kind: "skill",
        repo: item.repo,
        path: item.path,
        name: item.name,
        commit: item.commit,
      });
    } else {
      for (const tool of item.tools) {
        result.push({
          kind: "tool",
          server: item.server,
          name: tool.name,
          fingerprint: tool.fingerprint,
        });
      }
    }
  }
  return result;
}

function semanticValue(belt: Belt): unknown {
  const items = belt.items.map((item) => {
    if (item.kind === "skill") return item;
    return {
      ...item,
      tools: [...item.tools].sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
  items.sort((a, b) => {
    const aKey =
      a.kind === "skill" ? `skill:${skillKey(a)}` : `tool:${a.server}`;
    const bKey =
      b.kind === "skill" ? `skill:${skillKey(b)}` : `tool:${b.server}`;
    return aKey.localeCompare(bKey);
  });
  return { ...belt, items };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function optionalStringChange(
  from: string | undefined,
  to: string | undefined,
): OptionalValueChange<string> | undefined {
  if (from === to) return undefined;
  if (from === undefined) return Object.freeze({ status: "added", to: to! });
  if (to === undefined) return Object.freeze({ status: "removed", from });
  return Object.freeze({ status: "changed", from, to });
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function optionalStringArrayChange(
  from: readonly string[] | undefined,
  to: readonly string[] | undefined,
): OptionalValueChange<readonly string[]> | undefined {
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined) {
    return Object.freeze({ status: "added", to: Object.freeze([...to!]) });
  }
  if (to === undefined) {
    return Object.freeze({ status: "removed", from: Object.freeze([...from]) });
  }
  if (sameStringArray(from, to)) return undefined;
  return Object.freeze({
    status: "changed",
    from: Object.freeze([...from]),
    to: Object.freeze([...to]),
  });
}

function skillItems(
  belt: Belt,
): Map<string, Extract<BeltItem, { kind: "skill" }>> {
  const result = new Map<string, Extract<BeltItem, { kind: "skill" }>>();
  for (const item of belt.items) {
    if (item.kind === "skill") result.set(skillKey(item), item);
  }
  return result;
}

function metadataChanges(
  oldBelt: Belt,
  nextBelt: Belt,
): LibraryMetadataChanges {
  const belt: BeltMetadataChange[] = [];
  for (const field of ["description", "license", "category"] as const) {
    const change = optionalStringChange(oldBelt[field], nextBelt[field]);
    if (change) belt.push(Object.freeze({ field, change }));
  }
  const tasksChange = optionalStringArrayChange(oldBelt.tasks, nextBelt.tasks);
  if (tasksChange) {
    belt.push(Object.freeze({ field: "tasks", change: tasksChange }));
  }

  const skills: SkillMetadataChange[] = [];
  const oldSkills = skillItems(oldBelt);
  const nextSkills = skillItems(nextBelt);
  for (const [key, previous] of oldSkills) {
    const next = nextSkills.get(key);
    if (!next) continue;
    const foundOn = optionalStringArrayChange(previous.found_on, next.found_on);
    const nameChanged = previous.name !== next.name;
    if (!foundOn && !nameChanged) continue;
    const entry: {
      repo: string;
      path: string;
      name: string;
      changedName?: { readonly from: string; readonly to: string };
      foundOn?: OptionalValueChange<readonly string[]>;
    } = {
      repo: previous.repo,
      path: previous.path,
      name: next.name,
    };
    if (nameChanged) {
      entry.changedName = Object.freeze({ from: previous.name, to: next.name });
    }
    if (foundOn) entry.foundOn = foundOn;
    skills.push(Object.freeze(entry));
  }
  skills.sort(
    (a, b) =>
      compareCodeUnits(a.repo, b.repo) || compareCodeUnits(a.path, b.path),
  );

  return Object.freeze({
    belt: Object.freeze(belt),
    skills: Object.freeze(skills),
  });
}

function serverOrigin(item: Extract<BeltItem, { kind: "tool" }>): ServerOrigin {
  if (item.package !== undefined) {
    return { kind: "package", value: item.package };
  }
  if (item.url !== undefined) {
    return { kind: "url", value: item.url };
  }
  return { kind: "local-only" };
}

function sameServerOrigin(a: ServerOrigin, b: ServerOrigin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "local-only" || b.kind === "local-only") return true;
  return a.value === b.value;
}

function toolServers(
  belt: Belt,
): Map<string, Extract<BeltItem, { kind: "tool" }>> {
  const result = new Map<string, Extract<BeltItem, { kind: "tool" }>>();
  for (const item of belt.items) {
    if (item.kind === "tool") result.set(item.server, item);
  }
  return result;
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

/** Compare a stored library entry with validated proposal text without writing. */
export function reviewLibraryReplacement(
  entry: LibraryEntry,
  proposedText: string,
  proposedOrigin: BeltOrigin,
): LibraryReplacementReview {
  const old = parse(entry.text, entry.origin);
  if (!old.ok)
    return { status: "invalid", which: "stored", problems: old.problems };
  const proposed = parse(proposedText, proposedOrigin);
  if (!proposed.ok)
    return {
      status: "invalid",
      which: "proposed",
      problems: proposed.problems,
    };

  const common = {
    oldVersion: old.belt.version,
    proposedVersion: proposed.belt.version,
  };
  if (old.belt.name !== proposed.belt.name) {
    return {
      status: "different-entry",
      oldName: old.belt.name,
      proposedName: proposed.belt.name,
      oldOrigin: entry.origin,
      proposedOrigin,
      ...common,
    };
  }
  if (entry.origin !== proposedOrigin) {
    return {
      status: "different-origin",
      name: old.belt.name,
      oldOrigin: entry.origin,
      proposedOrigin,
      ...common,
    };
  }

  const oldMembers = members(old.belt);
  const proposedMembers = members(proposed.belt);
  const oldSkills = new Map(
    oldMembers
      .filter((member) => member.kind === "skill")
      .map((member) => [memberKey(member), member]),
  );
  const nextSkills = new Map(
    proposedMembers
      .filter((member) => member.kind === "skill")
      .map((member) => [memberKey(member), member]),
  );
  const oldTools = new Map(
    oldMembers
      .filter((member) => member.kind === "tool")
      .map((member) => [memberKey(member), member]),
  );
  const nextTools = new Map(
    proposedMembers
      .filter((member) => member.kind === "tool")
      .map((member) => [memberKey(member), member]),
  );
  const oldMemberKeys = new Set(oldMembers.map(memberKey));
  const proposedMemberKeys = new Set(proposedMembers.map(memberKey));

  const changedSkills: SkillChange[] = [];
  const changedTools: ToolChange[] = [];
  const changedServerOrigins: ServerOriginChange[] = [];
  const oldServers = toolServers(old.belt);
  const nextServers = toolServers(proposed.belt);
  for (const [server, previous] of oldServers) {
    const next = nextServers.get(server);
    if (!next) continue;
    const from = serverOrigin(previous);
    const to = serverOrigin(next);
    if (sameServerOrigin(from, to)) continue;
    const nextToolNames = new Set(next.tools.map((tool) => tool.name));
    const retainedTools = [
      ...new Set(
        previous.tools
          .map((tool) => tool.name)
          .filter((name) => nextToolNames.has(name)),
      ),
    ].sort();
    changedServerOrigins.push({ server, from, to, tools: retainedTools });
  }
  changedServerOrigins.sort((a, b) =>
    a.server < b.server ? -1 : a.server > b.server ? 1 : 0,
  );
  for (const [key, previous] of oldSkills) {
    const next = nextSkills.get(key);
    if (
      next?.kind === "skill" &&
      previous.kind === "skill" &&
      previous.commit !== next.commit
    ) {
      changedSkills.push({
        repo: previous.repo,
        path: previous.path,
        name: next.name,
        from: previous.commit,
        to: next.commit,
      });
    }
  }
  for (const [key, previous] of oldTools) {
    const next = nextTools.get(key);
    if (
      next?.kind === "tool" &&
      previous.kind === "tool" &&
      previous.fingerprint !== next.fingerprint
    ) {
      changedTools.push({
        server: previous.server,
        name: previous.name,
        from: previous.fingerprint,
        to: next.fingerprint,
      });
    }
  }
  const added = proposedMembers.filter(
    (member) => !oldMemberKeys.has(memberKey(member)),
  );
  const removed = oldMembers.filter(
    (member) => !proposedMemberKeys.has(memberKey(member)),
  );
  const changedMetadata = metadataChanges(old.belt, proposed.belt);
  const hasMemberChanges =
    changedSkills.length + changedTools.length + added.length + removed.length >
    0;
  const hasMetadataChanges =
    changedMetadata.belt.length + changedMetadata.skills.length > 0;

  return {
    status: "preview",
    name: old.belt.name,
    origin: entry.origin,
    ...common,
    formattingOnly:
      entry.text !== proposedText &&
      old.belt.version === proposed.belt.version &&
      !hasMemberChanges &&
      changedServerOrigins.length === 0 &&
      !hasMetadataChanges &&
      stableJson(semanticValue(old.belt)) ===
        stableJson(semanticValue(proposed.belt)),
    changedSkills,
    changedTools,
    changedServerOrigins,
    changedMetadata,
    added,
    removed,
  };
}
