import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { buildCombinedBeltShortlist } from "../packages/core/src/combined-belt-shortlist.ts";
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
  return [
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
  ].join("\n");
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
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

function makePublicIndex(files, options = {}) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  let fetchCount = 0;
  const fetchImpl =
    options.fetch ??
    (async () => {
      fetchCount += 1;
      return new Response(built.text, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

  const index = createPublicBeltIndex({
    url: INDEX_URL,
    file: options.file ?? memoryFile(undefined),
    fetch: fetchImpl,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });

  return {
    index,
    get fetchCount() {
      return fetchCount;
    },
  };
}

function makeLocalIndex(entries) {
  return {
    all() {
      return entries;
    },
  };
}

function makeSkillEntry({ id, name, description, tasks }) {
  return {
    id,
    name,
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    description,
    tasks: { value: tasks, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function makeToolEntry({ id, name, description, tasks }) {
  return {
    id,
    name,
    version: "1.0.0",
    kind: { value: "tool", origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    description,
    tasks: { value: tasks, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function makeBeltIndexEntry({ id, name, description, tasks }) {
  return {
    id,
    name,
    version: "1.0.0",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    description,
    tasks: { value: tasks, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

test("saved belt beats a tied public belt while preserving singles and public freshness", async () => {
  const needs = ["check website", "review accessibility"];
  const savedId = "a".repeat(64);
  const library = makeLibrary([
    makeLibraryEntry({
      id: savedId,
      origin: "saved",
      name: "zeta-saved-check",
      text: beltYaml({
        name: "zeta-saved-check",
        description: "Saved website checker.",
        tasks: needs,
      }),
    }),
  ]);
  const pub = makePublicIndex([
    {
      name: "alpha-public-check.yaml",
      text: beltYaml({
        name: "alpha-public-check",
        description: "Public website checker.",
        tasks: needs,
        commit: COMMIT_B,
      }),
    },
  ]);
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:web-audit",
      name: "web-audit",
      description: "Check website accessibility issues.",
      tasks: [{ verb: "check", object: "website" }],
    }),
    makeToolEntry({
      id: "tool:a11y-scan",
      name: "a11y-scan",
      description: "Review accessibility on a website.",
      tasks: [{ verb: "review", object: "accessibility" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    publicIndex: pub.index,
    localIndex,
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.equal(result.publicData.status, "download");
  assert.equal(result.publicData.entryCount, 1);
  assert.deepEqual(result.unreadable, []);
  assert.equal(pub.fetchCount, 1);

  assert.equal(result.belts.length, 2);
  assert.equal(result.belts[0].source, "saved");
  assert.equal(result.belts[0].id, savedId);
  assert.equal(result.belts[0].covers, true);
  assert.deepEqual(result.belts[0].missing, []);
  assert.equal(result.belts[1].source, "public");
  assert.equal(result.belts[1].name, "alpha-public-check");
  assert.equal(result.belts[1].covers, true);

  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:web-audit", "tool:a11y-scan"],
  );
  assert.deepEqual(
    result.singles.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal("message" in result, false);
  assert.equal("line" in result.singles[0], false);
});

test("empty personal library returns public starter belts as ordinary public belts with no special rank", async () => {
  const needs = ["check website"];
  const library = makeLibrary([]);
  const pub = makePublicIndex([
    {
      name: "starter-web.yaml",
      text: beltYaml({
        name: "starter-web",
        description: "Starter website checker.",
        tasks: needs,
      }),
    },
    {
      name: "alpha-web.yaml",
      text: beltYaml({
        name: "alpha-web",
        description: "Regular public website checker.",
        tasks: needs,
        commit: COMMIT_B,
      }),
    },
  ]);
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:check-links",
      name: "check-links",
      description: "Check website links.",
      tasks: [{ verb: "check", object: "website" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    publicIndex: pub.index,
    localIndex,
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.localPages, 0);
  assert.equal(result.belts.length, 2);
  assert.deepEqual(
    result.belts.map((belt) => [belt.source, belt.name]),
    [
      ["public", "alpha-web"],
      ["public", "starter-web"],
    ],
  );
  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:check-links"],
  );
});

test("short first page containing only belts still collects singles in index order across pages without duplicates", async () => {
  const needs = ["review code"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "b".repeat(64),
      origin: "saved",
      name: "saved-review",
      text: beltYaml({
        name: "saved-review",
        description: "Review code changes.",
        tasks: needs,
      }),
    }),
  ]);
  const localIndex = makeLocalIndex([
    makeBeltIndexEntry({
      id: "belt:review-code-1",
      name: "review-code-belt-1",
      description: "Review code belt one.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeBeltIndexEntry({
      id: "belt:review-code-2",
      name: "review-code-belt-2",
      description: "Review code belt two.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeSkillEntry({
      id: "skill:review-diff",
      name: "review-diff",
      description: "Review code diffs carefully.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeToolEntry({
      id: "tool:lint-check",
      name: "lint-check",
      description: "Review code style issues.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeBeltIndexEntry({
      id: "belt:review-code-3",
      name: "review-code-belt-3",
      description: "Review code belt three.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeSkillEntry({
      id: "skill:review-tests",
      name: "review-tests",
      description: "Review code tests.",
      tasks: [{ verb: "review", object: "code" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    localIndex,
    query: { text: "review code", limit: 2 },
  });

  assert.equal(result.singlePages, 3);
  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:review-diff", "skill:review-tests", "tool:lint-check"],
  );
  assert.ok(result.singles.every((item) => item.kind !== "belt"));
  assert.equal(
    new Set(result.singles.map((item) => item.id)).size,
    result.singles.length,
  );
  assert.equal(result.belts.length, 1);
  assert.equal(result.belts[0].name, "saved-review");
});

test("partial match keeps missing needs alongside matching singles and unreadable library info", async () => {
  const needs = ["check website", "audit database"];
  const library = makeLibrary(
    [
      makeLibraryEntry({
        id: "c".repeat(64),
        origin: "saved",
        name: "web-only",
        text: beltYaml({
          name: "web-only",
          description: "Checks websites only.",
          tasks: ["check website"],
        }),
      }),
      makeLibraryEntry({
        id: "d".repeat(64),
        origin: "imported",
        name: "broken-belt",
        text: "not: [valid: yaml",
      }),
    ],
    ["missing-belt.yaml"],
  );
  const pub = makePublicIndex([
    {
      name: "public-web-only.yaml",
      text: beltYaml({
        name: "public-web-only",
        description: "Checks websites only.",
        tasks: ["check website"],
        commit: COMMIT_B,
      }),
    },
  ]);
  const localIndex = makeLocalIndex([
    makeToolEntry({
      id: "tool:db-audit",
      name: "db-audit",
      description: "Audit database schema and queries.",
      tasks: [{ verb: "audit", object: "database" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    publicIndex: pub.index,
    localIndex,
  });

  assert.equal(result.next, "offer-partial");
  assert.equal(result.belts.length, 2);
  assert.equal(result.belts[0].source, "saved");
  assert.equal(result.belts[0].covers, false);
  assert.deepEqual(result.belts[0].matched, ["check website"]);
  assert.deepEqual(result.belts[0].missing, ["audit database"]);
  assert.equal(result.belts[1].source, "public");
  assert.equal(result.belts[1].covers, false);
  assert.deepEqual(result.belts[1].missing, ["audit database"]);

  assert.equal(result.unreadable.length, 2);
  assert.equal(result.unreadable[0].kind, "library");
  assert.equal(result.unreadable[0].name, "missing-belt.yaml");
  assert.equal(result.unreadable[1].kind, "record");
  assert.equal(result.unreadable[1].name, "broken-belt");

  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["tool:db-audit"],
  );
});

test("offline public data keeps local belts, freshness failure details, and single items", async () => {
  const needs = ["check website"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "e".repeat(64),
      origin: "imported",
      name: "offline-site-check",
      text: beltYaml({
        name: "offline-site-check",
        description: "Works offline.",
        tasks: needs,
      }),
    }),
  ]);
  const offlinePublic = {
    async get() {
      throw new Error("Network offline");
    },
  };
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:local-check",
      name: "local-check",
      description: "Check website offline.",
      tasks: [{ verb: "check", object: "website" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    publicIndex: offlinePublic,
    localIndex,
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, true);
  assert.deepEqual(result.publicData, {
    status: "unavailable",
    reason: "Network offline",
  });
  assert.equal(result.belts.length, 1);
  assert.equal(result.belts[0].source, "imported");
  assert.equal(result.belts[0].name, "offline-site-check");
  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:local-check"],
  );
});

test("no fitting belt reports single-items next and still returns matching singles", async () => {
  const needs = ["translate manual"];
  const library = makeLibrary([
    makeLibraryEntry({
      id: "f".repeat(64),
      origin: "saved",
      name: "unrelated-belt",
      text: beltYaml({
        name: "unrelated-belt",
        description: "Check website links.",
        tasks: ["check website"],
      }),
    }),
  ]);
  const pub = makePublicIndex([
    {
      name: "public-unrelated.yaml",
      text: beltYaml({
        name: "public-unrelated",
        description: "Build mobile apps.",
        tasks: ["build app"],
        commit: COMMIT_B,
      }),
    },
  ]);
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:translate-doc",
      name: "translate-doc",
      description: "Translate manual pages.",
      tasks: [{ verb: "translate", object: "manual" }],
    }),
  ]);

  const result = await buildCombinedBeltShortlist({
    needs,
    library,
    publicIndex: pub.index,
    localIndex,
  });

  assert.equal(result.next, "single-items");
  assert.deepEqual(result.belts, []);
  assert.equal(result.publicUnavailable, false);
  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:translate-doc"],
  );
});

test("validates required inputs and stops at singleLimit without dropping index order", async () => {
  const library = makeLibrary([]);
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:one",
      name: "review-one",
      description: "Review code one.",
      tasks: [{ verb: "review", object: "code" }],
    }),
    makeSkillEntry({
      id: "skill:two",
      name: "review-two",
      description: "Review code two.",
      tasks: [{ verb: "review", object: "code" }],
    }),
  ]);

  const limited = await buildCombinedBeltShortlist({
    needs: ["review code"],
    library,
    localIndex,
    query: { text: "review code", limit: 1 },
    singleLimit: 1,
  });
  assert.equal(limited.singlePages, 1);
  assert.deepEqual(
    limited.singles.map((item) => item.id),
    ["skill:one"],
  );

  const empty = await buildCombinedBeltShortlist({
    needs: [],
    library,
    localIndex,
  });
  assert.equal(empty.next, "single-items");
  assert.deepEqual(empty.belts, []);
  assert.deepEqual(empty.singles, []);
  assert.equal(empty.singlePages, 0);

  await assert.rejects(
    () =>
      buildCombinedBeltShortlist({
        needs: ["review code"],
        library,
        localIndex: null,
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      buildCombinedBeltShortlist({
        needs: ["review code"],
        library,
        localIndex,
        singleLimit: 0,
      }),
    RangeError,
  );
});

test("returns no singles for punctuation-only needs or blank explicit text", async () => {
  const library = makeLibrary([]);
  const localIndex = makeLocalIndex([
    makeSkillEntry({
      id: "skill:one",
      name: "review-one",
      description: "Review code.",
      tasks: [{ verb: "review", object: "code" }],
    }),
  ]);

  for (const options of [
    { needs: ["!!!"] },
    { needs: ["!!!"], query: { filters: { kind: undefined } } },
    { needs: ["!!!"], query: { filters: { category: undefined } } },
    { needs: ["!!!"], query: { filters: { task: "!!!" } } },
    { needs: ["check website"], query: { text: "" } },
    { needs: ["check website"], query: { text: "   " } },
    {
      needs: ["check website"],
      query: { text: "", filters: { useCase: "   " } },
    },
  ]) {
    const result = await buildCombinedBeltShortlist({
      ...options,
      library,
      localIndex,
    });
    assert.deepEqual(result.singles, []);
    assert.equal(result.singlePages, 0);
  }
});

test("blank query text still permits a filter-only single-item query", async () => {
  const result = await buildCombinedBeltShortlist({
    needs: ["check website"],
    library: makeLibrary([]),
    localIndex: makeLocalIndex([
      makeSkillEntry({
        id: "skill:one",
        name: "review-one",
        description: "Review code.",
        tasks: [{ verb: "review", object: "code" }],
      }),
    ]),
    query: { text: "", filters: { kind: "skill" } },
  });

  assert.deepEqual(
    result.singles.map((item) => item.id),
    ["skill:one"],
  );
  assert.equal(result.singlePages, 1);
});
