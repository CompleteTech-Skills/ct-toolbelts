import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "../../../picker/src/belt-approval.ts";
import {
  createLongRowInspection,
  type LongRowInspection,
} from "./pi-long-row-inspection.ts";
import type { ScreenRow, ScreenView } from "./screen.ts";

type Sections = ReturnType<typeof sortForApproval>;
const sections = ["ask", "covered", "blocked"] as const;
const labels = {
  ask: "Needs approval",
  covered: "Covered",
  blocked: "Blocked",
};

type ItemRow = ScreenRow & {
  section: keyof Sections;
  provider: string | null;
  version: string;
};
type ReviewRow = ItemRow | (ScreenRow & { section: "provider" });
type ReviewView = Omit<ScreenView, "rows"> & { rows: readonly ReviewRow[] };

export type BeltReviewKeyboardIntent =
  | {
      type: "navigate";
      requestId: string;
      rowId: string;
      mode: "review" | "details";
    }
  | { type: "return"; requestId: string };

export type BeltReviewKeyboardGroups = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(request: ApprovalRequest): void;
  view(): ReviewView;
};

function originText({ kind, origin }: ApprovalItem): string {
  if (kind === "skill" && origin?.kind === "skill")
    return `Repository: ${origin.repo} | Folder: ${origin.path}`;
  if (kind === "tool" && origin?.kind === "tool")
    return `Server: ${origin.server}`;
  return "Origin not provided";
}

function itemRow(item: ApprovalItem, section: keyof Sections): ItemRow {
  const { outcome, reason } = item.decision;
  const details = [
    `Version: ${item.version}`,
    `Trust: ${item.trust}`,
    `Flags: ${item.flags.length ? item.flags.join(", ") : "none"}`,
    originText(item),
  ];
  if (section === "blocked" || outcome === "soft-warning")
    details.unshift(`${outcome}: ${reason}`);
  return {
    id: `item:${item.id}`,
    section,
    provider: item.provider,
    version: item.version,
    text: `[${labels[section]}] ${item.kind}: ${item.name}`,
    detail: details.join(" | "),
    selected: false,
  };
}

function totals({ ask, covered, blocked }: Sections): string {
  return `Total: ${ask.length + covered.length + blocked.length} | Questions: ${ask.length} | Covered: ${covered.length} | Blocked: ${blocked.length}`;
}

// Keep only display values and stable identities from the supplied request.
function buildReview({ requestId, belt, items }: ApprovalRequest) {
  const sorted = sortForApproval(items);
  const names = providerDisplayLabels(items);
  const groups = new Map<string | null, Sections>();
  const ids = new Set<string>();
  for (const section of sections) {
    for (const item of sorted[section]) {
      if (ids.has(item.id)) throw new RangeError("Duplicate approval item id");
      ids.add(item.id);
      let group = groups.get(item.provider);
      if (!group) {
        group = { ask: [], covered: [], blocked: [] };
        groups.set(item.provider, group);
      }
      group[section].push(item);
    }
  }

  const rows: ReviewRow[] = [];
  const entries: ItemRow[] = [];
  const starts: number[] = [];
  const providers = [...groups.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
  });
  for (const provider of providers) {
    const group = groups.get(provider)!;
    starts.push(entries.length);
    rows.push({
      id: `provider:${JSON.stringify(provider)}`,
      section: "provider",
      text: names.get(providerGroupKey(provider))!,
      detail: totals(group),
      selected: false,
    });
    for (const section of sections) {
      for (const item of group[section]) {
        const row = itemRow(item, section);
        rows.push(row);
        entries.push(row);
      }
    }
  }
  const notices = [totals(sorted)];
  if (!items.length) notices.push("No items to review.");
  else if (!sorted.ask.length) notices.push("No outstanding questions.");
  const view: ReviewView = {
    title: `Review belt: ${belt} (read only)`,
    notices,
    rows,
    actions: [],
    query: "",
  };
  return {
    requestId,
    belt,
    view,
    entries,
    starts,
    names,
    initial: Math.max(
      0,
      entries.findIndex((row) => row.section === "ask"),
    ),
  };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const wide =
  /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\ufe0f]/u;

