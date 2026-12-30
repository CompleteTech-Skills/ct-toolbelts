import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";

const SITE_CHECK_YAML = [
  "format_version: 1",
  "name: site-check",
  "version: 1.0.0",
  "description: Check a small website before release.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a website",
  "  - review accessibility issues",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  "    commit: 0123456789abcdef0123456789abcdef01234567",
  "",
].join("\n");

const MIXED_METADATA_YAML = [
  "format_version: 1",
  "name: web-helper",
  "version: 0.2.0",
  "description: Helper belt with mixed task and category formats.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - deploy static pages",
  "  - build",
  "  - Check links",
  "category: web",
  "items:",
  "  - kind: tool",
  "    server: web-tools",
  "    package: npm:@example-org/web-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  "        fingerprint: sha256:" + "a".repeat(64),
  "",
].join("\n");

const STARTER_NAME_YAML = [
  "format_version: 1",
  "name: starter-web",
  "version: 1.0.0",
  "description: Ordinary public belt whose name happens to mention starter.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - scaffold a project",
  "category: software-development",
  "items:",
  "  - kind: skill",
  "    name: scaffold",
  "    repo: github.com/example-org/starter-skills",
  "    path: skills/scaffold",
  "    commit: fedcba9876543210fedcba9876543210fedcba98",
  "",
].join("\n");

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

function makeIndex(
  file,
  body,
  now = () => new Date("2026-12-30T12:00:00.000Z"),
) {
  return createPublicBeltIndex({
    url: INDEX_URL,
    file,
    now,
    parse: parsePublicBeltList,
    fetch: async () => new Response(body, { status: 200 }),
  });
}

test("bridges buildBeltList output through createPublicBeltIndex with searchable tasks", async () => {
  const built = buildBeltList([
    { name: "site-check.yaml", text: SITE_CHECK_YAML },
    { name: "starter-web.yaml", text: STARTER_NAME_YAML },
  ]);
  assert.equal(built.ok, true);

  const file = memoryFile();
  const index = makeIndex(file, built.text);
  const result = await index.get();

  assert.equal(result.from, "download");
  assert.equal(result.skipped, 0);
  assert.equal(result.entries.length, 2);

  const siteCheck = result.entries.find((e) => e.name === "site-check");
  assert.ok(siteCheck);
  assert.equal(siteCheck.id, 'belt:["public-list","belts/site-check.yaml"]');
  assert.equal(siteCheck.version, "1.0.0");
  assert.equal(siteCheck.description, "Check a small website before release.");
  assert.deepEqual(siteCheck.kind, { value: "belt", origin: "stated" });
  assert.deepEqual(siteCheck.sources, {
    value: ["public-belt-list"],
    origin: "stated",
  });
  assert.deepEqual(siteCheck.tasks, {
    value: [
      { verb: "check", object: "a website" },
      { verb: "review", object: "accessibility issues" },
    ],
    origin: "stated",
  });
  assert.deepEqual(siteCheck.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(siteCheck.sourceCategories, ["testing-and-quality"]);
  assert.equal(siteCheck.private, false);
  assert.equal(siteCheck.mayBeSaved, true);
  assert.equal("provider" in siteCheck, false);

  // Never give starters special treatment or inferred trust.
  const starter = result.entries.find((e) => e.name === "starter-web");
  assert.ok(starter);
  assert.equal("provider" in starter, false);
  assert.equal("useCases" in starter, false);
  assert.deepEqual(starter.kind, { value: "belt", origin: "stated" });
  assert.deepEqual(starter.sources, {
    value: ["public-belt-list"],
    origin: "stated",
  });

  // Search works by task text, task filter, and category filter.
  const byTask = searchIndex(result.entries, {
    filters: { kind: "belt", task: "check website" },
  });
  assert.deepEqual(
    byTask.hits.map((h) => h.id),
    [siteCheck.id],
  );

  const byCategory = searchIndex(result.entries, {
    filters: { category: "testing-and-quality" },
  });
  assert.deepEqual(
    byCategory.hits.map((h) => h.id),
    [siteCheck.id],
  );

  // Cached reload returns identical entries without refetching.
  const saved = await index.get();
  assert.equal(saved.from, "saved");
  assert.deepEqual(saved.entries, result.entries);
});

test("handles incompatible task and category values honestly", () => {
  const built = buildBeltList([
    { name: "web-helper.yaml", text: MIXED_METADATA_YAML },
  ]);
  assert.equal(built.ok, true);

  const entries = parsePublicBeltList(built.text);
  assert.equal(entries.length, 1);
  const entry = entries[0];

  assert.deepEqual(entry.tasks, {
    value: [{ verb: "deploy", object: "static pages" }],
    origin: "stated",
  });
  assert.deepEqual(entry.sourceTags, ["build", "Check links"]);
  assert.equal("category" in entry, false);
  assert.deepEqual(entry.sourceCategories, ["web"]);

  // Incompatible values remain text-searchable without fabricating canonical fields.
  const tagSearch = searchIndex(entries, { text: "Check links" });
  assert.deepEqual(
    tagSearch.hits.map((h) => h.id),
    [entry.id],
  );
  const categorySearch = searchIndex(entries, { text: "web" });
  assert.deepEqual(
    categorySearch.hits.map((h) => h.id),
    [entry.id],
  );
});

test("belt identity stays stable across version and content updates", () => {
  const v1 = buildBeltList([
    { name: "site-check.yaml", text: SITE_CHECK_YAML },
  ]);
  const v2 = buildBeltList([
    {
      name: "site-check.yaml",
      text: SITE_CHECK_YAML.replace("version: 1.0.0", "version: 2.3.1").replace(
        "Check a small website before release.",
        "Updated description.",
      ),
    },
  ]);
  assert.equal(v1.ok, true);
  assert.equal(v2.ok, true);

  const first = parsePublicBeltList(v1.text)[0];
  const second = parsePublicBeltList(v2.text)[0];
  assert.equal(first.id, second.id);
  assert.equal(first.version, "1.0.0");
  assert.equal(second.version, "2.3.1");
  assert.equal(second.description, "Updated description.");
});

test("supports an empty version 1 list through the cache", async () => {
  const built = buildBeltList([]);
  assert.equal(built.ok, true);

  const file = memoryFile();
  const index = makeIndex(file, built.text);
  const result = await index.get();

  assert.equal(result.from, "download");
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.entries, []);
});

