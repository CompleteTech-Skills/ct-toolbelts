import type { PinnedResult } from "./pinned-load.ts";

export type PinStartupReconciliation =
  | { belt: string; status: "recovered"; items: string[] }
  | { belt: string; status: "unavailable"; reason: string }
  | {
      belt: string;
      status: "failure-changed";
      previousReason: string;
      reason: string;
    }
  | { belt: string; status: "newly-failed"; reason: string }
  | { belt: string; status: "removed"; previousReason?: string };

type PinState =
  | { kind: "loaded"; items: PinnedResult["loaded"][number]["items"] }
  | {
      kind: "unavailable";
      status: PinnedResult["notLoaded"][number]["status"];
      reason: string;
    };

function states(result: PinnedResult): Map<string, PinState> {
  const pins = new Map<string, PinState>();
  for (const pin of result.loaded) {
    pins.set(pin.belt, { kind: "loaded", items: pin.items });
  }
  for (const pin of result.notLoaded) {
    pins.set(pin.belt, {
      kind: "unavailable",
      status: pin.status,
      reason: pin.reason,
    });
  }
  return pins;
}

function itemNames(items: PinnedResult["loaded"][number]["items"]): string[] {
  return items.map((item) =>
    item.kind === "skill" ? item.name : `${item.server}/${item.name}`,
  );
}

/** Compare two completed pin-load snapshots without changing either snapshot. */
export function reconcilePinnedResults(
  previous: PinnedResult,
  current: PinnedResult,
): PinStartupReconciliation[] {
  const before = states(previous);
  const after = states(current);
  const rows: PinStartupReconciliation[] = [];

  for (const [belt, next] of after) {
    const prior = before.get(belt);
    if (!prior) {
      if (next.kind === "unavailable") {
        rows.push({ belt, status: "newly-failed", reason: next.reason });
      }
      continue;
    }

    if (prior.kind === "unavailable" && next.kind === "loaded") {
      rows.push({ belt, status: "recovered", items: itemNames(next.items) });
    } else if (prior.kind === "loaded" && next.kind === "unavailable") {
      rows.push({ belt, status: "newly-failed", reason: next.reason });
    } else if (prior.kind === "unavailable" && next.kind === "unavailable") {
      if (prior.reason === next.reason) {
        rows.push({ belt, status: "unavailable", reason: next.reason });
      } else {
        rows.push({
          belt,
          status: "failure-changed",
          previousReason: prior.reason,
          reason: next.reason,
        });
      }
    }
  }

  for (const [belt, prior] of before) {
    if (after.has(belt)) continue;
    rows.push({
      belt,
      status: "removed",
      ...(prior.kind === "unavailable" ? { previousReason: prior.reason } : {}),
    });
  }

  return rows;
}