// The generic Pi screen offers query editing and checkboxes. This list only
// has a reading cursor, so render it without those controls or their shortcuts.
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  const clean = text.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    " ",
  );
  // Prefer breaks between fields. Only split an individual field if it
  // cannot fit on a line by itself, e.g. a full tool fingerprint.
  for (const field of clean.split(" | ")) {
    let part = "";
    let columns = 0;
    for (const { segment } of graphemes.segment(field)) {
      const size = wide.test(segment) ? 2 : 1;
      if (columns && columns + size > width) {
        if (used) lines.push(line);
        lines.push(part);
        line = part = "";
        used = columns = 0;
      }
      part += size > width ? "?" : segment;
      columns += Math.min(width, size);
    }
    if (used && used + 3 + columns <= width) {
      line += " | " + part;
      used += 3 + columns;
    } else {
      if (used) lines.push(line);
      line = part;
      used = columns;
    }
  }
  lines.push(line);
  return lines;
}

export function createBeltReviewKeyboardGroups(
  initial: ApprovalRequest,
  emit: (intent: BeltReviewKeyboardIntent) => void,
): BeltReviewKeyboardGroups {
  let review = buildReview(initial);
  let index = review.initial;
  let reader: LongRowInspection | undefined;

  function navigate(row: ItemRow) {
    emit({
      type: "navigate",
      requestId: review.requestId,
      rowId: row.id,
      mode: reader ? "details" : "review",
    });
  }

  function detailView(row: ItemRow): ScreenView {
    const provider = review.names.get(providerGroupKey(row.provider));
    return {
      ...review.view,
      rows: [{ ...row, text: `${row.text} | Provider: ${provider}` }],
    };
  }

  function handleInput(data: string) {
    if (reader) return reader.handleInput(data);
    if (data === "\x1b") {
      emit({ type: "return", requestId: review.requestId });
      return;
    }
    const { entries, starts } = review;
    const current = entries[index];
    if (!current) return;
    let next = index;
    switch (data) {
      case "\x1b[A":
        next--;
        break;
      case "\x1b[B":
        next++;
        break;
      case "\x1b[H":
      case "\x1b[1~":
        next = 0;
        break;
      case "\x1b[F":
      case "\x1b[4~":
        next = entries.length - 1;
        break;
      case "\x1b[D":
      case "\x1b[Z":
      case "\x1b[C":
      case "\t": {
        const delta = data === "\x1b[C" || data === "\t" ? 1 : -1;
        const group = starts.findLastIndex((start) => start <= index);
        next = starts[group + delta] ?? index;
        break;
      }
      case "\r":
        reader = createLongRowInspection(
          detailView(current),
          current.id,
          () => {
            reader = undefined;
            navigate(review.entries[index]);
          },
        );
        navigate(current);
        return;
      default:
        return;
    }
    if (next !== index && entries[next]) {
      index = next;
      navigate(entries[index]);
    }
  }

  function refresh(request: ApprovalRequest) {
    const next = buildReview(request);
    const previous =
      review.belt === next.belt ? review.entries[index] : undefined;
    review = next;
    index = previous
      ? next.entries.findIndex((row) => row.id === previous.id)
      : -1;
    if (index >= 0) {
      if (reader) {
        const row = next.entries[index];
        reader.refresh(detailView(row));
        // New status or version information must be visible after a refresh.
        if (
          previous?.text !== row.text ||
          previous.detail !== row.detail ||
          previous.provider !== row.provider
        )
          reader.handleInput("\x1b[H");
      }
      return;
    }
    // Never transfer an open inspection to a different item at the same position.
    reader = undefined;
    index = previous
      ? next.entries.findIndex((row) => row.provider === previous.provider)
      : -1;
    if (index < 0) index = next.initial;
  }

  function render(width: number): string[] {
    if (reader) return reader.render(width);
    const { view, entries } = review;
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const lines = [view.title, ...view.notices].flatMap((line) =>
      wrap(line, columns),
    );
    const indent = columns >= 16 ? "    " : "";
    for (const row of view.rows) {
      if (row.section === "provider") {
        lines.push("", ...wrap(`${row.text} - ${row.detail}`, columns));
        continue;
      }
      const marker = row === entries[index] ? "> " : "  ";
      lines.push(...wrap(marker + row.text, columns));
      for (const line of wrap(row.detail ?? "", columns - indent.length)) {
        lines.push(indent + line);
      }
    }
    const help = entries.length
      ? "Left/Right or Shift-Tab/Tab: provider | Up/Down: item | Home/End: first/last | Enter: details | Esc: return"
      : "Esc: return";
    return [...lines, "", ...wrap(help, columns)];
  }

  return {
    render,
    handleInput,
    refresh,
    view: () => ({
      ...structuredClone(review.view),
      focusRowId: review.entries[index]?.id,
    }),
  };
}
