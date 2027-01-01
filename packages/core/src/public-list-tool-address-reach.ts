// Shows which public belts still use a tool server's previous exact origin
// after a public list is rebuilt. This comparison is in-memory only.

import type { BeltList, BeltListResult } from "./belt-list.ts";
import type { ToolServerItem } from "./belt-reader.ts";

export type PublicListToolAddressMove = {
  origin: string;
  belts: string[];
};

export type PublicListToolAddressReachGroup = {
  server: string;
  previousOrigin: string;
  movedTogether: PublicListToolAddressMove[];
  stayedBehind: string[];
  removedServer: string[];
};

export type PublicListToolAddressReach = {
  groups: PublicListToolAddressReachGroup[];
};

type ServerOrigin = {
  server: string;
  origin: string;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertSuccessfulBeltList(
  result: BeltListResult,
  label: string,
): BeltList {
  if (result === null || typeof result !== "object" || !result.ok) {
    const detail =
      result !== null &&
      typeof result === "object" &&
      "problems" in result &&
      Array.isArray(result.problems)
        ? result.problems
            .map((problem) => `${problem.file}: ${problem.message}`)
            .join("; ")
        : "not a successful buildBeltList result";
    throw new TypeError(
      `${label} must be a successful buildBeltList result (${detail}).`,
    );
  }
  if (
    result.list === null ||
    typeof result.list !== "object" ||
    result.list.list_version !== 1 ||
    !Array.isArray(result.list.belts)
  ) {
    throw new TypeError(
      `${label} does not contain a valid version 1 belt list.`,
    );
  }
  return result.list;
}

function itemOrigin(item: ToolServerItem): string {
  return item.package ?? item.url ?? "";
}

function originKey(server: string, origin: string): string {
  return JSON.stringify([server, origin]);
}

function collectOrigins(list: BeltList): Map<string, Map<string, Set<string>>> {
  const byBelt = new Map<string, Map<string, Set<string>>>();
  for (const entry of list.belts) {
    const byServer = new Map<string, Set<string>>();
    for (const item of entry.belt.items) {
      if (item.kind !== "tool") continue;
      let origins = byServer.get(item.server);
      if (origins === undefined) {
        origins = new Set<string>();
        byServer.set(item.server, origins);
      }
      origins.add(itemOrigin(item));
    }
    byBelt.set(entry.file, byServer);
  }
  return byBelt;
}

function collectPreviousOrigins(
  byBelt: Map<string, Map<string, Set<string>>>,
): Map<string, ServerOrigin> {
  const previous = new Map<string, ServerOrigin>();
  for (const byServer of byBelt.values()) {
    for (const [server, origins] of byServer) {
      for (const origin of origins) {
        const key = originKey(server, origin);
        previous.set(key, { server, origin });
      }
    }
  }
  return previous;
}

/**
 * Compare successful public list builds and group belts by server name and
 * exact previous package or URL origin. Tool fingerprints do not affect reach.
 */
export function comparePublicListToolAddressReach(
  previous: BeltListResult,
  current: BeltListResult,
): PublicListToolAddressReach {
  const beforeByBelt = collectOrigins(
    assertSuccessfulBeltList(previous, "previous"),
  );
  const afterByBelt = collectOrigins(
    assertSuccessfulBeltList(current, "current"),
  );
  const oldOrigins = collectPreviousOrigins(beforeByBelt);
  const groups: PublicListToolAddressReachGroup[] = [];

  for (const old of oldOrigins.values()) {
    const moved = new Map<string, Set<string>>();
    const stayedBehind = new Set<string>();
    const removedServer = new Set<string>();

    for (const [file, beforeServers] of beforeByBelt) {
      if (!beforeServers.get(old.server)?.has(old.origin)) continue;
      const afterOrigins = afterByBelt.get(file)?.get(old.server);
      if (afterOrigins === undefined || afterOrigins.size === 0) {
        removedServer.add(file);
      } else if (afterOrigins.has(old.origin)) {
        stayedBehind.add(file);
      } else {
        for (const origin of afterOrigins) {
          let belts = moved.get(origin);
          if (belts === undefined) {
            belts = new Set<string>();
            moved.set(origin, belts);
          }
          belts.add(file);
        }
      }
    }

    if (moved.size === 0 && removedServer.size === 0) continue;

    groups.push({
      server: old.server,
      previousOrigin: old.origin,
      movedTogether: [...moved]
        .sort(([a], [b]) => compareCodeUnits(a, b))
        .map(([origin, belts]) => ({
          origin,
          belts: [...belts].sort(compareCodeUnits),
        })),
      stayedBehind: [...stayedBehind].sort(compareCodeUnits),
      removedServer: [...removedServer].sort(compareCodeUnits),
    });
  }

  groups.sort(
    (a, b) =>
      compareCodeUnits(a.server, b.server) ||
      compareCodeUnits(a.previousOrigin, b.previousOrigin),
  );
  return { groups };
}
