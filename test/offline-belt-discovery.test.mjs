import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT = "sha256:" + "a".repeat(64);

function beltYaml({
  name,
  version = "1.0.0",
  description = "Sample belt description.",
  tasks = ["check website"],
  category = "testing-and-quality",
  commit = COMMIT_A,
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${name}-tools`,
    `    package: npm:@example-org/${name}-tools@1.2.3`,
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ];
  return lines.join("\n");
}

function makeLibrary(entries, unreadable = []) {
  return {
    async list() {
      return { entries, unreadable };
    },
  };
}

function makeLibraryEntry({
  id,
  origin,
  name,
  version = "1.0.0",
  text,
  storedAt = "2026-12-30T10:00:00.000Z",
}) {
  return { id, origin, name, version, storedAt, text };
}

function memoryFile(initial) {
  let text = initial;
  return {
    get text() {
      return text;
    },
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

function buildPublicListText(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built.text;
}

function makePublicIndex({
  file,
  fetchImpl,
  now = () => new Date("2026-12-30T12:00:00.000Z"),
  keepMs = 60_000,
}) {
  return createPublicBeltIndex({
    url: INDEX_URL,
    file,
    fetch: fetchImpl,
    now,
    keepMs,
    parse: parsePublicBeltList,
  });
}

test("imported local belt beats a matching public belt and reuses the downloaded public index", async () => {
  const needs = ["check a website", "review accessibility issues"];
  const importedText = beltYaml({
    name: "imported-site-check",
    description: "Imported website checker.",
    tasks: needs,
  });
  const publicText = beltYaml({
    name: "public-site-check",
    description: "Public website checker.",
    tasks: needs,
    commit: COMMIT_B,
  });

  const library = makeLibrary([
    makeLibraryEntry({
      id: "1".repeat(64),
      origin: "imported",
      name: "imported-site-check",
      text: importedText,
    }),
  ]);

  const listBody = buildPublicListText([
    { name: "public-site-check.yaml", text: publicText },
  ]);
  const cache = memoryFile(undefined);
  let fetchCalls = 0;
  const publicIndex = makePublicIndex({
    file: cache,
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response(listBody, { status: 200 });
    },
  });

  const first = await discoverBelts({ needs, library, publicIndex });
  assert.equal(fetchCalls, 1);
  assert.equal(first.next, "offer-belt");
  assert.equal(first.publicUnavailable, false);
  assert.deepEqual(first.publicData, {
    status: "download",
    fetchedAt: "2026-12-30T12:00:00.000Z",
    skipped: 0,
    entryCount: 1,
  });
  assert.deepEqual(
    first.matches.map((match) => [
      match.candidate.source,
      match.candidate.entry.name,
      match.covers,
    ]),
    [
      ["imported", "imported-site-check", true],
      ["public", "public-site-check", true],
    ],
  );
  assert.deepEqual(first.unreadable, []);

  const second = await discoverBelts({ needs, library, publicIndex });
  assert.equal(fetchCalls, 1);
  assert.equal(second.publicData.status, "saved");
  assert.equal(second.matches[0].candidate.source, "imported");
});

test("preserves saved, imported, and public origins in ranking order", async () => {
  const needs = ["review pull requests"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "2".repeat(64),
      origin: "imported",
      name: "imported-reviewer",
      text: beltYaml({ name: "imported-reviewer", tasks: needs }),
    }),
    makeLibraryEntry({
      id: "3".repeat(64),
      origin: "saved",
      name: "saved-reviewer",
      text: beltYaml({ name: "saved-reviewer", tasks: needs }),
    }),
  ]);
  const listBody = buildPublicListText([
    {
      name: "alpha-public-reviewer.yaml",
      text: beltYaml({
        name: "alpha-public-reviewer",
        tasks: needs,
        commit: COMMIT_B,
      }),
    },
  ]);
  const publicIndex = makePublicIndex({
    file: memoryFile(undefined),
    fetchImpl: async () => new Response(listBody, { status: 200 }),
  });

  const result = await discoverBelts({ needs, library, publicIndex });
  assert.equal(result.next, "offer-belt");
  assert.deepEqual(
    result.matches.map((match) => match.candidate.source),
    ["saved", "imported", "public"],
  );
});

test("first search with no local belts returns starter belts as ordinary public belts", async () => {
  const needs = ["scaffold a project"];
  const listBody = buildPublicListText([
    {
      name: "starter-web.yaml",
      text: beltYaml({
        name: "starter-web",
        description: "Ordinary starter belt.",
        tasks: needs,
        category: "software-development",
      }),
    },
    {
      name: "alpha-web.yaml",
      text: beltYaml({
        name: "alpha-web",
        description: "Another public belt.",
        tasks: needs,
        category: "software-development",
        commit: COMMIT_B,
      }),
    },
  ]);

  const publicIndex = makePublicIndex({
    file: memoryFile(undefined),
    fetchImpl: async () => new Response(listBody, { status: 200 }),
  });

  const result = await discoverBelts({
    needs,
    library: makeLibrary([]),
    publicIndex,
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicData.status, "download");
  assert.deepEqual(
    result.matches.map((match) => [
      match.candidate.source,
      match.candidate.entry.name,
    ]),
    [
      ["public", "alpha-web"],
      ["public", "starter-web"],
    ],
  );
});

test("reports stale public data separately from whether a local belt fits", async () => {
  const needs = ["check a website"];
  const listBody = buildPublicListText([
    {
      name: "public-site-check.yaml",
      text: beltYaml({ name: "public-site-check", tasks: needs }),
    },
  ]);
  const cache = memoryFile(undefined);
  let clock = new Date("2026-12-30T10:00:00.000Z");
  let online = true;
  const publicIndex = makePublicIndex({
    file: cache,
    keepMs: 60_000,
    now: () => clock,
    fetchImpl: async () => {
      if (!online) throw new Error("network down");
      return new Response(listBody, { status: 200 });
    },
  });

  // Prime cache
  await publicIndex.get();

  // Advance past TTL and go offline
  clock = new Date("2026-12-30T12:00:00.000Z");
  online = false;

  const library = makeLibrary([
    makeLibraryEntry({
      id: "4".repeat(64),
      origin: "saved",
      name: "local-site-check",
      text: beltYaml({ name: "local-site-check", tasks: needs }),
    }),
  ]);

  const result = await discoverBelts({ needs, library, publicIndex });
  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.deepEqual(result.publicData, {
    status: "stale",
    fetchedAt: "2026-12-30T10:00:00.000Z",
    skipped: 0,
    entryCount: 1,
  });
  assert.equal(result.matches[0].candidate.source, "saved");
  assert.equal(result.matches[0].covers, true);
});

test("keeps local matches when public data fails or is absent", async () => {
  const needs = ["check a website"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "5".repeat(64),
      origin: "saved",
      name: "offline-site-check",
      text: beltYaml({ name: "offline-site-check", tasks: needs }),
    }),
  ]);

  const failingIndex = makePublicIndex({
    file: memoryFile("not valid json"),
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });

  const failed = await discoverBelts({
    needs,
    library,
    publicIndex: failingIndex,
  });
  assert.equal(failed.next, "offer-belt");
  assert.equal(failed.publicUnavailable, true);
  assert.equal(failed.publicData.status, "unavailable");
  assert.match(failed.publicData.reason, /offline/);
  assert.equal(failed.matches.length, 1);
  assert.equal(failed.matches[0].candidate.source, "saved");
  assert.equal(failed.matches[0].covers, true);

  const withoutIndex = await discoverBelts({ needs, library });
  assert.equal(withoutIndex.next, "offer-belt");
  assert.equal(withoutIndex.publicUnavailable, true);
  assert.equal(withoutIndex.publicData.status, "unavailable");
  assert.equal(withoutIndex.matches.length, 1);
  assert.equal(withoutIndex.matches[0].candidate.source, "saved");
});

test("returns single-items guidance when no belt fits", async () => {
  const listBody = buildPublicListText([
    {
      name: "unrelated.yaml",
      text: beltYaml({
        name: "unrelated",
        description: "Formats release notes.",
        tasks: ["format release notes"],
        category: "writing-and-content",
      }),
    },
  ]);
  const publicIndex = makePublicIndex({
    file: memoryFile(undefined),
    fetchImpl: async () => new Response(listBody, { status: 200 }),
  });

  const result = await discoverBelts({
    needs: ["translate invoice pdf"],
    library: makeLibrary([]),
    publicIndex,
  });

  assert.equal(result.next, "single-items");
  assert.deepEqual(result.matches, []);
  assert.equal(result.publicUnavailable, false);
  assert.equal(result.publicData.status, "download");
  assert.match(result.message, /single items/i);
});

test("keeps partial matches visible with their missing needs", async () => {
  const needs = ["check website", "audit accessibility"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "6".repeat(64),
      origin: "saved",
      name: "partial-site",
      text: beltYaml({
        name: "partial-site",
        description: "Only checks websites.",
        tasks: ["check website"],
      }),
    }),
  ]);
  const listBody = buildPublicListText([
    {
      name: "partial-a11y.yaml",
      text: beltYaml({
        name: "partial-a11y",
        description: "Only audits accessibility.",
        tasks: ["audit accessibility"],
        commit: COMMIT_B,
      }),
    },
  ]);
  const publicIndex = makePublicIndex({
    file: memoryFile(undefined),
    fetchImpl: async () => new Response(listBody, { status: 200 }),
  });

  const result = await discoverBelts({ needs, library, publicIndex });
  assert.equal(result.next, "offer-partial");
  assert.equal(result.matches.length, 2);
  assert.deepEqual(result.matches[0].candidate.source, "saved");
  assert.equal(result.matches[0].covers, false);
  assert.deepEqual(result.matches[0].matched, ["check website"]);
  assert.deepEqual(result.matches[0].missing, ["audit accessibility"]);
  assert.deepEqual(result.matches[1].candidate.source, "public");
  assert.deepEqual(result.matches[1].matched, ["audit accessibility"]);
  assert.deepEqual(result.matches[1].missing, ["check website"]);
});

test("does not lose a complete local match when a short page fills up", async () => {
  const needs = ["check website", "audit accessibility"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "a".repeat(64),
      origin: "saved",
      name: "check-website-audit-one",
      text: beltYaml({
        name: "check-website-audit-one",
        description: "Partial helper one.",
        tasks: ["check website"],
      }),
    }),
    makeLibraryEntry({
      id: "b".repeat(64),
      origin: "saved",
      name: "check-website-audit-two",
      text: beltYaml({
        name: "check-website-audit-two",
        description: "Partial helper two.",
        tasks: ["check website"],
      }),
    }),
    makeLibraryEntry({
      id: "c".repeat(64),
      origin: "imported",
      name: "full-runner",
      text: beltYaml({
        name: "full-runner",
        description: "Covers both tasks in its task list.",
        tasks: ["check website", "audit accessibility"],
      }),
    }),
  ]);

  const result = await discoverBelts({
    needs,
    library,
    localPageSize: 1,
  });

  assert.equal(result.localPages, 3);
  assert.equal(result.next, "offer-belt");
  assert.equal(result.matches[0].candidate.entry.name, "full-runner");
  assert.equal(result.matches[0].candidate.source, "imported");
  assert.equal(result.matches[0].covers, true);
  assert.deepEqual(result.matches[0].missing, []);
});

test("reports unreadable local records without dropping valid matches", async () => {
  const needs = ["check website"];
  const library = makeLibrary(
    [
      makeLibraryEntry({
        id: "7".repeat(64),
        origin: "saved",
        name: "valid-belt",
        text: beltYaml({ name: "valid-belt", tasks: needs }),
      }),
      makeLibraryEntry({
        id: "8".repeat(64),
        origin: "saved",
        name: "broken-belt",
        text: "not: [valid",
      }),
    ],
    ["corrupt-file.json"],
  );

  const result = await discoverBelts({ needs, library });
  assert.equal(result.next, "offer-belt");
  assert.equal(result.matches[0].candidate.entry.name, "valid-belt");
  assert.equal(result.unreadable.length, 2);
  assert.equal(result.unreadable[0].kind, "library");
  assert.equal(result.unreadable[1].kind, "record");
  assert.equal(result.unreadable[1].name, "broken-belt");
});

test("forwards refreshPublic only when requested and handles empty needs cleanly", async () => {
  const seenOptions = [];
  const publicIndex = {
    async get(options) {
      seenOptions.push(options);
      return {
        entries: [],
        from: "saved",
        fetchedAt: "2026-12-30T12:00:00.000Z",
        skipped: 0,
      };
    },
  };

  const emptyNeeds = await discoverBelts({
    needs: ["   ", "---"],
    library: makeLibrary([]),
    publicIndex,
  });
  assert.equal(emptyNeeds.next, "single-items");
  assert.equal(emptyNeeds.localPages, 0);
  assert.deepEqual(seenOptions, [undefined]);

  await discoverBelts({
    needs: ["check website"],
    library: makeLibrary([]),
    publicIndex,
    refreshPublic: true,
  });
  assert.deepEqual(seenOptions, [undefined, { refresh: true }]);
});

test("rejects invalid arguments without querying the public index", async () => {
  let called = false;
  const publicIndex = {
    async get() {
      called = true;
      return {
        entries: [],
        from: "saved",
        fetchedAt: "2026-12-30T12:00:00.000Z",
        skipped: 0,
      };
    },
  };

  await assert.rejects(
    () =>
      discoverBelts({
        needs: "check website",
        library: makeLibrary([]),
        publicIndex,
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      discoverBelts({
        needs: ["check website"],
        library: null,
        publicIndex,
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      discoverBelts({
        needs: ["check website"],
        library: makeLibrary([]),
        publicIndex,
        localPageSize: 0,
      }),
    RangeError,
  );
  assert.equal(called, false);
});
