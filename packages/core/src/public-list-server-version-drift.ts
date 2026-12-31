// Compares two successful buildBeltList outputs by belt file and tool server
// to explain origin and tool fingerprint changes across regenerated public lists.
// Pure in-memory comparison: never resolves addresses and leaves list bytes,
// freshness checks, and publication unchanged.

import type { BeltList, BeltListResult } from "./belt-list.ts";
import type { BeltTool, ToolServerItem } from "./belt-reader.ts";

export type ToolServerPackageOrigin = {
  kind: "package";
  raw: string;
  scheme: string;
  packageName: string;
  scope: string | null;
  version: string | null;
};

export type ToolServerUrlOrigin = {
  kind: "url";
  raw: string;
  url: string;
};

export type ToolServerOrigin = ToolServerPackageOrigin | ToolServerUrlOrigin;

export type ToolFingerprintStatus =
  "unchanged" | "changed" | "added" | "removed";

export type ToolFingerprintChange = {
  name: string;
  status: ToolFingerprintStatus;
  previousFingerprint?: string;
  currentFingerprint?: string;
};

export type ServerOriginDriftKind =
  | "package-version-changed"
  | "package-replaced"
  | "address-changed"
  | "server-added"
  | "server-removed"
  | "tools-changed";

export type ServerVersionDriftChange = {
  file: string;
  server: string;
  kind: ServerOriginDriftKind;
  previousOrigin: ToolServerOrigin | null;
  currentOrigin: ToolServerOrigin | null;
  fingerprintSummary: ToolFingerprintStatus;
  tools: ToolFingerprintChange[];
  affectedTools: string[];
};

export type ServerAffectedFilesSummary = {
  server: string;
  affectedFiles: string[];
  changeCount: number;
};

export type PublicListServerVersionDrift = {
  status: "unchanged" | "changed";
  changes: ServerVersionDriftChange[];
  packageVersionChanges: ServerVersionDriftChange[];
  packageReplacements: ServerVersionDriftChange[];
  addressChanges: ServerVersionDriftChange[];
  addedServers: ServerVersionDriftChange[];
  removedServers: ServerVersionDriftChange[];
  toolOnlyChanges: ServerVersionDriftChange[];
  byServer: ServerAffectedFilesSummary[];
};

type NormalizedServerEntry = {
  server: string;
  origin: ToolServerOrigin;
  originKey: string;
  tools: BeltTool[];
  exactKey: string;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertSuccessfulBeltList(
  result: BeltListResult,
  label: string,
): BeltList {
  if (result === null || typeof result !== "object") {
    throw new TypeError(`${label} must be a successful buildBeltList result.`);
  }
  if (!result.ok) {
    const detail = Array.isArray(result.problems)
      ? result.problems
          .map((problem) => `${problem.file}: ${problem.message}`)
          .join("; ")
      : "unknown build failure";
    throw new TypeError(
      `${label} must be a successful buildBeltList result (${detail}).`,
    );
  }
  const list = result.list;
  if (
    list === null ||
    typeof list !== "object" ||
    list.list_version !== 1 ||
    !Array.isArray(list.belts)
  ) {
    throw new TypeError(
      `${label} does not contain a valid version 1 belt list.`,
    );
  }
  return list;
}

function parsePackageOrigin(raw: string): ToolServerPackageOrigin {
  const atIndex = raw.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === raw.length - 1) {
    return {
      kind: "package",
      raw,
      scheme: "unknown",
      packageName: raw,
      scope: null,
      version: null,
    };
  }
  const packageName = raw.slice(0, atIndex);
  const version = raw.slice(atIndex + 1);
  const colonIndex = packageName.indexOf(":");
  const scheme = colonIndex > 0 ? packageName.slice(0, colonIndex) : "unknown";
  const nameWithoutScheme =
    colonIndex > 0 ? packageName.slice(colonIndex + 1) : packageName;
  const slashIndex = nameWithoutScheme.indexOf("/");
  const scope =
    scheme === "npm" && nameWithoutScheme.startsWith("@") && slashIndex > 1
      ? nameWithoutScheme.slice(0, slashIndex)
      : null;
  return {
    kind: "package",
    raw,
    scheme,
    packageName,
    scope,
    version,
  };
}

