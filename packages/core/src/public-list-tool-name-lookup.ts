// Builds a reverse lookup over a validated public belt list. Tool names are
// scoped to their exact server, and name-only lookup keeps every definition.

import type { Belt } from "./belt-reader.ts";
import type { BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListToolNameMatch = {
  beltFile: string;
  beltVersion: string;
  server: string;
  toolName: string;
  fingerprint: string;
};

export type PublicListToolNameLookup = {
  lookup(server: string, toolName: string): readonly PublicListToolNameMatch[];
  lookupByName(toolName: string): readonly PublicListToolNameMatch[];
};

function lookupKey(server: string, toolName: string): string {
  return JSON.stringify([server, toolName]);
}

/** Build server-scoped and name-only indexes from a validated list document. */
export function buildPublicListToolNameLookup(
  text: string,
): PublicListToolNameLookup {
  // Reuse the public list reader's complete shape, belt, filename, and digest
  // validation before deriving anything from the list payload.
  parsePublicBeltList(text);
  const list = JSON.parse(text) as BeltList;
  const byServerAndName = new Map<string, PublicListToolNameMatch[]>();
  const byName = new Map<string, PublicListToolNameMatch[]>();

  for (const entry of list.belts) {
    const belt = entry.belt as Belt;
    for (const item of belt.items) {
      if (item.kind !== "tool") continue;
      for (const tool of item.tools) {
        const match: PublicListToolNameMatch = {
          beltFile: entry.file,
          beltVersion: belt.version,
          server: item.server,
          toolName: tool.name,
          fingerprint: tool.fingerprint,
        };
        const scopedKey = lookupKey(item.server, tool.name);
        const scopedMatches = byServerAndName.get(scopedKey);
        if (scopedMatches) scopedMatches.push(match);
        else byServerAndName.set(scopedKey, [match]);

        const namedMatches = byName.get(tool.name);
        if (namedMatches) namedMatches.push(match);
        else byName.set(tool.name, [match]);
      }
    }
  }

  return {
    lookup(server, toolName) {
      return byServerAndName.get(lookupKey(server, toolName)) ?? [];
    },
    lookupByName(toolName) {
      return byName.get(toolName) ?? [];
    },
  };
}
