// Read-only reviewer helper that groups tool occurrences from a successfully
// built public belt list by server name, exact portable origin, and tool name.
// Helps reviewers distinguish reuse of a server name from reuse of an actual
// tool definition without changing list validity, ranking, or trust.

import type { BeltList } from "./belt-list.ts";

export type PortableOrigin =
  { kind: "package"; value: string } | { kind: "url"; value: string };

export type ToolOccurrence = {
  file: string;
  beltName: string;
  beltVersion: string;
  server: string;
  origin: PortableOrigin;
  originKey: string;
  toolName: string;
  fingerprint: string;
};

export type OriginToolGroup = {
  toolName: string;
  fingerprints: string[];
  hasFingerprintConflict: boolean;
  occurrences: ToolOccurrence[];
};

export type ServerOriginGroup = {
  origin: PortableOrigin;
  originKey: string;
  tools: OriginToolGroup[];
};

export type ServerNameGroup = {
  server: string;
  distinctOriginKeys: string[];
  hasOriginDisagreement: boolean;
  hasSharedToolAcrossOrigins: boolean;
  sharedToolNames: string[];
  disjointToolNames: string[];
  origins: ServerOriginGroup[];
};

export type DifferenceKind = "origin_disagreement" | "fingerprint_disagreement";

export type DifferenceParticipant = {
  file: string;
  beltName: string;
  beltVersion: string;
  origin: PortableOrigin;
  originKey: string;
  fingerprint: string;
};

export type ToolReuseDifference = {
  key: string;
  kind: DifferenceKind;
  server: string;
  toolName: string;
  origin?: PortableOrigin;
  originKey?: string;
  distinctOrigins: string[];
  distinctFingerprints: string[];
  fingerprintsMatch: boolean;
  participants: DifferenceParticipant[];
};

export type DisjointOriginEntry = {
  origin: PortableOrigin;
  originKey: string;
  toolNames: string[];
  belts: { file: string; beltName: string; beltVersion: string }[];
};

export type DisjointServerReuse = {
  server: string;
  origins: DisjointOriginEntry[];
};

export type PublicListServerNameReuseReport = {
  listVersion: 1;
  beltCount: number;
  serverCount: number;
  servers: ServerNameGroup[];
  differences: ToolReuseDifference[];
  disjointServerReuses: DisjointServerReuse[];
};

export type DifferenceTransition = {
  key: string;
  kind: DifferenceKind;
  server: string;
  toolName: string;
  originKey?: string;
  previous: ToolReuseDifference;
  next: ToolReuseDifference;
};