test("rejects unsupported list versions without replacing good cached data", async () => {
  const built = buildBeltList([
    { name: "site-check.yaml", text: SITE_CHECK_YAML },
  ]);
  assert.equal(built.ok, true);

  const file = memoryFile();
  const goodIndex = makeIndex(file, built.text);
  const good = await goodIndex.get();
  assert.equal(good.from, "download");
  assert.equal(good.entries.length, 1);
  const savedBefore = file.text;

  const unsupported = JSON.stringify({
    list_version: 2,
    belts: JSON.parse(built.text).belts,
  });
  const badIndex = makeIndex(file, unsupported);
  const fallback = await badIndex.get({ refresh: true });

  assert.equal(fallback.from, "stale");
  assert.deepEqual(fallback.entries, good.entries);
  assert.equal(file.text, savedBefore);

  // Without good cached data, unsupported version fails clearly.
  const emptyFile = memoryFile();
  const uncachedBad = makeIndex(emptyFile, unsupported);
  await assert.rejects(
    uncachedBad.get(),
    /unsupported public belt list version/i,
  );
  assert.equal(emptyFile.text, undefined);
});

test("rejects invalid envelopes, bad records, wrong license, and case clashes", () => {
  const validBuilt = buildBeltList([
    { name: "site-check.yaml", text: SITE_CHECK_YAML },
  ]);
  assert.equal(validBuilt.ok, true);
  const validEnvelope = JSON.parse(validBuilt.text);

  assert.throws(() => parsePublicBeltList("not json"), /valid JSON/i);
  assert.throws(() => parsePublicBeltList("[]"), /object/i);
  assert.throws(
    () => parsePublicBeltList(JSON.stringify({ list_version: 1 })),
    /required/i,
  );
  assert.throws(
    () =>
      parsePublicBeltList(JSON.stringify({ ...validEnvelope, extra: true })),
    /unknown key/i,
  );
  assert.throws(
    () =>
      parsePublicBeltList(
        JSON.stringify({ list_version: 1, belts: "not-an-array" }),
      ),
    /array/i,
  );

  // Wrong license fails checkPublicBelt validation.
  const unlicensed = buildBeltList([
    {
      name: "site-check.yaml",
      text: SITE_CHECK_YAML.replace("license: CC-BY-4.0", "license: MIT"),
    },
  ]);
  assert.equal(unlicensed.ok, true);
  assert.throws(() => parsePublicBeltList(unlicensed.text), /CC-BY-4\.0/);

  // Bad file prefix or name mismatch.
  assert.throws(
    () =>
      parsePublicBeltList(
        JSON.stringify({
          list_version: 1,
          belts: [{ ...validEnvelope.belts[0], file: "other/site-check.yaml" }],
        }),
      ),
    /belts\//,
  );
  assert.throws(
    () =>
      parsePublicBeltList(
        JSON.stringify({
          list_version: 1,
          belts: [{ ...validEnvelope.belts[0], file: "belts/other.yaml" }],
        }),
      ),
    /invalid/i,
  );

  // Invalid sha256.
  assert.throws(
    () =>
      parsePublicBeltList(
        JSON.stringify({
          list_version: 1,
          belts: [{ ...validEnvelope.belts[0], sha256: "not-a-hash" }],
        }),
      ),
    /sha256/i,
  );

  // Case-clashing file names.
  const upperBelt = {
    ...validEnvelope.belts[0],
    file: "belts/Site-Check.yaml",
    belt: { ...validEnvelope.belts[0].belt, name: "Site-Check" },
  };
  assert.throws(
    () =>
      parsePublicBeltList(
        JSON.stringify({
          list_version: 1,
          belts: [validEnvelope.belts[0], upperBelt],
        }),
      ),
    /case/i,
  );
});
