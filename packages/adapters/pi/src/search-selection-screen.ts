import type { ActionValues } from "../../../picker/src/picker-view.ts";
import type { SearchSelectionSnapshot } from "../../../picker/src/search-result-selection.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenView,
} from "./screen.ts";

export type SearchSelectionScreenEvent =
  | Extract<ScreenEvent, { type: "query" | "close" }>
  | {
      type: "preview";
      snapshot: SearchSelectionSnapshot;
      values: ActionValues;
    };

export type SearchSelectionScreen = {
  screen: ReturnType<typeof createScreen>;
  update(snapshot: SearchSelectionSnapshot): void;
};

const SKIPPED_REASON: Record<string, string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function reasonLabel(reason: string): string {
  return SKIPPED_REASON[reason] ?? "Search failed";
}

function scoreText(row: SearchSelectionSnapshot["rows"][number]): string {
  return row.scores
    .map(
      (score) =>
        `${score.source} ${score.label} ${score.value}${score.max === undefined ? "" : ` / ${score.max}`}`,
    )
    .join("; ");
}

function rowDetail(row: SearchSelectionSnapshot["rows"][number]): string {
  const parts = [
    `Provider: ${row.provider ?? "not known"}`,
    `Sources: ${row.sources.length > 0 ? row.sources.join(", ") : "none"}`,
    `Trust: ${row.trust}`,
  ];
  const scores = scoreText(row);
  if (scores !== "") parts.push(`Score: ${scores}`);
  return parts.join(" | ");
}

function screenView(
  snapshot: SearchSelectionSnapshot,
  selected: ReadonlyMap<string, "belt" | "item">,
): ScreenView {
  const notices = snapshot.skipped.map(
    (entry) =>
      `Partial results — ${entry.source}: ${reasonLabel(entry.reason)}. ${entry.message}`,
  );
  const actions: ScreenAction[] = [
    {
      id: "preview-selection",
      label: "Preview selected",
      enabled: selected.size > 0,
      confirm: false,
    },
  ];
  return {
    title: "Search skills, tools and belts",
    query: snapshot.text,
    notices,
    rows: snapshot.rows.map((row) => ({
      id: row.id,
      text: `${row.name} (${row.kind})`,
      detail: rowDetail(row),
      selected: selected.has(row.id),
    })),
    actions,
  };
}

/** Adapt picker search data to Pi's keyboard screen and return preview intents only. */
export function createSearchSelectionScreen(
  initialSnapshot: SearchSelectionSnapshot,
  emit: (event: SearchSelectionScreenEvent) => void,
): SearchSelectionScreen {
  let snapshot = initialSnapshot;
  const selected = new Map<string, "belt" | "item">();
  let screen: ReturnType<typeof createScreen>;

  const updateScreen = (): void =>
    screen.update(screenView(snapshot, selected));
  screen = createScreen(screenView(snapshot, selected), (event) => {
    if (event.type === "toggle") {
      const row = snapshot.rows.find(
        (candidate) => candidate.id === event.rowId,
      );
      if (row === undefined) return;
      if (selected.has(row.id)) {
        selected.delete(row.id);
      } else {
        const kind = row.kind === "belt" ? "belt" : "item";
        if (kind === "belt" || [...selected.values()].includes("belt")) {
          selected.clear();
        }
        selected.set(row.id, kind);
      }
      updateScreen();
      return;
    }
    if (event.type === "action" && event.actionId === "preview-selection") {
      const currentRows = new Map(snapshot.rows.map((row) => [row.id, row]));
      const active = [...selected]
        .map(([id, kind]) => ({ id, kind, row: currentRows.get(id) }))
        .filter((entry) => entry.row !== undefined);
      if (active.length === 1 && active[0]?.kind === "belt") {
        emit({
          type: "preview",
          snapshot,
          values: { action: ["view-belt"], belt: [active[0].id] },
        });
      } else if (
        active.length > 0 &&
        active.every((entry) => entry.kind === "item")
      ) {
        emit({
          type: "preview",
          snapshot,
          values: {
            action: ["pick-items"],
            item: active.map((entry) => entry.id),
          },
        });
      }
      return;
    }
    if (event.type === "query" || event.type === "close") emit(event);
  });

  return {
    screen,
    update(nextSnapshot) {
      snapshot = nextSnapshot;
      const available = new Map(
        nextSnapshot.rows.map(
          (row) => [row.id, row.kind === "belt" ? "belt" : "item"] as const,
        ),
      );
      for (const [id, kind] of selected) {
        if (available.get(id) !== kind) selected.delete(id);
      }
      updateScreen();
    },
  };
}
