import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NEEDS = {
  original: "draft release notes",
  imported: "review pull requests",
  public: "audit accessibility",
  beyond: "export invoices",
};

function beltYaml(name, tasks) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} fixture belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/fixture-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function makeLibraryEntry(id, origin, name, text) {
  return {
    id,
    origin,
    name,
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    text,
  };
}

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function resultView(result) {
  return {
    next: result.next,
    matches: result.matches.map((match) => ({
      source: match.candidate.source,
      id: match.candidate.entry.id,
      name: match.candidate.entry.name,
      matched: match.matched,
      missing: match.missing,
    })),
  };
}

test("belt discovery follows changing needs across a fixed catalog and returns offline", async () => {
  const savedText = beltYaml("saved-notes", [NEEDS.original]);
  const importedText = beltYaml("imported-review", [
    NEEDS.original,
    NEEDS.imported,
  ]);
  const publicText = beltYaml("public-audit", [
    NEEDS.original,
    NEEDS.imported,
    NEEDS.public,
  ]);
  const libraryEntries = Object.freeze([
    makeLibraryEntry("saved-notes-id", "saved", "saved-notes", savedText),
    makeLibraryEntry(
      "imported-review-id",
      "imported",
      "imported-review",
      importedText,
    ),
  ]);
  const library = {
    async list() {
      return { entries: libraryEntries, unreadable: [] };
    },
  };

  const built = buildBeltList([
    { name: "public-audit.yaml", text: publicText },
  ]);
  assert.equal(built.ok, true);
  const cache = memoryFile(undefined);
  let now = new Date("2026-12-30T12:00:00.000Z");
  let offline = false;
  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: cache,
    fetch: async () => {
      fetchCalls += 1;
      if (offline) throw new Error("fixture network offline");
      return new Response(built.text, { status: 200 });
    },
    now: () => now,
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });

  let needs = [NEEDS.original];
  const history = [];
  history.push(await discoverBelts({ needs, library, publicIndex }));
  needs = [...needs, NEEDS.imported];
  history.push(await discoverBelts({ needs, library, publicIndex }));
  needs = [...needs, NEEDS.public];
  history.push(await discoverBelts({ needs, library, publicIndex }));
  needs = [...needs, NEEDS.beyond];
  history.push(await discoverBelts({ needs, library, publicIndex }));

  assert.deepEqual(history.map(resultView), [
    {
      next: "offer-belt",
      matches: [
        {
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [],
        },
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original],
          missing: [],
        },
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original],
          missing: [],
        },
      ],
    },
    {
      next: "offer-belt",
      matches: [
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [],
        },
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [],
        },
        {
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [NEEDS.imported],
        },
      ],
    },
    {
      next: "offer-belt",
      matches: [
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original, NEEDS.imported, NEEDS.public],
          missing: [],
        },
        {
          source: "imported",
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [NEEDS.imported, NEEDS.public],
        },
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [NEEDS.public],
        },
      ],
    },
    {
      next: "offer-partial",
      matches: [
        {
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [NEEDS.imported, NEEDS.public, NEEDS.beyond],
        },
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [NEEDS.public, NEEDS.beyond],
        },
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original, NEEDS.imported, NEEDS.public],
          missing: [NEEDS.beyond],
        },
      ],
    },
  ]);
  assert.deepEqual(history[3].matches[0].missing, [
    NEEDS.imported,
    NEEDS.public,
    NEEDS.beyond,
  ]);
  assert.equal(
    history[3].message,
    'No belt covers every need. Top saved-first match "saved-notes" is missing: review pull requests, audit accessibility, export invoices.',
  );
  assert.equal(fetchCalls, 1);

  const cachedText = await cache.read();
  now = new Date("2026-12-30T12:02:00.000Z");
  offline = true;
  for (const removedNeed of [NEEDS.beyond, NEEDS.public, NEEDS.imported]) {
    needs = needs.filter((need) => need !== removedNeed);
    const returned = await discoverBelts({ needs, library, publicIndex });
    const fresh = await discoverBelts({
      needs: [...needs],
      library: {
        async list() {
          return { entries: [...libraryEntries], unreadable: [] };
        },
      },
      publicIndex: createPublicBeltIndex({
        url: INDEX_URL,
        file: memoryFile(cachedText),
        fetch: async () => {
          throw new Error("fresh lookup unexpectedly needed network");
        },
        now: () => now,
        keepMs: 60_000,
        parse: parsePublicBeltList,
      }),
    });
    assert.deepEqual(resultView(returned), resultView(fresh));
    assert.equal(returned.publicData.status, "stale");
    assert.deepEqual(resultView(returned), expectedReturnView(needs));
  }
  assert.equal(fetchCalls, 4);
});

function expectedReturnView(needs) {
  if (needs.length === 3) {
    return {
      next: "offer-belt",
      matches: [
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original, NEEDS.imported, NEEDS.public],
          missing: [],
        },
        {
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [NEEDS.imported, NEEDS.public],
        },
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [NEEDS.public],
        },
      ],
    };
  }
  if (needs.length === 2) {
    return {
      next: "offer-belt",
      matches: [
        {
          source: "imported",
          id: "imported-review-id",
          name: "imported-review",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [],
        },
        {
          source: "public",
          id: 'belt:["public-list","belts/public-audit.yaml"]',
          name: "public-audit",
          matched: [NEEDS.original, NEEDS.imported],
          missing: [],
        },
        {
          source: "saved",
          id: "saved-notes-id",
          name: "saved-notes",
          matched: [NEEDS.original],
          missing: [NEEDS.imported],
        },
      ],
    };
  }
  assert.deepEqual(needs, [NEEDS.original]);
  return {
    next: "offer-belt",
    matches: [
      {
        source: "saved",
        id: "saved-notes-id",
        name: "saved-notes",
        matched: [NEEDS.original],
        missing: [],
      },
      {
        source: "imported",
        id: "imported-review-id",
        name: "imported-review",
        matched: [NEEDS.original],
        missing: [],
      },
      {
        source: "public",
        id: 'belt:["public-list","belts/public-audit.yaml"]',
        name: "public-audit",
        matched: [NEEDS.original],
        missing: [],
      },
    ],
  };
}
