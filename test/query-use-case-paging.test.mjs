import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const stated = (value) => ({ value, origin: "stated" });

function memoryFile(initial) {
  let text = initial;
  return {
    snapshot() {
      return text;
    },
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? stated("belt"),
    sources: overrides.sources ?? stated(["https://example.test/index"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

const USE_CASE_FILTER = "offline audit";
const QUERY_TEXT = "lantern";
const TARGET_KIND = "belt";
const TARGET_CATEGORY = "security";

function buildCorpus() {
  return [
    // --- Qualifies for useCase ("offline audit"), text ("lantern"), kind ("belt"), category ("security") ---
    makeEntry({
      id: "hit:stated-single",
      name: "Lantern Single Gate",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated(["Preparing an offline audit bundle"]),
      description: "Verify release packages before signing.",
    }),
    makeEntry({
      id: "hit:stated-multi",
      name: "Lantern Multi Gate",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated([
        "Daily smoke check",
        "Running an offline audit before release",
        "Weekly review checklist",
      ]),
      description: "Checks compliance baselines across repos.",
    }),
    makeEntry({
      id: "hit:stated-hyphen",
      name: "Beacon Archive",
      kind: stated("belt"),
      category: stated("security"),
      sourceTags: ["lantern"],
      useCases: stated(["Offline-Audits checklist for airgapped desks"]),
      description: "Collects signatures with minimal dependencies.",
    }),
    makeEntry({
      id: "hit:worked-out-single",
      name: "Lantern Cold Review",
      kind: stated("belt"),
      category: stated("security"),
      description:
        "Inspect build outputs. Use this skill when running an offline audit for airgapped teams.",
    }),
    makeEntry({
      id: "hit:worked-out-multi",
      name: "Lantern Night Watch",
      kind: stated("belt"),
      category: stated("security"),
      description:
        "Check manifests. Use when reviewing nightly snapshots. Use this skill when preparing an offline audit report.",
    }),

    // --- Qualifies for useCase ("offline audit"), fails text/kind/category ---
    makeEntry({
      id: "uc-only:no-text",
      name: "Vault Checklist",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated(["Completing an offline audit cycle"]),
      description: "Verifies checksums without network access.",
    }),
    makeEntry({
      id: "uc-only:wrong-kind",
      name: "Lantern Tool Scanner",
      kind: stated("tool"),
      category: stated("security"),
      useCases: stated(["Running an offline audit locally"]),
      description: "Command tool for local checks.",
    }),
    makeEntry({
      id: "uc-only:wrong-category",
      name: "Lantern Infra Kit",
      kind: stated("belt"),
      category: stated("infrastructure"),
      useCases: stated(["Running an offline audit in staging"]),
      description: "Checks cluster configuration drift.",
    }),

    // --- Decoys: use-case words appear ONLY outside qualifying useCases entries ---
    makeEntry({
      id: "decoy:name-only",
      name: "Lantern Offline Audit Helper",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated(["Daily key rotation"]),
      description: "Rotates local signing keys.",
    }),
    makeEntry({
      id: "decoy:description-only",
      name: "Lantern Desk Kit",
      kind: stated("belt"),
      category: stated("security"),
      description:
        "Supports offline audit preparation notes without declaring a use case.",
    }),
    makeEntry({
      id: "decoy:task-object-only",
      name: "Lantern Runner",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "run", object: "offline audit" }]),
      useCases: stated(["Pre-commit verification"]),
      description: "Executes verification steps.",
    }),
    makeEntry({
      id: "decoy:split-use-cases",
      name: "Lantern Split Guard",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated(["Offline mode checks", "Audit log export"]),
      description: "Exports logs for later review.",
    }),
    makeEntry({
      id: "decoy:negated-description",
      name: "Lantern Negated Kit",
      kind: stated("belt"),
      category: stated("security"),
      description:
        "Inspect release notes. Do not use when running an offline audit.",
    }),
  ];
}

// Independently maintained expected membership table.
const EXPECTED_USE_CASE_ONLY_IDS = [
  "hit:stated-hyphen",
  "hit:stated-multi",
  "hit:stated-single",
  "hit:worked-out-multi",
  "hit:worked-out-single",
  "uc-only:no-text",
  "uc-only:wrong-category",
  "uc-only:wrong-kind",
];

const EXPECTED_COMBINED_IDS = [
  "hit:stated-multi",
  "hit:stated-single",
  "hit:worked-out-multi",
  "hit:worked-out-single",
  "hit:stated-hyphen",
];

const EXPECTED_CLEARED_USE_CASE_IDS = [
  "decoy:description-only",
  "decoy:name-only",
  "decoy:negated-description",
  "decoy:split-use-cases",
  "decoy:task-object-only",
  "hit:stated-multi",
  "hit:stated-single",
  "hit:worked-out-multi",
  "hit:worked-out-single",
  "hit:stated-hyphen",
];

const EXPECTED_ORIGINS = new Map([
  ["hit:stated-single", "stated"],
  ["hit:stated-multi", "stated"],
  ["hit:stated-hyphen", "stated"],
  ["hit:worked-out-single", "worked-out"],
  ["hit:worked-out-multi", "worked-out"],
  ["uc-only:no-text", "stated"],
  ["uc-only:wrong-kind", "stated"],
  ["uc-only:wrong-category", "stated"],
]);

const EXPECTED_USE_CASE_COUNTS = new Map([
  ["hit:stated-single", 1],
  ["hit:stated-multi", 3],
  ["hit:stated-hyphen", 1],
  ["hit:worked-out-single", 1],
  ["hit:worked-out-multi", 2],
]);

function collectAllPages(session) {
  const hits = [...session.result.hits];
  const pages = [session.result];
  let page = session.nextPage();
  while (page !== undefined) {
    pages.push(page);
    hits.push(...page.hits);
    page = session.nextPage(page);
  }
  return { hits, pages };
}

function collectAllAgentPages(session) {
  const refs = [...session.firstPage.refs];
  const pages = [session.firstPage];
  let page = session.nextPage();
  while (page !== undefined) {
    pages.push(page);
    refs.push(...page.refs);
    page = session.nextPage(page);
  }
  return { refs, pages };
}

function assertAllUseCasesContain(detail, words) {
  assert.ok(detail.useCases, `expected useCases on ${detail.id}`);
  const qualified = detail.useCases.value.some((text) => {
    const normalized = text.toLowerCase();
    return words.every((word) => normalized.includes(word));
  });
  assert.equal(
    qualified,
    true,
    `expected at least one use case on ${detail.id} to contain ${words.join(" ")}`,
  );
}

test("use-case filter alone qualifies only the useCase field across page sizes", async () => {
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const corpus = buildCorpus();
  await index.add("saved", corpus);
  const byId = new Map(corpus.map((entry) => [entry.id, entry]));

  for (const limit of [1, 2, 3, 5]) {
    const session = startLocalQuery(index, {
      filters: { useCase: USE_CASE_FILTER },
      limit,
    });
    const { hits, pages } = collectAllPages(session);
    const ids = hits.map((hit) => hit.id);

    assert.equal(
      session.result.total,
      EXPECTED_USE_CASE_ONLY_IDS.length,
      `limit=${limit} total`,
    );
    assert.equal(
      session.result.hidden.total,
      0,
      `limit=${limit} filter-only hidden count`,
    );
    assert.equal(
      new Set(ids).size,
      ids.length,
      `limit=${limit} duplicate hits`,
    );
    assert.deepEqual(ids, EXPECTED_USE_CASE_ONLY_IDS, `limit=${limit} ids`);
    assert.equal(pages.at(-1).nextOffset, undefined);

    for (const hit of hits) {
      assert.ok(
        hit.matched.some((m) => m.field === "useCase" && m.word === "offline"),
        `${hit.id} missing useCase(offline) match`,
      );
      assert.ok(
        hit.matched.some((m) => m.field === "useCase" && m.word === "audit"),
        `${hit.id} missing useCase(audit) match`,
      );
      assert.ok(
        !hit.matched.some(
          (m) =>
            m.field === "name" ||
            m.field === "description" ||
            m.field === "task",
        ),
        `${hit.id} should not report non-useCase matches`,
      );

      const detail = session.details(hit.id);
      assert.ok(detail, `missing detail for ${hit.id}`);
      assert.equal(detail.id, hit.id);
      assert.equal(detail.name, byId.get(hit.id).name);
      assert.equal(detail.useCases?.origin, EXPECTED_ORIGINS.get(hit.id));
      assertAllUseCasesContain(detail, ["offline", "audit"]);
    }
  }
});

test("combined text, kind, category, and useCase filter pages consistently and links details to each hit", async () => {
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const corpus = buildCorpus();
  await index.add("saved", corpus);
  const byId = new Map(corpus.map((entry) => [entry.id, entry]));

  const query = {
    text: QUERY_TEXT,
    filters: {
      kind: TARGET_KIND,
      category: TARGET_CATEGORY,
      useCase: USE_CASE_FILTER,
    },
  };

  let referenceIds;
  for (const limit of [1, 2, 3, 5]) {
    const session = startLocalQuery(index, { ...query, limit });
    const { hits, pages } = collectAllPages(session);
    const ids = hits.map((hit) => hit.id);

    assert.equal(session.result.total, EXPECTED_COMBINED_IDS.length);
    assert.equal(new Set(ids).size, ids.length, `limit=${limit} duplicates`);
    assert.deepEqual(
      new Set(ids),
      new Set(EXPECTED_COMBINED_IDS),
      `limit=${limit} membership`,
    );
    if (referenceIds === undefined) {
      referenceIds = ids;
      assert.deepEqual(ids, EXPECTED_COMBINED_IDS);
    } else {
      assert.deepEqual(ids, referenceIds, `limit=${limit} order mismatch`);
    }
    assert.equal(pages.at(-1).nextOffset, undefined);

    // Every word-matching decoy (name, description, task, split, negated) plus
    // wrong-kind and wrong-category entries must be counted as hidden.
    assert.equal(session.result.hidden.total, 7);
    assert.equal(session.result.hidden.best.length, 3);
    assert.ok(
      session.result.hidden.best.every((item) => item.hiddenBy.length > 0),
    );

    for (const hit of hits) {
      const detail = session.details(hit.id);
      assert.ok(detail);
      assert.equal(detail.id, hit.id);
      assert.equal(detail.name, byId.get(hit.id).name);
      assert.equal(detail.kind.value, TARGET_KIND);
      assert.equal(detail.category?.value, TARGET_CATEGORY);
      assert.equal(detail.useCases?.origin, EXPECTED_ORIGINS.get(hit.id));
      assert.equal(
        detail.useCases?.value.length,
        EXPECTED_USE_CASE_COUNTS.get(hit.id),
      );
      assertAllUseCasesContain(detail, ["offline", "audit"]);

      // Mutating returned detail must not affect later reads.
      const originalName = detail.name;
      detail.name = "MUTATED_NAME";
      assert.equal(session.details(hit.id)?.name, originalName);
    }

    // Agent query wrapper must surface identical paged IDs and detail provenance.
    const agentSession = startAgentQuery(index, { ...query, limit });
    const agentCollected = collectAllAgentPages(agentSession);
    assert.deepEqual(agentCollected.refs, ids);
    assert.equal(agentSession.firstPage.hiddenTotal, 7);
    for (const ref of agentCollected.refs) {
      const rawDetail = agentSession.details(ref, "raw");
      const printedDetail = agentSession.details(
        JSON.stringify(ref),
        "printed",
      );
      assert.equal(printedDetail, rawDetail);
      assert.match(rawDetail, new RegExp(`^Ref: ${JSON.stringify(ref)}$`, "m"));
      assert.match(rawDetail, new RegExp(`^Name: ${byId.get(ref).name}$`, "m"));
      if (EXPECTED_ORIGINS.get(ref) === "worked-out") {
        assert.match(rawDetail, /^Use cases: .* \(worked out\)$/m);
      } else {
        assert.match(rawDetail, /^Use cases: (?!.*\(worked out\)).+$/m);
      }
    }
  }
});

test("multiple use cases per entry match when any single item holds all filter words", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", buildCorpus());

  // Matches the first worked-out use case on hit:worked-out-multi only.
  const nightly = startLocalQuery(index, {
    filters: { useCase: "nightly snapshots" },
    limit: 5,
  });
  assert.deepEqual(
    nightly.result.hits.map((hit) => hit.id),
    ["hit:worked-out-multi"],
  );
  const nightlyDetail = nightly.details("hit:worked-out-multi");
  assert.equal(nightlyDetail?.useCases?.origin, "worked-out");
  assert.deepEqual(nightlyDetail?.useCases?.value, [
    "reviewing nightly snapshots",
    "preparing an offline audit report",
  ]);

  // Matches the first stated use case on hit:stated-multi only.
  const smoke = startLocalQuery(index, {
    filters: { useCase: "daily smoke" },
    limit: 5,
  });
  assert.deepEqual(
    smoke.result.hits.map((hit) => hit.id),
    ["hit:stated-multi"],
  );
  const smokeDetail = smoke.details("hit:stated-multi");
  assert.equal(smokeDetail?.useCases?.origin, "stated");
  assert.equal(smokeDetail?.useCases?.value.length, 3);

  // Split words across separate use cases must never match together.
  const splitCheck = startLocalQuery(index, {
    filters: { useCase: "offline audit" },
    limit: 20,
  });
  assert.ok(
    !splitCheck.result.hits.some((hit) => hit.id === "decoy:split-use-cases"),
  );
});

