import type {
  BeltUpdateLibrary,
  BeltUpdateOffer,
} from "./belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "./distinct-belt-update-offer.ts";
import type { LibraryEntry } from "./belt-library.ts";
import { readBelt } from "./belt-reader.ts";
import { addedItems } from "./save-question-timing.ts";
import type { ItemRef, SessionEvent } from "./session-events.ts";
import type { BeltItem } from "./belt-reader.ts";

export type SessionBeltItem = { ref: ItemRef; item: BeltItem };

export type UpdateFromSessionResult =
  | { status: "offered"; offer: BeltUpdateOffer }
  | { status: "no-gains" }
  | { status: "missing-belt" }
  | { status: "changed"; loadedVersion: string; currentVersion: string }
  | { status: "missing-metadata"; refs: ItemRef[] };

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function entryBelt(entry: LibraryEntry) {
  const mode = entry.origin === "imported" ? "portable" : "local";
  const result = readBelt(entry.text, mode);
  if (
    !result.ok ||
    result.belt.name !== entry.name ||
    result.belt.version !== entry.version
  ) {
    return undefined;
  }
  return result.belt;
}

/** Propose additions to the exact library belt represented by a loaded snapshot. */
export async function offerUpdateFromSession(o: {
  library: Pick<BeltUpdateLibrary, "get">;
  loaded: { id: string; version: string };
  beltItems: readonly ItemRef[];
  events: readonly SessionEvent[];
  candidates: readonly SessionBeltItem[];
}): Promise<UpdateFromSessionResult> {
  const entry = await o.library.get(o.loaded.id);
  if (entry === undefined || entry.id !== o.loaded.id) {
    return { status: "missing-belt" };
  }
  if (entry.version !== o.loaded.version) {
    return {
      status: "changed",
      loadedVersion: o.loaded.version,
      currentVersion: entry.version,
    };
  }

  const belt = entryBelt(entry);
  if (belt === undefined) return { status: "missing-belt" };

  const additions = addedItems(o.events, o.beltItems);
  const byRef = new Map<string, BeltItem>();
  const ambiguous = new Set<string>();
  for (const candidate of o.candidates) {
    const key = refKey(candidate.ref);
    if (candidate.ref.kind !== candidate.item.kind) continue;
    if (candidate.item.kind === "tool" && candidate.item.tools.length !== 1)
      continue;
    if (byRef.has(key)) ambiguous.add(key);
    else byRef.set(key, candidate.item);
  }

  const missing = additions.filter((ref) => {
    const key = refKey(ref);
    return !byRef.has(key) || ambiguous.has(key);
  });
  if (missing.length > 0) return { status: "missing-metadata", refs: missing };

  const offer = offerDistinctBeltUpdate(
    entry,
    belt,
    additions.map((ref) => byRef.get(refKey(ref))!),
  );
  return offer === null ? { status: "no-gains" } : { status: "offered", offer };
}
