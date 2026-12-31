import type { UpdateNotice } from "../../../core/src/update-notice.ts";
import {
  createLongRowInspection,
  type LongRowInspection,
} from "./pi-long-row-inspection.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

export type PiUpdateNoticeDetails = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(notices: readonly UpdateNotice[]): void;
};

type Change = Omit<UpdateNotice, "changedFields" | "text"> & {
  changedFields: Set<string>;
};

function changesById(notices: readonly UpdateNotice[]): Map<string, Change> {
  const changes = new Map<string, Change>();
  for (const notice of notices) {
    // Field evidence can be refreshed without changing the fingerprint pair.
    const id = JSON.stringify([
      notice.kind,
      notice.name,
      notice.server,
      notice.changesUrl,
      notice.previousVersion,
      notice.currentVersion,
    ]);
    let change = changes.get(id);
    if (!change) {
      change = { ...notice, changedFields: new Set<string>() };
      changes.set(id, change);
    }
    for (const field of notice.changedFields) change.changedFields.add(field);
  }
  return changes;
}

function compact(value: string): string {
  const chars = [...value];
  return chars.length <= 24
    ? value
    : chars.slice(0, 12).join("") + "…" + chars.slice(-10).join("");
}

// Show the first differing digits even when both ends of the hashes match.
function versions(notice: Change): string {
  const previous = notice.previousVersion.replace(/^sha256:/, "");
  const current = notice.currentVersion.replace(/^sha256:/, "");
  let start = 0;
  while (start < previous.length && previous[start] === current[start]) start++;
  start = Math.max(0, start - 3);
  function excerpt(value: string): string {
    return (
      (start ? "…" : "") +
      value.slice(start, start + 7) +
      (value.length > start + 7 ? "…" : "")
    );
  }
  return `${excerpt(previous)} → ${excerpt(current)}`;
}

function listView(changes: Map<string, Change>, removed = false): ScreenView {
  const notices = [];
  if (removed) notices.push("That update warning is no longer available.");
  if (!changes.size) notices.push("No update warnings.");
  return {
    title: "Update warnings",
    query: "",
    notices,
    rows: Array.from(changes, ([id, notice]) => {
      const source =
        notice.kind === "tool"
          ? notice.server
          : notice.changesUrl?.match(
              /^https:\/\/github\.com\/([^/]+\/[^/]+)\/compare\//,
            )?.[1];
      return {
        id,
        text: `${notice.kind} ${compact(notice.name)}${source ? " · " + compact(source) : ""}`,
        detail: versions(notice),
        selected: false,
      };
    }),
    actions: [
      {
        id: "inspect",
        label: "Inspect change",
        enabled: changes.size > 0,
        confirm: false,
      },
    ],
  };
}

// The inspector displays its row ID in the header. Keep the full key private.
const DETAIL_ID = "Update";
function detailView(notice: Change): ScreenView {
  const tool = notice.kind === "tool";
  const text = tool
    ? `Tool: ${notice.name} · Server: ${notice.server ?? "unknown"}`
    : `Skill: ${notice.name}`;
  let comparison = "No comparison is available.";
  if (tool && notice.changedFields.size) {
    comparison = `Changed fields: ${[...notice.changedFields].join(", ")}`;
  } else if (!tool && notice.changesUrl) {
    comparison = `Changes: ${notice.changesUrl}`;
  }
  const detail = `Previous: ${notice.previousVersion} · Current: ${notice.currentVersion} · ${comparison}`;
  return {
    title: "Update warning",
    query: "",
    notices: [],
    rows: [{ id: DETAIL_ID, text, detail, selected: false }],
    actions: [],
  };
}

/** Read-only keyboard inspection of soft warnings already supplied by core. */
export function createPiUpdateNoticeDetails(
  initial: readonly UpdateNotice[],
  emit: (intent: { type: "close" }) => void = () => {},
): PiUpdateNoticeDetails {
  let changes = changesById(initial);
  let open: { id: string; inspection: LongRowInspection } | null = null;
  const screen = createScreen(listView(changes), onEvent);
  screen.handleInput("\t"); // Start on the warnings, ready for arrow keys.

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") {
      emit(event);
      return;
    }
    if (event.type !== "action" && event.type !== "toggle") return;
    const id = event.rowId;
    if (id === null) return;
    const notice = changes.get(id);
    if (!notice) return;
    open = {
      id,
      inspection: createLongRowInspection(detailView(notice), DETAIL_ID, () => {
        open = null;
        screen.update(listView(changes));
      }),
    };
  }

  return {
    render: (width) => (open?.inspection ?? screen).render(width),
    handleInput(data) {
      if (open) {
        open.inspection.handleInput(data);
        return;
      }
      // Allow direct arrows and Enter as well as Pi's Tab navigation.
      if (data === "\x1b[A" || data === "\x1b[B" || data === "\r") {
        screen.focusQuery();
        screen.handleInput(data === "\r" ? "\x1b[Z" : "\t");
      }
      screen.handleInput(data);
    },
    refresh(notices) {
      const wasEmpty = changes.size === 0;
      changes = changesById(notices);
      const current = open && changes.get(open.id);
      const removed = open !== null && !current;
      if (open && current) open.inspection.refresh(detailView(current));
      else open = null;
      const view = listView(changes, removed);
      screen.update({
        ...view,
        focusRowId: removed || wasEmpty ? view.rows[0]?.id : undefined,
      });
    },
  };
}
