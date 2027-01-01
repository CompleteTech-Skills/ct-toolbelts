// Offline diagnostic for whether every built public belt reaches search.

import { buildBeltList } from "./belt-list.ts";
import type { IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListSourceIdentity = {
  file: string;
  name: string;
  version: string;
};

export type PublicListConsumerCollision = {
  identity: { name: string; version: string };
  inputs: PublicListSourceIdentity[];
  searchableIds: string[];
};

export type PublicListConsumerRehearsal =
  | {
      ok: false;
      problems: { file: string; message: string }[];
      sources: PublicListSourceIdentity[];
      searchable: [];
      missing: [];
      collapsed: [];
    }
  | {
      ok: true;
      sources: PublicListSourceIdentity[];
      searchable: { id: string; name: string; version: string }[];
      missing: PublicListSourceIdentity[];
      collapsed: PublicListConsumerCollision[];
    };

export type PublicListConsumerRehearsalOptions = {
  convert?: (text: string) => readonly IndexEntry[];
};

function identityKey(name: string, version: string): string {
  return JSON.stringify([name.toLowerCase(), version]);
}

/**
 * Build a public belt list and rehearse the existing list-to-search conversion.
 * This is an offline diagnostic and does not publish or write any files.
 */
export function rehearsePublicListConsumer(
  files: readonly { name: string; text: string }[],
  options: PublicListConsumerRehearsalOptions = {},
): PublicListConsumerRehearsal {
  const built = buildBeltList(files);
  if (!built.ok) {
    return {
      ok: false,
      problems: built.problems,
      sources: [],
      searchable: [],
      missing: [],
      collapsed: [],
    };
  }

  const sources = built.list.belts.map(({ file, belt }) => ({
    file,
    name: belt.name,
    version: belt.version,
  }));
  const entries = (options.convert ?? parsePublicBeltList)(built.text);
  const searchable = entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version ?? "",
  }));
  const searchableById = new Map(searchable.map((entry) => [entry.id, entry]));
  const sourcesById = new Map(
    sources.map((source) => [
      `belt:${JSON.stringify(["public-list", source.file])}`,
      source,
    ]),
  );
  const missing = sources.filter((source) => {
    const id = `belt:${JSON.stringify(["public-list", source.file])}`;
    const entry = searchableById.get(id);
    return (
      entry === undefined ||
      entry?.name !== source.name ||
      entry?.version !== source.version
    );
  });

  const sourcesByIdentity = new Map<string, PublicListSourceIdentity[]>();
  for (const source of sources) {
    const key = identityKey(source.name, source.version);
    const group = sourcesByIdentity.get(key) ?? [];
    group.push(source);
    sourcesByIdentity.set(key, group);
  }
  const entriesByIdentity = new Map<
    string,
    { name: string; version: string; ids: string[] }[]
  >();
  for (const entry of searchable) {
    const key = identityKey(entry.name, entry.version);
    const group = entriesByIdentity.get(key) ?? [];
    group.push({ name: entry.name, version: entry.version, ids: [entry.id] });
    entriesByIdentity.set(key, group);
  }

  const collapsed: PublicListConsumerCollision[] = [];
  for (const [key, inputGroup] of sourcesByIdentity) {
    const converted = entriesByIdentity.get(key) ?? [];
    if (inputGroup.length > 1 || converted.length > 1) {
      const relatedInputs = new Map(
        inputGroup.map((source) => [source.file, source]),
      );
      for (const entry of converted) {
        for (const id of entry.ids) {
          const source = sourcesById.get(id);
          if (source !== undefined) relatedInputs.set(source.file, source);
        }
      }
      collapsed.push({
        identity: {
          name: inputGroup[0]!.name,
          version: inputGroup[0]!.version,
        },
        inputs: [...relatedInputs.values()],
        searchableIds: converted.flatMap((entry) => entry.ids),
      });
    }
  }
  for (const [key, converted] of entriesByIdentity) {
    if (converted.length < 2 || sourcesByIdentity.has(key)) continue;
    const inputs = converted.flatMap((entry) =>
      entry.ids.flatMap((id) => {
        const source = sourcesById.get(id);
        return source === undefined ? [] : [source];
      }),
    );
    collapsed.push({
      identity: {
        name: converted[0]!.name,
        version: converted[0]!.version,
      },
      inputs,
      searchableIds: converted.flatMap((entry) => entry.ids),
    });
  }

  return { ok: true, sources, searchable, missing, collapsed };
}