function parseOrigin(item: ToolServerItem): ToolServerOrigin {
  if (item.package !== undefined) {
    return parsePackageOrigin(item.package);
  }
  const url = item.url ?? "";
  return {
    kind: "url",
    raw: url,
    url,
  };
}

function originKey(origin: ToolServerOrigin): string {
  return JSON.stringify([origin.kind, origin.raw]);
}

function sortedTools(tools: readonly BeltTool[]): BeltTool[] {
  return tools
    .map((tool) => ({ name: tool.name, fingerprint: tool.fingerprint }))
    .sort(
      (a, b) =>
        compareCodeUnits(a.name, b.name) ||
        compareCodeUnits(a.fingerprint, b.fingerprint),
    );
}

function normalizeServerItem(item: ToolServerItem): NormalizedServerEntry {
  const origin = parseOrigin(item);
  const key = originKey(origin);
  const tools = sortedTools(item.tools);
  const exactKey = JSON.stringify([
    key,
    tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
  return {
    server: item.server,
    origin,
    originKey: key,
    tools,
    exactKey,
  };
}

function collectServersByFile(
  list: BeltList,
): Map<string, Map<string, NormalizedServerEntry[]>> {
  const byFile = new Map<string, Map<string, NormalizedServerEntry[]>>();
  for (const entry of list.belts) {
    let byServer = byFile.get(entry.file);
    if (byServer === undefined) {
      byServer = new Map<string, NormalizedServerEntry[]>();
      byFile.set(entry.file, byServer);
    }
    for (const item of entry.belt.items) {
      if (item.kind !== "tool") continue;
      let entries = byServer.get(item.server);
      if (entries === undefined) {
        entries = [];
        byServer.set(item.server, entries);
      }
      entries.push(normalizeServerItem(item));
    }
  }
  return byFile;
}

function compareEntryOrder(
  a: NormalizedServerEntry,
  b: NormalizedServerEntry,
): number {
  return (
    compareCodeUnits(a.originKey, b.originKey) ||
    compareCodeUnits(a.exactKey, b.exactKey)
  );
}

function removeByExactKey(
  before: NormalizedServerEntry[],
  after: NormalizedServerEntry[],
): [NormalizedServerEntry[], NormalizedServerEntry[]] {
  const remainingAfter = new Map<string, NormalizedServerEntry[]>();
  for (const entry of after) {
    const bucket = remainingAfter.get(entry.exactKey);
    if (bucket !== undefined) bucket.push(entry);
    else remainingAfter.set(entry.exactKey, [entry]);
  }
  const unmatchedBefore: NormalizedServerEntry[] = [];
  for (const entry of before) {
    const bucket = remainingAfter.get(entry.exactKey);
    if (bucket !== undefined && bucket.length > 0) {
      bucket.pop();
    } else {
      unmatchedBefore.push(entry);
    }
  }
  const unmatchedAfter: NormalizedServerEntry[] = [];
  for (const bucket of remainingAfter.values()) {
    unmatchedAfter.push(...bucket);
  }
  return [
    unmatchedBefore.sort(compareEntryOrder),
    unmatchedAfter.sort(compareEntryOrder),
  ];
}

function pairByKey(
  before: NormalizedServerEntry[],
  after: NormalizedServerEntry[],
  keyOf: (entry: NormalizedServerEntry) => string | null,
): {
  pairs: [NormalizedServerEntry, NormalizedServerEntry][];
  unmatchedBefore: NormalizedServerEntry[];
  unmatchedAfter: NormalizedServerEntry[];
} {
  const afterByKey = new Map<string, NormalizedServerEntry[]>();
  const unmatchedAfter: NormalizedServerEntry[] = [];
  for (const entry of after) {
    const key = keyOf(entry);
    if (key === null) {
      unmatchedAfter.push(entry);
      continue;
    }
    const bucket = afterByKey.get(key);
    if (bucket !== undefined) bucket.push(entry);
    else afterByKey.set(key, [entry]);
  }

  const pairs: [NormalizedServerEntry, NormalizedServerEntry][] = [];
  const unmatchedBefore: NormalizedServerEntry[] = [];
  for (const entry of before) {
    const key = keyOf(entry);
    const bucket = key !== null ? afterByKey.get(key) : undefined;
    if (bucket !== undefined && bucket.length > 0) {
      pairs.push([entry, bucket.shift()!]);
    } else {
      unmatchedBefore.push(entry);
    }
  }
  for (const bucket of afterByKey.values()) {
    unmatchedAfter.push(...bucket);
  }
  return {
    pairs,
    unmatchedBefore: unmatchedBefore.sort(compareEntryOrder),
    unmatchedAfter: unmatchedAfter.sort(compareEntryOrder),
  };
}

function diffTools(
  beforeTools: readonly BeltTool[],
  afterTools: readonly BeltTool[],
): { summary: ToolFingerprintStatus; tools: ToolFingerprintChange[] } {
  const beforeByExact = new Map<string, number>();
  for (const tool of beforeTools) {
    const key = JSON.stringify([tool.name, tool.fingerprint]);
    beforeByExact.set(key, (beforeByExact.get(key) ?? 0) + 1);
  }

  const tools: ToolFingerprintChange[] = [];
  const unmatchedAfterByName = new Map<string, string[]>();
  for (const tool of afterTools) {
    const key = JSON.stringify([tool.name, tool.fingerprint]);
    const count = beforeByExact.get(key) ?? 0;
    if (count > 0) {
      beforeByExact.set(key, count - 1);
      tools.push({
        name: tool.name,
        status: "unchanged",
        previousFingerprint: tool.fingerprint,
        currentFingerprint: tool.fingerprint,
      });
    } else {
      const bucket = unmatchedAfterByName.get(tool.name);
      if (bucket !== undefined) bucket.push(tool.fingerprint);
      else unmatchedAfterByName.set(tool.name, [tool.fingerprint]);
    }
  }

  const unmatchedBeforeByName = new Map<string, string[]>();
  for (const [key, count] of beforeByExact.entries()) {
    if (count === 0) continue;
    const [name, fingerprint] = JSON.parse(key) as [string, string];
    const bucket = unmatchedBeforeByName.get(name);
    if (bucket !== undefined) {
      for (let i = 0; i < count; i++) bucket.push(fingerprint);
    } else {
      unmatchedBeforeByName.set(
        name,
        Array.from({ length: count }, () => fingerprint),
      );
    }
  }

  const names = [
    ...new Set([
      ...unmatchedBeforeByName.keys(),
      ...unmatchedAfterByName.keys(),
    ]),
  ].sort(compareCodeUnits);

  let anyDefinitionChange = false;
  for (const name of names) {
    const beforeList = (unmatchedBeforeByName.get(name) ?? []).sort(
      compareCodeUnits,
    );
    const afterList = (unmatchedAfterByName.get(name) ?? []).sort(
      compareCodeUnits,
    );
    const paired = Math.min(beforeList.length, afterList.length);
    for (let i = 0; i < paired; i++) {
      anyDefinitionChange = true;
      tools.push({
        name,
        status: "changed",
        previousFingerprint: beforeList[i],
        currentFingerprint: afterList[i],
      });
    }
    for (let i = paired; i < beforeList.length; i++) {
      anyDefinitionChange = true;
      tools.push({
        name,
        status: "removed",
        previousFingerprint: beforeList[i],
      });
    }
    for (let i = paired; i < afterList.length; i++) {
      anyDefinitionChange = true;
      tools.push({
        name,
        status: "added",
        currentFingerprint: afterList[i],
      });
    }
  }

  tools.sort(
    (a, b) =>
      compareCodeUnits(a.name, b.name) ||
      compareCodeUnits(a.status, b.status) ||
      compareCodeUnits(
        a.previousFingerprint ?? "",
        b.previousFingerprint ?? "",
      ) ||
      compareCodeUnits(a.currentFingerprint ?? "", b.currentFingerprint ?? ""),
  );

  return {
    summary: anyDefinitionChange ? "changed" : "unchanged",
    tools,
  };
}

function classifyPairKind(
  before: ToolServerOrigin,
  after: ToolServerOrigin,
): ServerOriginDriftKind {
  if (before.kind === "package" && after.kind === "package") {
    if (before.packageName !== after.packageName) return "package-replaced";
    if (before.version !== after.version) return "package-version-changed";
    return "tools-changed";
  }
  if (before.kind === "url" && after.kind === "url") {
    if (before.url !== after.url) return "address-changed";
    return "tools-changed";
  }
  return "address-changed";
}

function affectedToolNames(tools: readonly ToolFingerprintChange[]): string[] {
  return [...new Set(tools.map((tool) => tool.name))].sort(compareCodeUnits);
}

function compareDriftChange(
  a: ServerVersionDriftChange,
  b: ServerVersionDriftChange,
): number {
  return (
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.kind, b.kind) ||
    compareCodeUnits(
      a.previousOrigin?.raw ?? "",
      b.previousOrigin?.raw ?? "",
    ) ||
    compareCodeUnits(a.currentOrigin?.raw ?? "", b.currentOrigin?.raw ?? "")
  );
}

/**
 * Compare two successful `buildBeltList` outputs by belt file and server name.
 *
 * Repeated server names inside the same belt are matched as a multiset (exact
 * matches first, then same origin, then same package base name, then remaining
 * entries deterministically) so reordered or duplicated entries never mask a
 * change. Servers sharing a name across different belts are always reported
 * under each affected belt file without assuming a global server identity.
 */
export function comparePublicListServerVersionDrift(
  previous: BeltListResult,
  current: BeltListResult,
): PublicListServerVersionDrift {
  const beforeList = assertSuccessfulBeltList(previous, "previous");
  const afterList = assertSuccessfulBeltList(current, "current");

  const beforeByFile = collectServersByFile(beforeList);
  const afterByFile = collectServersByFile(afterList);
  const files = [
    ...new Set([...beforeByFile.keys(), ...afterByFile.keys()]),
  ].sort(compareCodeUnits);

  const changes: ServerVersionDriftChange[] = [];

  for (const file of files) {
    const beforeServers = beforeByFile.get(file) ?? new Map();
    const afterServers = afterByFile.get(file) ?? new Map();
    const serverNames = [
      ...new Set([...beforeServers.keys(), ...afterServers.keys()]),
    ].sort(compareCodeUnits);

    for (const server of serverNames) {
      const beforeEntries = beforeServers.get(server) ?? [];
      const afterEntries = afterServers.get(server) ?? [];

      // 1. Remove exact origin + tool fingerprint matches (handles reordering).
      const [afterExactBefore, afterExactAfter] = removeByExactKey(
        beforeEntries,
        afterEntries,
      );

      // 2. Match remaining entries with identical origin (tool-only changes).
      const sameOrigin = pairByKey(
        afterExactBefore,
        afterExactAfter,
        (entry) => entry.originKey,
      );

      // 3. Match remaining entries sharing the same package base name.
      const samePackage = pairByKey(
        sameOrigin.unmatchedBefore,
        sameOrigin.unmatchedAfter,
        (entry) =>
          entry.origin.kind === "package" ? entry.origin.packageName : null,
      );

      // 4. Match remaining entries of the same origin kind (replacements / URL changes).
      const sameKind = pairByKey(
        samePackage.unmatchedBefore,
        samePackage.unmatchedAfter,
        (entry) => entry.origin.kind,
      );

      // 5. Pair any remaining cross-kind entries (package <-> url) deterministically.
      const crossPairs: [NormalizedServerEntry, NormalizedServerEntry][] = [];
      const crossCount = Math.min(
        sameKind.unmatchedBefore.length,
        sameKind.unmatchedAfter.length,
      );
      for (let i = 0; i < crossCount; i++) {
        crossPairs.push([
          sameKind.unmatchedBefore[i],
          sameKind.unmatchedAfter[i],
        ]);
      }

      const allPairs = [
        ...sameOrigin.pairs,
        ...samePackage.pairs,
        ...sameKind.pairs,
        ...crossPairs,
      ];

      for (const [before, after] of allPairs) {
        const { summary, tools } = diffTools(before.tools, after.tools);
        changes.push({
          file,
          server,
          kind: classifyPairKind(before.origin, after.origin),
          previousOrigin: before.origin,
          currentOrigin: after.origin,
          fingerprintSummary: summary,
          tools,
          affectedTools: affectedToolNames(tools),
        });
      }

      for (let i = crossCount; i < sameKind.unmatchedBefore.length; i++) {
        const removed = sameKind.unmatchedBefore[i];
        const tools: ToolFingerprintChange[] = removed.tools.map((tool) => ({
          name: tool.name,
          status: "removed",
          previousFingerprint: tool.fingerprint,
        }));
        changes.push({
          file,
          server,
          kind: "server-removed",
          previousOrigin: removed.origin,
          currentOrigin: null,
          fingerprintSummary: "removed",
          tools,
          affectedTools: affectedToolNames(tools),
        });
      }

      for (let i = crossCount; i < sameKind.unmatchedAfter.length; i++) {
        const added = sameKind.unmatchedAfter[i];
        const tools: ToolFingerprintChange[] = added.tools.map((tool) => ({
          name: tool.name,
          status: "added",
          currentFingerprint: tool.fingerprint,
        }));
        changes.push({
          file,
          server,
          kind: "server-added",
          previousOrigin: null,
          currentOrigin: added.origin,
          fingerprintSummary: "added",
          tools,
          affectedTools: affectedToolNames(tools),
        });
      }
    }
  }

  changes.sort(compareDriftChange);

  const serverFiles = new Map<
    string,
    { files: Set<string>; changeCount: number }
  >();
  for (const change of changes) {
    let summary = serverFiles.get(change.server);
    if (summary === undefined) {
      summary = { files: new Set<string>(), changeCount: 0 };
      serverFiles.set(change.server, summary);
    }
    summary.files.add(change.file);
    summary.changeCount += 1;
  }

  const byServer: ServerAffectedFilesSummary[] = [...serverFiles.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([server, info]) => ({
      server,
      affectedFiles: [...info.files].sort(compareCodeUnits),
      changeCount: info.changeCount,
    }));

  return {
    status: changes.length === 0 ? "unchanged" : "changed",
    changes,
    packageVersionChanges: changes.filter(
      (change) => change.kind === "package-version-changed",
    ),
    packageReplacements: changes.filter(
      (change) => change.kind === "package-replaced",
    ),
    addressChanges: changes.filter(
      (change) => change.kind === "address-changed",
    ),
    addedServers: changes.filter((change) => change.kind === "server-added"),
    removedServers: changes.filter(
      (change) => change.kind === "server-removed",
    ),
    toolOnlyChanges: changes.filter(
      (change) => change.kind === "tools-changed",
    ),
    byServer,
  };
}

function describeChange(change: ServerVersionDriftChange): string {
  const tools = change.affectedTools.join(", ");
  const toolNote = `tools [${tools}] (fingerprints: ${change.fingerprintSummary})`;
  switch (change.kind) {
    case "package-version-changed":
      return `- ${change.file} / ${change.server}: package version changed from ${change.previousOrigin?.raw} to ${change.currentOrigin?.raw}; ${toolNote}`;
    case "package-replaced": {
      const prevScope =
        change.previousOrigin?.kind === "package"
          ? change.previousOrigin.scope
          : null;
      const currScope =
        change.currentOrigin?.kind === "package"
          ? change.currentOrigin.scope
          : null;
      const scopeNote =
        prevScope !== currScope
          ? ` (scope ${prevScope ?? "none"} -> ${currScope ?? "none"})`
          : "";
      return `- ${change.file} / ${change.server}: package replaced from ${change.previousOrigin?.raw} to ${change.currentOrigin?.raw}${scopeNote}; ${toolNote}`;
    }
    case "address-changed":
      return `- ${change.file} / ${change.server}: address changed from ${change.previousOrigin?.raw} to ${change.currentOrigin?.raw}; ${toolNote}`;
    case "server-added":
      return `- ${change.file} / ${change.server}: server added (${change.currentOrigin?.raw}); ${toolNote}`;
    case "server-removed":
      return `- ${change.file} / ${change.server}: server removed (${change.previousOrigin?.raw}); ${toolNote}`;
    case "tools-changed":
      return `- ${change.file} / ${change.server}: origin unchanged (${change.currentOrigin?.raw}); ${toolNote}`;
  }
}

/** Format a plain-text explanation of tool server origin drift across belts. */
export function formatPublicListServerVersionDrift(
  drift: PublicListServerVersionDrift,
): string {
  if (drift.status === "unchanged") {
    return "No tool server origin or fingerprint changes across belts.";
  }

  const lines: string[] = [
    `Tool server drift detected (${drift.changes.length} change${drift.changes.length === 1 ? "" : "s"}):`,
    ...drift.changes.map(describeChange),
  ];

  const multiFile = drift.byServer.filter(
    (entry) => entry.affectedFiles.length > 1,
  );
  if (multiFile.length > 0) {
    lines.push(
      "Servers affected in multiple belt files (no global identity assumed):",
    );
    for (const entry of multiFile) {
      lines.push(`- ${entry.server}: ${entry.affectedFiles.join(", ")}`);
    }
  }

  return lines.join("\n");
}
