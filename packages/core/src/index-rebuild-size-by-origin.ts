import type { IndexEntry } from "./index-entry.ts";
import { openLocalIndex, type IndexFile } from "./local-index.ts";

export type IndexScopeInventory = {
  scope: string;
  entries: readonly IndexEntry[];
};

export type IndexScopeSizeAttribution = {
  scope: string;
  bytesWithoutScope: number;
  bytesWithoutScopeDifference: number;
  uniqueSearchEntriesLost: number;
  entriesStillSuppliedElsewhere: number;
};

export type IndexRebuildSizeByOrigin = {
  fullBytes: number;
  scopes: IndexScopeSizeAttribution[];
};

function measuredFile(): IndexFile & { getBytes(): number } {
  let text: string | undefined;
  let bytes = 0;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
      bytes = new TextEncoder().encode(next).byteLength;
    },
    getBytes() {
      return bytes;
    },
  };
}

/** Measure each complete scope's contribution to the serialized local index. */
export async function measureIndexRebuildSizeByOrigin(
  inventories: readonly IndexScopeInventory[],
): Promise<IndexRebuildSizeByOrigin> {
  if (!Array.isArray(inventories)) {
    throw new TypeError("inventories must be an array");
  }
  const validatedInventories = inventories as readonly IndexScopeInventory[];
  const seen = new Set<string>();
  for (const inventory of validatedInventories) {
    if (
      inventory === null ||
      typeof inventory !== "object" ||
      Array.isArray(inventory)
    ) {
      throw new TypeError("inventory must be an object");
    }
    if (typeof inventory.scope !== "string" || inventory.scope.trim() === "") {
      throw new TypeError("scope must be a non-empty string");
    }
    if (seen.has(inventory.scope)) {
      throw new TypeError(`duplicate scope: ${inventory.scope}`);
    }
    if (!Array.isArray(inventory.entries)) {
      throw new TypeError(`entries for ${inventory.scope} must be an array`);
    }
    seen.add(inventory.scope);
  }

  const fullFile = measuredFile();
  const fullIndex = await openLocalIndex(fullFile);
  if (validatedInventories.length === 0) {
    await fullIndex.replaceScope("__measurement_empty__", []);
  } else {
    await fullIndex.replaceScopes(validatedInventories);
  }
  const fullBytes = fullFile.getBytes();
  const fullIds = new Set(fullIndex.all().map(({ id }) => id));

  const scopes: IndexScopeSizeAttribution[] = [];
  for (const omitted of validatedInventories) {
    const variantFile = measuredFile();
    const variantIndex = await openLocalIndex(variantFile);
    const remainingInventories = validatedInventories.filter(
      ({ scope }) => scope !== omitted.scope,
    );
    if (remainingInventories.length === 0) {
      await variantIndex.replaceScope("__measurement_empty__", []);
    } else {
      await variantIndex.replaceScopes(remainingInventories);
    }
    // Count only after reopening the serialized variant, matching persisted data.
    const reopened = await openLocalIndex(variantFile);
    const remainingIds = new Set(reopened.all().map(({ id }) => id));
    const elsewhereIds = new Set(
      validatedInventories
        .filter(({ scope }) => scope !== omitted.scope)
        .flatMap(({ entries }) => entries)
        .filter(({ mayBeSaved }) => mayBeSaved)
        .map(({ id }) => id),
    );
    const searchableScopeIds = new Set(
      omitted.entries
        .filter(({ mayBeSaved }) => mayBeSaved)
        .map(({ id }) => id)
        .filter((id) => fullIds.has(id)),
    );
    const entriesStillSuppliedElsewhere = [...searchableScopeIds].filter(
      (id) => elsewhereIds.has(id) && remainingIds.has(id),
    ).length;
    const uniqueSearchEntriesLost = [...searchableScopeIds].filter(
      (id) => !remainingIds.has(id),
    ).length;
    const bytesWithoutScope = variantFile.getBytes();
    scopes.push({
      scope: omitted.scope,
      bytesWithoutScope,
      bytesWithoutScopeDifference: fullBytes - bytesWithoutScope,
      uniqueSearchEntriesLost,
      entriesStillSuppliedElsewhere,
    });
  }

  return { fullBytes, scopes };
}