test("clearing only the useCase filter restores hidden field decoys while keeping text, kind, and category", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", buildCorpus());

  const narrowed = startLocalQuery(index, {
    text: QUERY_TEXT,
    filters: {
      kind: TARGET_KIND,
      category: TARGET_CATEGORY,
      useCase: USE_CASE_FILTER,
    },
    limit: 20,
  });
  const narrowedIds = narrowed.result.hits.map((hit) => hit.id);
  assert.deepEqual(narrowedIds, EXPECTED_COMBINED_IDS);

  for (const limit of [1, 2, 5]) {
    const cleared = startLocalQuery(index, {
      text: QUERY_TEXT,
      filters: {
        kind: TARGET_KIND,
        category: TARGET_CATEGORY,
      },
      limit,
    });
    const { hits } = collectAllPages(cleared);
    const clearedIds = hits.map((hit) => hit.id);

    assert.equal(new Set(clearedIds).size, clearedIds.length);
    assert.deepEqual(clearedIds, EXPECTED_CLEARED_USE_CASE_IDS);

    // Relative ranking order of the previously matching entries is preserved.
    const preservedOrder = clearedIds.filter((id) => narrowedIds.includes(id));
    assert.deepEqual(preservedOrder, narrowedIds);

    // Wrong-kind and wrong-category entries remain hidden.
    assert.ok(!clearedIds.includes("uc-only:wrong-kind"));
    assert.ok(!clearedIds.includes("uc-only:wrong-category"));
    assert.equal(cleared.result.hidden.total, 2);
    assert.deepEqual(cleared.result.hidden.best.map((item) => item.id).sort(), [
      "uc-only:wrong-category",
      "uc-only:wrong-kind",
    ]);
  }
});

test("keeps the stored index unchanged and matches standalone searchIndex ranking", async () => {
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const corpus = buildCorpus();
  await index.add("saved", corpus);
  const beforeStoredText = file.snapshot();

  const query = {
    text: QUERY_TEXT,
    filters: {
      kind: TARGET_KIND,
      category: TARGET_CATEGORY,
      useCase: USE_CASE_FILTER,
    },
    limit: 2,
  };

  const session = startLocalQuery(index, query);
  const { hits } = collectAllPages(session);
  for (const hit of hits) {
    assert.equal(session.details(hit.id)?.id, hit.id);
  }

  const direct = searchIndex(
    corpus.map((entry) => inferFields(structuredClone(entry))),
    { ...query, limit: 20 },
  );
  assert.deepEqual(
    hits.map((hit) => hit.id),
    direct.hits.map((hit) => hit.id),
  );

  // Stored file text and stored entries remain unmodified (no worked-out useCases saved).
  assert.equal(file.snapshot(), beforeStoredText);
  assert.equal(index.get("hit:worked-out-single")?.useCases, undefined);
  assert.equal(index.get("hit:worked-out-multi")?.useCases, undefined);
  assert.equal(index.get("decoy:description-only")?.useCases, undefined);
});