export type ServerNameReuseComparison = {
  introduced: ToolReuseDifference[];
  resolved: ToolReuseDifference[];
  changed: DifferenceTransition[];
  unchanged: ToolReuseDifference[];
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a nonempty string`);
  }
  return value;
}

function parsePortableOrigin(
  item: Record<string, unknown>,
  label: string,
): { origin: PortableOrigin; originKey: string } {
  const hasPackage = item.package !== undefined;
  const hasUrl = item.url !== undefined;
  if (hasPackage === hasUrl) {
    throw new TypeError(
      `${label} must specify exactly one of "package" or "url"`,
    );
  }
  if (hasPackage) {
    const value = requireNonEmptyString(item.package, `${label}.package`);
    return {
      origin: { kind: "package", value },
      originKey: `package:${value}`,
    };
  }
  const value = requireNonEmptyString(item.url, `${label}.url`);
  return {
    origin: { kind: "url", value },
    originKey: `url:${value}`,
  };
}

function validateAndCollectOccurrences(
  value: unknown,
  label: string,
): {
  beltCount: number;
  occurrences: ToolOccurrence[];
} {
  if (!isPlainRecord(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (value.list_version !== 1) {
    throw new TypeError(
      `${label}.list_version must be 1, got ${String(value.list_version)}`,
    );
  }
  if (!Array.isArray(value.belts)) {
    throw new TypeError(`${label}.belts must be an array`);
  }

  const seenFiles = new Set<string>();
  const occurrences: ToolOccurrence[] = [];

  for (let i = 0; i < value.belts.length; i++) {
    const entryLabel = `${label}.belts[${i}]`;
    const entry = value.belts[i];
    if (!isPlainRecord(entry)) {
      throw new TypeError(`${entryLabel} must be an object`);
    }
    const file = requireNonEmptyString(entry.file, `${entryLabel}.file`);
    requireNonEmptyString(entry.sha256, `${entryLabel}.sha256`);
    if (seenFiles.has(file)) {
      throw new TypeError(`${label} contains duplicate belt file: ${file}`);
    }
    seenFiles.add(file);

    const belt = entry.belt;
    if (!isPlainRecord(belt)) {
      throw new TypeError(`${entryLabel}.belt must be an object`);
    }
    const beltName = requireNonEmptyString(
      belt.name,
      `${entryLabel}.belt.name`,
    );
    const beltVersion = requireNonEmptyString(
      belt.version,
      `${entryLabel}.belt.version`,
    );
    if (!Array.isArray(belt.items)) {
      throw new TypeError(`${entryLabel}.belt.items must be an array`);
    }

    for (let j = 0; j < belt.items.length; j++) {
      const itemLabel = `${entryLabel}.belt.items[${j}]`;
      const item = belt.items[j];
      if (!isPlainRecord(item)) {
        throw new TypeError(`${itemLabel} must be an object`);
      }
      if (item.kind !== "tool") {
        continue;
      }
      const server = requireNonEmptyString(item.server, `${itemLabel}.server`);
      const { origin, originKey } = parsePortableOrigin(item, itemLabel);
      if (!Array.isArray(item.tools)) {
        throw new TypeError(`${itemLabel}.tools must be an array`);
      }
      for (let k = 0; k < item.tools.length; k++) {
        const toolLabel = `${itemLabel}.tools[${k}]`;
        const tool = item.tools[k];
        if (!isPlainRecord(tool)) {
          throw new TypeError(`${toolLabel} must be an object`);
        }
        const toolName = requireNonEmptyString(tool.name, `${toolLabel}.name`);
        const fingerprint = requireNonEmptyString(
          tool.fingerprint,
          `${toolLabel}.fingerprint`,
        );
        occurrences.push({
          file,
          beltName,
          beltVersion,
          server,
          origin,
          originKey,
          toolName,
          fingerprint,
        });
      }
    }
  }

  return { beltCount: value.belts.length, occurrences };
}

function compareOccurrences(a: ToolOccurrence, b: ToolOccurrence): number {
  return (
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.beltName, b.beltName) ||
    compareCodeUnits(a.beltVersion, b.beltVersion) ||
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.originKey, b.originKey) ||
    compareCodeUnits(a.toolName, b.toolName) ||
    compareCodeUnits(a.fingerprint, b.fingerprint)
  );
}

function compareParticipants(
  a: DifferenceParticipant,
  b: DifferenceParticipant,
): number {
  return (
    compareCodeUnits(a.originKey, b.originKey) ||
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.beltName, b.beltName) ||
    compareCodeUnits(a.beltVersion, b.beltVersion) ||
    compareCodeUnits(a.fingerprint, b.fingerprint)
  );
}

function compareDifferences(
  a: ToolReuseDifference,
  b: ToolReuseDifference,
): number {
  return (
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.kind, b.kind) ||
    compareCodeUnits(a.toolName, b.toolName) ||
    compareCodeUnits(a.originKey ?? "", b.originKey ?? "") ||
    compareCodeUnits(a.key, b.key)
  );
}

function cloneOrigin(origin: PortableOrigin): PortableOrigin {
  return { kind: origin.kind, value: origin.value };
}

function toParticipant(occ: ToolOccurrence): DifferenceParticipant {
  return {
    file: occ.file,
    beltName: occ.beltName,
    beltVersion: occ.beltVersion,
    origin: cloneOrigin(occ.origin),
    originKey: occ.originKey,
    fingerprint: occ.fingerprint,
  };
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareCodeUnits);
}

/**
 * Analyze a validated version 1 public belt list and group tool occurrences by
 * server name, exact portable origin, and tool name.
 *
 * Disjoint tool sets under the same server name are reported in
 * `disjointServerReuses`, separate from pin conflicts in `differences`.
 */
export function analyzePublicListServerNameReuse(
  list: BeltList,
): PublicListServerNameReuseReport {
  const { beltCount, occurrences } = validateAndCollectOccurrences(
    list,
    "list",
  );

  const byServer = new Map<
    string,
    Map<
      string,
      { origin: PortableOrigin; tools: Map<string, ToolOccurrence[]> }
    >
  >();

  for (const occ of occurrences) {
    let originMap = byServer.get(occ.server);
    if (originMap === undefined) {
      originMap = new Map();
      byServer.set(occ.server, originMap);
    }
    let originBucket = originMap.get(occ.originKey);
    if (originBucket === undefined) {
      originBucket = {
        origin: cloneOrigin(occ.origin),
        tools: new Map(),
      };
      originMap.set(occ.originKey, originBucket);
    }
    let toolList = originBucket.tools.get(occ.toolName);
    if (toolList === undefined) {
      toolList = [];
      originBucket.tools.set(occ.toolName, toolList);
    }
    toolList.push(occ);
  }

  const servers: ServerNameGroup[] = [];
  const differences: ToolReuseDifference[] = [];
  const disjointServerReuses: DisjointServerReuse[] = [];

  const serverNames = [...byServer.keys()].sort(compareCodeUnits);
  for (const server of serverNames) {
    const originMap = byServer.get(server)!;
    const distinctOriginKeys = [...originMap.keys()].sort(compareCodeUnits);
    const hasOriginDisagreement = distinctOriginKeys.length > 1;

    const origins: ServerOriginGroup[] = [];
    const originsByToolName = new Map<string, ToolOccurrence[]>();

    for (const originKey of distinctOriginKeys) {
      const originBucket = originMap.get(originKey)!;
      const toolNames = [...originBucket.tools.keys()].sort(compareCodeUnits);
      const toolGroups: OriginToolGroup[] = [];

      for (const toolName of toolNames) {
        const sortedOccurrences = [...originBucket.tools.get(toolName)!].sort(
          compareOccurrences,
        );
        const fingerprints = uniqueSorted(
          sortedOccurrences.map((occ) => occ.fingerprint),
        );
        const hasFingerprintConflict = fingerprints.length > 1;

        toolGroups.push({
          toolName,
          fingerprints,
          hasFingerprintConflict,
          occurrences: sortedOccurrences,
        });

        if (hasFingerprintConflict) {
          differences.push({
            key: JSON.stringify([
              "fingerprint_disagreement",
              server,
              originKey,
              toolName,
            ]),
            kind: "fingerprint_disagreement",
            server,
            toolName,
            origin: cloneOrigin(originBucket.origin),
            originKey,
            distinctOrigins: [originKey],
            distinctFingerprints: fingerprints,
            fingerprintsMatch: false,
            participants: sortedOccurrences
              .map(toParticipant)
              .sort(compareParticipants),
          });
        }

        let crossList = originsByToolName.get(toolName);
        if (crossList === undefined) {
          crossList = [];
          originsByToolName.set(toolName, crossList);
        }
        crossList.push(...sortedOccurrences);
      }

      origins.push({
        origin: cloneOrigin(originBucket.origin),
        originKey,
        tools: toolGroups,
      });
    }

    const sharedToolNames: string[] = [];
    const disjointToolNames: string[] = [];

    const allToolNames = [...originsByToolName.keys()].sort(compareCodeUnits);
    for (const toolName of allToolNames) {
      const allOccs = originsByToolName.get(toolName)!;
      const toolOriginKeys = uniqueSorted(allOccs.map((occ) => occ.originKey));
      if (toolOriginKeys.length > 1) {
        sharedToolNames.push(toolName);
        const distinctFingerprints = uniqueSorted(
          allOccs.map((occ) => occ.fingerprint),
        );
        differences.push({
          key: JSON.stringify(["origin_disagreement", server, toolName]),
          kind: "origin_disagreement",
          server,
          toolName,
          distinctOrigins: toolOriginKeys,
          distinctFingerprints,
          fingerprintsMatch: distinctFingerprints.length === 1,
          participants: allOccs.map(toParticipant).sort(compareParticipants),
        });
      } else if (hasOriginDisagreement) {
        disjointToolNames.push(toolName);
      }
    }

    const hasSharedToolAcrossOrigins = sharedToolNames.length > 0;
    servers.push({
      server,
      distinctOriginKeys,
      hasOriginDisagreement,
      hasSharedToolAcrossOrigins,
      sharedToolNames,
      disjointToolNames,
      origins,
    });

    if (hasOriginDisagreement && !hasSharedToolAcrossOrigins) {
      const disjointOrigins: DisjointOriginEntry[] = origins.map(
        (originGroup) => {
          const beltMap = new Map<
            string,
            { file: string; beltName: string; beltVersion: string }
          >();
          for (const toolGroup of originGroup.tools) {
            for (const occ of toolGroup.occurrences) {
              const beltKey = JSON.stringify([
                occ.file,
                occ.beltName,
                occ.beltVersion,
              ]);
              if (!beltMap.has(beltKey)) {
                beltMap.set(beltKey, {
                  file: occ.file,
                  beltName: occ.beltName,
                  beltVersion: occ.beltVersion,
                });
              }
            }
          }
          const belts = [...beltMap.values()].sort(
            (a, b) =>
              compareCodeUnits(a.file, b.file) ||
              compareCodeUnits(a.beltName, b.beltName) ||
              compareCodeUnits(a.beltVersion, b.beltVersion),
          );
          return {
            origin: cloneOrigin(originGroup.origin),
            originKey: originGroup.originKey,
            toolNames: originGroup.tools.map((t) => t.toolName),
            belts,
          };
        },
      );
      disjointServerReuses.push({
        server,
        origins: disjointOrigins,
      });
    }
  }

  differences.sort(compareDifferences);

  return {
    listVersion: 1,
    beltCount,
    serverCount: servers.length,
    servers,
    differences,
    disjointServerReuses,
  };
}

/**
 * Compare two successfully built public belt lists and identify newly
 * introduced, resolved, changed, and unchanged tool reuse differences.
 */
export function comparePublicListServerNameReuse(
  previous: BeltList,
  next: BeltList,
): ServerNameReuseComparison {
  const previousReport = analyzePublicListServerNameReuse(previous);
  const nextReport = analyzePublicListServerNameReuse(next);

  const previousByKey = new Map<string, ToolReuseDifference>();
  for (const diff of previousReport.differences) {
    previousByKey.set(diff.key, diff);
  }
  const nextByKey = new Map<string, ToolReuseDifference>();
  for (const diff of nextReport.differences) {
    nextByKey.set(diff.key, diff);
  }

  const introduced: ToolReuseDifference[] = [];
  const resolved: ToolReuseDifference[] = [];
  const changed: DifferenceTransition[] = [];
  const unchanged: ToolReuseDifference[] = [];

  for (const prevDiff of previousReport.differences) {
    const nextDiff = nextByKey.get(prevDiff.key);
    if (nextDiff === undefined) {
      resolved.push(prevDiff);
      continue;
    }
    if (JSON.stringify(prevDiff) === JSON.stringify(nextDiff)) {
      unchanged.push(nextDiff);
    } else {
      changed.push({
        key: nextDiff.key,
        kind: nextDiff.kind,
        server: nextDiff.server,
        toolName: nextDiff.toolName,
        ...(nextDiff.originKey !== undefined
          ? { originKey: nextDiff.originKey }
          : {}),
        previous: prevDiff,
        next: nextDiff,
      });
    }
  }

  for (const nextDiff of nextReport.differences) {
    if (!previousByKey.has(nextDiff.key)) {
      introduced.push(nextDiff);
    }
  }

  introduced.sort(compareDifferences);
  resolved.sort(compareDifferences);
  changed.sort(
    (a, b) =>
      compareCodeUnits(a.server, b.server) ||
      compareCodeUnits(a.kind, b.kind) ||
      compareCodeUnits(a.toolName, b.toolName) ||
      compareCodeUnits(a.originKey ?? "", b.originKey ?? "") ||
      compareCodeUnits(a.key, b.key),
  );
  unchanged.sort(compareDifferences);

  return {
    introduced,
    resolved,
    changed,
    unchanged,
  };
}
