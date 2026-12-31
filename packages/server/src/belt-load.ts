import type { BeltItem } from "../../core/src/belt-reader.ts";
import { estimateItemSize } from "../../core/src/item-size.ts";
import { mayLoad, type ScoreWarning } from "../../picker/src/score-warning.ts";
import type { LoadedItem } from "./session-state.ts";

export type ItemFailure = {
  label: string;
  status: "failed" | "waiting";
  reason: string;
};

export type PreparedItem = {
  ready: LoadedItem[];
  failed: ItemFailure[];
  release(): Promise<void>;
};

export type BeltLoadDeps = {
  prepare(item: BeltItem): Promise<PreparedItem>;
  score(items: readonly LoadedItem[]): Promise<ScoreWarning>;
  keepRest(
    failures: readonly ItemFailure[],
    ready: readonly LoadedItem[],
  ): Promise<boolean | null>;
  confirmScore(
    warning: ScoreWarning,
    items: readonly LoadedItem[],
  ): Promise<boolean | null>;
};

export type BeltLoadResult =
  | {
      status: "loaded";
      items: LoadedItem[];
      failures: ItemFailure[];
      warning: ScoreWarning;
    }
  | {
      status: "waiting" | "refused";
      message: string;
      failures: ItemFailure[];
    };

const MAX_REASON_LENGTH = 200;

function cleanReason(reason: string): string {
  return reason
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .slice(0, MAX_REASON_LENGTH);
}

function beltItemLabel(item: BeltItem): string {
  return item.kind === "skill" ? item.name : item.server;
}

function loadedItemLabel(item: LoadedItem): string {
  return item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
}

function formatFailures(failures: readonly ItemFailure[]): string {
  return failures
    .map(
      (failure) =>
        `${failure.label} (${failure.status}): ${cleanReason(failure.reason)}`,
    )
    .join("; ");
}

function formatScoreMessage(
  warning: ScoreWarning,
  items: readonly LoadedItem[],
): string {
  const sized = items
    .map((item, index) => ({
      index,
      label: loadedItemLabel(item),
      size: estimateItemSize(item.shown),
    }))
    .sort((a, b) => b.size - a.size || a.index - b.index);
  const itemList = sized
    .map((entry) => `${entry.label} (${entry.size} tokens)`)
    .join(", ");
  const parts = [`Load score: ${warning.score} (${warning.label}).`];
  if (warning.message) parts.push(warning.message);
  if (itemList) parts.push(`Items by estimated size: ${itemList}.`);
  return parts.join(" ");
}

async function releaseAll(prepared: readonly PreparedItem[]): Promise<void> {
  for (let i = prepared.length - 1; i >= 0; i--) {
    try {
      await prepared[i]!.release();
    } catch {
      // One failing release must not stop releasing the remaining items.
    }
  }
}

export async function loadBelt(
  items: readonly BeltItem[],
  deps: BeltLoadDeps,
): Promise<BeltLoadResult> {
  const prepared: PreparedItem[] = [];
  const ready: LoadedItem[] = [];
  const failures: ItemFailure[] = [];
  let loaded = false;

  try {
    for (const item of items) {
      try {
        const result = await deps.prepare(item);
        prepared.push(result);
        ready.push(...result.ready);
        failures.push(...result.failed);
      } catch (error) {
        failures.push({
          label: beltItemLabel(item),
          status: "failed",
          reason: cleanReason(
            error instanceof Error ? error.message : String(error),
          ),
        });
      }
    }

    if (ready.length === 0) {
      const hasWaiting = failures.some(
        (failure) => failure.status === "waiting",
      );
      const message =
        failures.length > 0
          ? `Nothing ready to load. ${formatFailures(failures)}`
          : "Nothing ready to load.";
      return {
        status: hasWaiting ? "waiting" : "refused",
        message,
        failures,
      };
    }

    if (failures.length > 0) {
      const keep = await deps.keepRest(failures, ready);
      if (keep !== true) {
        return {
          status: keep === false ? "refused" : "waiting",
          message:
            keep === false
              ? `Belt load refused. ${formatFailures(failures)}`
              : `Waiting for a decision on failed items. ${formatFailures(failures)}`,
          failures,
        };
      }
    }

    const warning = await deps.score(ready);
    if (!mayLoad(warning, false)) {
      const scoreMessage = formatScoreMessage(warning, ready);
      const failureSuffix =
        failures.length > 0 ? ` ${formatFailures(failures)}` : "";
      if (warning.confirm === "click") {
        const confirmed = await deps.confirmScore(warning, ready);
        if (confirmed !== true) {
          return {
            status: confirmed === false ? "refused" : "waiting",
            message:
              confirmed === false
                ? `Belt load refused. ${scoreMessage}${failureSuffix}`
                : `Waiting for confirmation. ${scoreMessage}${failureSuffix}`,
            failures,
          };
        }
      } else {
        return {
          status: "waiting",
          message: `Waiting for confirmation. ${scoreMessage}${failureSuffix}`,
          failures,
        };
      }
    }

    loaded = true;
    return {
      status: "loaded",
      items: ready,
      failures,
      warning,
    };
  } finally {
    if (!loaded) {
      await releaseAll(prepared);
    }
  }
}
