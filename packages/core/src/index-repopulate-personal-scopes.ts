import {
  refreshLibraryBeltIndex,
  type RefreshLibraryBeltIndexResult,
} from "./library-belt-refresh.ts";
import type { BeltLibraryReader } from "./library-search-snapshot.ts";
import type { LocalIndex } from "./local-index.ts";
import {
  refreshServerToolIndex,
  type RefreshServerToolIndexResult,
  type ServerToolInventory,
} from "./tool-index-refresh.ts";

/** A complete or unavailable inventory supplied for one known server. */
export type PersonalScopeServerInput = {
  server: string;
  inventory: ServerToolInventory;
  mayBeSaved: boolean;
};

export type RepopulatePersonalScopesOptions = {
  index: LocalIndex;
  library: BeltLibraryReader;
  servers: readonly PersonalScopeServerInput[];
};

export type PersonalScopeSourceOutcome =
  | {
      source: "library";
      status: "refreshed" | "preserved";
      result: RefreshLibraryBeltIndexResult;
    }
  | {
      source: "library";
      status: "failed";
      error: string;
    }
  | {
      source: "server";
      server: string;
      status: "refreshed" | "preserved";
      result: RefreshServerToolIndexResult;
    }
  | {
      source: "server";
      server: string;
      status: "failed";
      error: string;
    };

export type RepopulatePersonalScopesResult = {
  sources: PersonalScopeSourceOutcome[];
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Repopulate memory-only personal belt and server tool scopes after opening an
 * index. All source data is supplied by the caller; this function performs no
 * discovery or network access. Each source's outcome is reported separately.
 */
export async function repopulatePersonalScopes(
  options: RepopulatePersonalScopesOptions,
): Promise<RepopulatePersonalScopesResult> {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  if (!Array.isArray(options.servers)) {
    throw new TypeError("servers must be an array");
  }

  const sources: PersonalScopeSourceOutcome[] = [];
  try {
    const result = await refreshLibraryBeltIndex({
      library: options.library,
      index: options.index,
    });
    sources.push({ source: "library", status: result.status, result });
  } catch (error) {
    sources.push({
      source: "library",
      status: "failed",
      error: errorMessage(error),
    });
  }

  for (const serverInput of options.servers) {
    try {
      const result = await refreshServerToolIndex({
        index: options.index,
        server: serverInput.server,
        inventory: serverInput.inventory,
        mayBeSaved: serverInput.mayBeSaved,
      });
      sources.push({
        source: "server",
        server: serverInput.server,
        status: result.status,
        result,
      });
    } catch (error) {
      sources.push({
        source: "server",
        server: serverInput.server,
        status: "failed",
        error: errorMessage(error),
      });
    }
  }

  return { sources };
}
