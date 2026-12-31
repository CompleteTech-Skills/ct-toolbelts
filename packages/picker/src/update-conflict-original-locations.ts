/** Read-only companion to updateBeltView. All positions are one-based. */
import { readBelt, type BeltItem } from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import { qualifiedSkillLabel } from "../../core/src/distinct-belt-item-summary.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type Position = {
  readonly itemPosition: number | null;
  readonly toolPosition: number | null;
};

type IncomingPosition = Position & { readonly itemPosition: number };

type Match = {
  readonly kind: "skill" | "tool" | "tool-server";
  readonly identity: string;
  readonly original: Position;
  readonly incoming: readonly IncomingPosition[];
};

export type UpdateConflictLocation = {
  readonly label: string;
  readonly matches: readonly Match[];
  /** The supplied additions cannot assign these candidates to a specific row. */
  readonly ambiguous?: true;
};

function itemKey(item: BeltItem): string {
  return item.kind === "skill" ? `${item.repo}\0${item.path}` : item.server;
}

type LocatedItem = { item: BeltItem; itemPosition: number };

function indexItems(items: readonly BeltItem[]): Map<string, LocatedItem[]> {
  const index = new Map<string, LocatedItem[]>();
  for (const [i, item] of items.entries()) {
    const key = itemKey(item);
    const entries = index.get(key) ?? [];
    entries.push({ item, itemPosition: i + 1 });
    index.set(key, entries);
  }
  return index;
}

function originalPosition(
  source: LocatedItem | undefined,
  toolName: string | undefined,
): Position {
  const itemPosition = source?.itemPosition ?? null;
  if (source?.item.kind === "tool" && toolName !== undefined) {
    const index = source.item.tools.findIndex((tool) => tool.name === toolName);
    if (index >= 0) return { itemPosition, toolPosition: index + 1 };
  }
  return { itemPosition, toolPosition: null };
}

// Ask the core merger about each occurrence separately. Its normal summary
// collapses duplicates, and an exact repeat must not inherit a sibling's conflict.
function incomingPositions(
  retained: BeltItem,
  toolName: string | undefined,
  candidates: readonly LocatedItem[],
): IncomingPosition[] {
  // Limit each comparison to the relevant tool, including an empty
  // retained group if the conflict is with the server origin alone.
  const baseline =
    retained.kind === "tool"
      ? {
          ...retained,
          tools: retained.tools.filter((tool) => tool.name === toolName),
        }
      : retained;
  const positions: IncomingPosition[] = [];
  for (const { item, itemPosition } of candidates) {
    if (item.kind === "tool" && item.tools.length > 0) {
      for (const [index, tool] of item.tools.entries()) {
        if (tool.name !== toolName) continue;
        const single = { ...item, tools: [tool] };
        if (mergeBeltItems([baseline], [single]).conflicts.length > 0) {
          positions.push({ itemPosition, toolPosition: index + 1 });
        }
      }
    } else if (
      toolName === undefined &&
      mergeBeltItems([baseline], [item]).conflicts.length > 0
    ) {
      positions.push({ itemPosition, toolPosition: null });
    }
  }
  return positions;
}

type FirstConflict = {
  label: string;
  position: IncomingPosition;
  indices: readonly number[];
};

function outOfOrderLabels(observed: FirstConflict[]): Set<string> {
  observed.sort(
    ({ position: a }, { position: b }) =>
      a.itemPosition - b.itemPosition ||
      (a.toolPosition ?? 0) - (b.toolPosition ?? 0),
  );
  // Take the earliest matching row to leave every later conflict as much
  // room as possible. Scan backwards too to catch both sides of a mismatch.
  const inconsistent = new Set<string>();
  let previous = -1;
  for (const { label, indices } of observed) {
    const index = indices.find((i) => i > previous);
    if (index === undefined) inconsistent.add(label);
    else previous = index;
  }
  let next = Infinity;
  for (const { label, indices } of observed.toReversed()) {
    const index = indices.findLast((i) => i < next);
    if (index === undefined) inconsistent.add(label);
    else next = index;
  }
  return inconsistent;
}

