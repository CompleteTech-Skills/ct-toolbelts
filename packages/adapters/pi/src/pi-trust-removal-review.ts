import type { TrustRow } from "../../../core/src/trust-settings.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiTrustRemovalProposal = { type: "remove"; key: string };

export type PiTrustRemovalReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(rows: readonly TrustRow[]): void;
  view(): {
    group: TrustRow["group"];
    rows: readonly ScreenRow[];
    selectedKey: string | null;
  };
};

const GROUPS: readonly {
  group: TrustRow["group"];
  title: string;
}[] = [
  { group: "approval", title: "Saved approvals" },
  { group: "provider", title: "Trusted providers" },
  { group: "source", title: "Trusted sources" },
  { group: "organization", title: "Marked organizations" },
];

function clean(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function rowDetail(row: TrustRow): string {
  if (row.membership !== null) {
    return `membership: ${clean(row.membership)}; removing unmarks the organization and removes its saved grants`;
  }
  let identity: unknown;
  try {
    identity = JSON.parse(row.key);
  } catch {
    identity = null;
  }
  const parts: string[] = [];
  if (Array.isArray(identity) && typeof identity[0] === "string") {
    parts.push(`scope: ${clean(identity[0])} (${clean(row.scopeId)})`);
    if (Array.isArray(identity[6]) && identity[6].length > 0) {
      parts.push(
        `operations: ${identity[6]
          .filter((op): op is string => typeof op === "string")
          .map(clean)
          .join(", ")}`,
      );
    }
    if (Array.isArray(identity[7]))
      parts.push(`observed versions: ${identity[7].length}`);
    if (identity[4] === false) parts.push("invalid");
  }
  if (row.setting !== null) parts.push(`setting: ${clean(row.setting)}`);
  if (row.version !== null) parts.push(`version: ${clean(row.version)}`);
  if (row.savedAt !== null) parts.push(`saved: ${clean(row.savedAt)}`);
  return parts.join(" · ");
}

function copyRows(rows: readonly TrustRow[]): TrustRow[] {
  return rows.map((row) => ({ ...row }));
}

/** A snapshot-only Pi keyboard review that emits an exact-row removal proposal. */
export function createPiTrustRemovalReview(
  initialRows: readonly TrustRow[],
  emit: (proposal: PiTrustRemovalProposal) => void,
): PiTrustRemovalReview {
  let rows = copyRows(initialRows);
  let groupIndex = 0;
  let selectedKey: string | null = null;
  let expandedKey: string | null = null;
  let closed = false;

  const groupRows = (): TrustRow[] => {
    const group = GROUPS[groupIndex]?.group ?? "approval";
    return rows.filter((row) => row.group === group);
  };

  function makeView(): ScreenView {
    const group = GROUPS[groupIndex] ?? GROUPS[0]!;
    const visible = groupRows();
    const screenRows = visible.map((row) => ({
      id: row.key,
      text: clean(row.label),
      ...(expandedKey === row.key ? { detail: rowDetail(row) } : {}),
      selected: selectedKey === row.key,
    }));
    return {
      title: `Review approvals and trust — ${group.title}`,
      query: "",
      notices:
        visible.length === 0
          ? [`${group.title}: no entries.`]
          : [
              "Space selects and expands a row. Removal requires a confirmed action.",
            ],
      rows: screenRows,
      actions: [
        {
          id: "previous-group",
          label: "Previous group",
          enabled: true,
          confirm: false,
        },
        {
          id: "next-group",
          label: "Next group",
          enabled: true,
          confirm: false,
        },
        {
          id: "remove-selected",
          label: "Propose removal of selected row",
          enabled:
            selectedKey !== null &&
            visible.some((row) => row.key === selectedKey),
          confirm: true,
        },
        { id: "cancel", label: "Cancel", enabled: true, confirm: false },
      ],
    };
  }

  let screen: ReturnType<typeof createScreen>;

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") {
      closed = true;
      return;
    }
    if (event.type === "toggle") {
      const row = groupRows().find(
        (candidate) => candidate.key === event.rowId,
      );
      if (row === undefined) return;
      selectedKey = selectedKey === row.key ? null : row.key;
      expandedKey = expandedKey === row.key ? null : row.key;
      screen.update(makeView());
      return;
    }
    if (event.type !== "action") return;
    if (
      event.actionId === "previous-group" ||
      event.actionId === "next-group"
    ) {
      const delta = event.actionId === "next-group" ? 1 : -1;
      groupIndex = (groupIndex + delta + GROUPS.length) % GROUPS.length;
      screen.update(makeView());
      return;
    }
    if (event.actionId === "remove-selected" && selectedKey !== null) {
      const selected = groupRows().find((row) => row.key === selectedKey);
      if (selected !== undefined) emit({ type: "remove", key: selected.key });
      return;
    }
    if (event.actionId === "cancel") closed = true;
  }

  screen = createScreen(makeView(), onEvent);
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => {
      if (!closed) screen.handleInput(data);
    },
    refresh: (snapshot) => {
      rows = copyRows(snapshot);
      if (selectedKey !== null && !rows.some((row) => row.key === selectedKey))
        selectedKey = null;
      if (expandedKey !== null && !rows.some((row) => row.key === expandedKey))
        expandedKey = null;
      screen.update(makeView());
    },
    view: () => ({
      group: GROUPS[groupIndex]?.group ?? "approval",
      rows: makeView().rows,
      selectedKey,
    }),
  };
}
