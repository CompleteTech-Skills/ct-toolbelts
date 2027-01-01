/** Read-only companion to updateBeltView. All positions are one-based. */
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  readBelt,
  type Belt,
  type BeltItem,
} from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import { qualifiedSkillLabel } from "../../core/src/distinct-belt-item-summary.ts";
import { offerDistinctBeltUpdate } from "../../core/src/distinct-belt-update-offer.ts";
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
  /** The offer does not identify which candidate belongs to this row. */
  readonly ambiguous?: true;
};

type LocationOffer = BeltUpdateOffer & {
  readonly conflictIdentities?: readonly string[];
};

type OfferMode = "plain" | "distinct";

/** Capture conflict order while the complete set of additions is available.
 * The positions themselves always come from the lists supplied at review.
 */
export function offerDistinctBeltUpdateWithLocations(
  entry: LibraryEntry,
  belt: Belt,
  added: readonly BeltItem[],
): LocationOffer | null {
  const offer = offerDistinctBeltUpdate(entry, belt, added);
  if (!offer || !offer.conflicts.length) return offer;

  // The merger compares skills by repository and path, but deduplicates
  // conflict labels by name. Use each skill's full identity as its name in
  // this pass so it cannot collapse with another skill or a server.
  const identify = (item: BeltItem): BeltItem =>
    item.kind === "skill" ? { ...item, name: qualifiedSkillLabel(item) } : item;
  const { conflicts } = mergeBeltItems(
    belt.items.map(identify),
    added.map(identify),
  );
  return { ...offer, conflictIdentities: conflicts };
}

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

/** Use the offer for labels and retained identities, never for original offsets.
 * Pass "plain" for offerBeltUpdate or "distinct" for offerDistinctBeltUpdate.
 * Omit the mode if unknown. Both can produce identical unqualified labels.
 */
export function updateConflictOriginalLocations(
  offer: LocationOffer,
  additions: readonly BeltItem[],
  offerMode?: OfferMode,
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
  const skillCounts = new Map<string, number>();
  for (const item of offer.items) {
    if (item.kind !== "skill") continue;
    skillCounts.set(item.name, (skillCounts.get(item.name) ?? 0) + 1);
    if (labels.has(qualifiedSkillLabel(item))) qualifiedNames.add(item.name);
  }

  // Distinct offers give each gained item a label. They also qualify a
  // single gain sharing another skill's name unless that name conflicts.
  const plainOnlyGains =
    offer.gainedItems.length > offer.gained.length ||
    offer.gained.some(
      (label) =>
        (skillCounts.get(label) ?? 0) > 1 && !indicesByLabel.has(label),
    );
  const identities = offer.conflictIdentities;
  let mode = offerMode;
  if (
    identities !== undefined ||
    qualifiedNames.size > 0 ||
    indicesByLabel.size < offer.conflicts.length
  ) {
    mode = "distinct";
  } else if (mode === undefined && plainOnlyGains) {
    mode = "plain";
  }

  const gains = new Set(offer.gained);
  const rows: UpdateConflictLocation[] = [];
  for (const [label, indices] of indicesByLabel) {
    // With several merged skills of this name, the distinct summary would
    // qualify a gain unless a skill also conflicted. A single bare row must
    // therefore be that skill, even when its addition is missing.
    const skillOnlyIfDistinct =
      indices.length === 1 &&
      gains.has(label) &&
      (skillCounts.get(label) ?? 0) > 1;
    const matches: Match[] = [];
    for (const item of offer.items) {
      let toolName: string | undefined;
      if (item.kind === "skill") {
        const skillLabel = qualifiedNames.has(item.name)
          ? qualifiedSkillLabel(item)
          : item.name;
        if (label !== skillLabel) continue;
      } else if (label === item.server) {
        if (mode === "distinct" && skillOnlyIfDistinct) continue;
      } else {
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
    if (identities?.length === offer.conflicts.length) {
      const ordered = indices.map((index) =>
        matches.find((match) => match.identity === identities[index]),
      );
      if (
        ordered.every((match) => match !== undefined) &&
        new Set(ordered).size === indices.length
      ) {
        for (const [offset, index] of indices.entries()) {
          rows[index] = { label, matches: [ordered[offset]] };
        }
        continue;
      }
    }

    const confirmed = matches.filter((match) => match.incoming.length > 0);
    if (indices.length === 1) {
      // With unknown mode a server-only match may explain a plain offer
      // while a distinct offer would still need a missing skill addition.
      const serverInconclusive =
        mode === undefined &&
        skillOnlyIfDistinct &&
        !confirmed.some((match) => match.kind === "skill");
      const candidates =
        confirmed.length && !serverInconclusive ? confirmed : matches;
      // Only a plain offer can group several confirmed identities in one row.
      const ambiguous =
        candidates.length > 1 && (mode !== "plain" || confirmed.length === 0);
      rows[indices[0]] = {
        label,
        matches: candidates,
        ...(ambiguous ? { ambiguous: true } : {}),
      };
      continue;
    }

    // A later occurrence can replace an omitted first conflict without
    // changing any display label. Without recorded order, both rows are
    // ambiguous. A confirmed skill still rules out other namesake skills.
    const confirmedKinds = new Set(confirmed.map((match) => match.kind));
    const candidates = matches.filter(
      (match) => match.incoming.length || !confirmedKinds.has(match.kind),
    );
    for (const index of indices)
      rows[index] = { label, matches: candidates, ambiguous: true };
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
  if (ambiguous) {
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
  offer: LocationOffer,
  additions: readonly BeltItem[],
  offerMode?: OfferMode,
): PickerView {
  const rows = updateConflictOriginalLocations(offer, additions, offerMode);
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