/** Use the offer for labels and retained identities, never for original offsets. */
export function updateConflictOriginalLocations(
  offer: BeltUpdateOffer,
  additions: readonly BeltItem[],
): readonly UpdateConflictLocation[] {
  if (!offer.conflicts.length) return [];
  const parsed = readBelt(
    offer.entry.text,
    offer.entry.origin === "imported" ? "portable" : "local",
  );
  const originals = indexItems(parsed.ok ? parsed.belt.items : []);
  const incoming = indexItems(additions);

  const indicesByLabel = new Map<string, number[]>();
  for (const [index, label] of offer.conflicts.entries()) {
    const indices = indicesByLabel.get(label) ?? [];
    indices.push(index);
    indicesByLabel.set(label, indices);
  }

  // Distinct offers qualify gains and conflicts of a given skill name together.
  // Its bare label then belongs to the server, even with missing additions.
  const labels = new Set([...offer.gained, ...offer.conflicts]);
  const qualifiedNames = new Set<string>();
  for (const item of offer.items) {
    if (item.kind === "skill" && labels.has(qualifiedSkillLabel(item))) {
      qualifiedNames.add(item.name);
    }
  }

  const rows: UpdateConflictLocation[] = [];
  const repeated = new Map<string, Match[]>();
  const observed: FirstConflict[] = [];
  for (const [label, indices] of indicesByLabel) {
    const matches: Match[] = [];
    for (const item of offer.items) {
      let toolName: string | undefined;
      if (item.kind === "skill") {
        const skillLabel = qualifiedNames.has(item.name)
          ? qualifiedSkillLabel(item)
          : item.name;
        if (label !== skillLabel) continue;
      } else if (label !== item.server) {
        if (!label.startsWith(`${item.server}/`)) continue;
        // A changed server origin can block even a previously unseen tool.
        toolName = label.slice(item.server.length + 1);
      }
      const key = itemKey(item);
      matches.push({
        kind:
          item.kind === "skill"
            ? "skill"
            : toolName === undefined
              ? "tool-server"
              : "tool",
        identity: item.kind === "skill" ? qualifiedSkillLabel(item) : label,
        original: originalPosition(originals.get(key)?.[0], toolName),
        incoming: incomingPositions(item, toolName, incoming.get(key) ?? []),
      });
    }
    const confirmed = matches.filter((match) => match.incoming.length > 0);
    // Each first conflict needs an actual row of this label, leaving enough
    // rows on either side for the other confirmed identities.
    const ordered = confirmed.toSorted(
      (a, b) => a.incoming[0].itemPosition - b.incoming[0].itemPosition,
    );
    const missing = indices.length - ordered.length;
    if (missing >= 0) {
      for (const [offset, match] of ordered.entries()) {
        observed.push({
          label,
          position: match.incoming[0],
          indices: indices.slice(offset, offset + missing + 1),
        });
      }
    }

    if (indices.length === 1) {
      // Plain offers group all conflicts with the same display label.
      rows[indices[0]] = {
        label,
        matches: confirmed.length ? confirmed : matches,
      };
      continue;
    }

    // Distinct offers qualify conflicting namesake skills, but a skill and
    // a server can still share a label. Each retained identity has one match.
    const confirmedKinds = new Set(confirmed.map((match) => match.kind));
    if (
      confirmed.length !== indices.length ||
      confirmedKinds.size !== indices.length
    ) {
      // The bare pair has just one skill slot. Keep unconfirmed candidates
      // only for a kind whose conflict is still missing.
      const candidates = matches.filter(
        (match) => match.incoming.length || !confirmedKinds.has(match.kind),
      );
      for (const index of indices)
        rows[index] = { label, matches: candidates, ambiguous: true };
      continue;
    }
    repeated.set(label, confirmed);
    for (const [offset, index] of indices.entries()) {
      rows[index] = { label, matches: [ordered[offset]] };
    }
  }

  if (!repeated.size) return rows;
  const inconsistent = outOfOrderLabels(observed);
  for (const [label, indices] of indicesByLabel) {
    const matches = repeated.get(label);
    if (matches && inconsistent.has(label)) {
      for (const index of indices)
        rows[index] = { label, matches, ambiguous: true };
    }
  }
  return rows;
}

function renderMatch(match: Match): ViewNode {
  const tool = (position: Position) =>
    match.kind === "tool"
      ? `, tool ${position.toolPosition ?? "position unresolved"}`
      : "";
  return el(
    "li",
    {},
    ...(match.kind === "skill" ? [el("code", {}, match.identity)] : []),
    el(
      "p",
      {},
      `Original item ${match.original.itemPosition ?? "position unresolved"}${tool(match.original)}`,
    ),
    ...(match.incoming.length
      ? match.incoming.map((position) =>
          el("p", {}, `Addition ${position.itemPosition}${tool(position)}`),
        )
      : [el("p", {}, "Addition position unresolved")]),
  );
}

function renderConflict({
  label,
  matches,
  ambiguous,
}: UpdateConflictLocation): ViewNode {
  const details: ViewNode[] = [];
  if (
    ambiguous ||
    (matches.length > 1 && matches.every((match) => !match.incoming.length))
  ) {
    details.push(
      el(
        "p",
        {},
        "Possible originals share this label. The supplied additions do not show which conflict belongs to this row.",
      ),
    );
  }
  if (matches.length === 0) {
    details.push(
      el(
        "p",
        {},
        "Original item position unresolved. Addition position unresolved.",
      ),
    );
  } else {
    details.push(el("ul", {}, ...matches.map(renderMatch)));
  }
  return el("section", {}, el("h3", {}, label), ...details);
}

export function updateConflictOriginalLocationsView(
  offer: BeltUpdateOffer,
  additions: readonly BeltItem[],
): PickerView {
  const rows = updateConflictOriginalLocations(offer, additions);
  const body: ViewNode[] = [];
  if (rows.length) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Conflict locations"),
        ...rows.map(renderConflict),
      ),
    );
  }
  return { title: "Belt update review", body, announcement: null };
}
