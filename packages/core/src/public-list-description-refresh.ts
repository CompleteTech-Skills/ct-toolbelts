import { isDeepStrictEqual } from "node:util";
import { isListCurrent, type BeltList } from "./belt-list.ts";
import type { Belt } from "./belt-reader.ts";
import { searchTermKey } from "./index-search.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

type Listing = Pick<Belt, "version" | "description">;

export type PublicListDescriptionChange = {
  file: string;
  name: string;
  addedWords: string[];
  removedWords: string[];
} & (
  | { kind: "added"; current: Listing }
  | { kind: "removed"; previous: Listing }
  | {
      kind: "changed";
      previous: Listing;
      current: Listing;
      descriptionOnly: boolean;
      itemsChanged: boolean;
      versionChanged: boolean;
      otherMetadataChanged: boolean;
    }
);

export type PublicListDescriptionRefresh = {
  stale: boolean;
  changes: PublicListDescriptionChange[];
};

function byFile(text: string, label: string): Map<string, Belt> {
  if (typeof text !== "string") {
    throw new TypeError(`${label} public list must be a string`);
  }
  if (Buffer.byteLength(text) > PUBLIC_LIST_MAX_BYTES) {
    throw new RangeError(`${label} public list exceeds the 5 MiB reader limit`);
  }
  try {
    // The search projection omits items and whitespace-only descriptions.
    parsePublicBeltList(text);
    const list = JSON.parse(text) as BeltList;
    return new Map(list.belts.map(({ file, belt }) => [file, belt]));
  } catch (error) {
    throw new TypeError(
      `${label} public list is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function listing({ version, description }: Belt): Listing {
  return description === undefined ? { version } : { version, description };
}

function words(description?: string): Set<string> {
  const key = searchTermKey(description ?? "");
  return new Set(key ? key.split(" ") : []);
}

/**
 * Compare serialized public lists by file. Freshness covers the whole list,
 * while changes include only file additions, removals and exact description
 * edits. Word differences use the sorted, distinct keys from index search.
 */
export function comparePublicListDescriptionRefresh(
  previousText: string,
  rebuiltText: string,
): PublicListDescriptionRefresh {
  const previous = byFile(previousText, "Previous");
  const rebuilt = byFile(rebuiltText, "Rebuilt");
  const files = new Set([...previous.keys(), ...rebuilt.keys()]);
  const changes: PublicListDescriptionChange[] = [];

  for (const file of [...files].sort()) {
    const before = previous.get(file);
    const after = rebuilt.get(file);
    if (before && after && before.description === after.description) continue;

    const oldWords = words(before?.description);
    const newWords = words(after?.description);
    const delta = {
      file,
      addedWords: [...newWords].filter((word) => !oldWords.has(word)),
      removedWords: [...oldWords].filter((word) => !newWords.has(word)),
    };
    if (!before && after) {
      changes.push({
        ...delta,
        name: after.name,
        kind: "added",
        current: listing(after),
      });
    } else if (before && !after) {
      changes.push({
        ...delta,
        name: before.name,
        kind: "removed",
        previous: listing(before),
      });
    } else if (before && after) {
      const {
        items: oldItems,
        version: oldVersion,
        description: _old,
        ...oldMetadata
      } = before;
      const {
        items: newItems,
        version: newVersion,
        description: _new,
        ...newMetadata
      } = after;
      const itemsChanged = !isDeepStrictEqual(oldItems, newItems);
      const versionChanged = oldVersion !== newVersion;
      const otherMetadataChanged = !isDeepStrictEqual(oldMetadata, newMetadata);
      changes.push({
        ...delta,
        name: after.name,
        kind: "changed",
        previous: listing(before),
        current: listing(after),
        descriptionOnly:
          !itemsChanged && !versionChanged && !otherMetadataChanged,
        itemsChanged,
        versionChanged,
        otherMetadataChanged,
      });
    }
  }

  return { stale: !isListCurrent(previousText, rebuiltText), changes };
}
