import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { reviewPublicListReappearingVersions } from "../packages/core/src/public-list-reappearing-versions.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "11223344556677889900aabbccddeeff00112233";
const TOOL_FP_A = `sha256:${"a".repeat(64)}`;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function skillBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  commit = COMMIT_A,
  style = "block",
  comment,
  lineEnding = "\n",
}) {
  const lines = [];
  if (comment !== undefined) {
    lines.push(`# ${comment}`);
  }
  if (style === "flow") {
    lines.push(
      "format_version: 1",
      `name: "${name}"`,
      `version: '${version}'`,
      `description: "${description}"`,
      "license: 'CC-BY-4.0'",
      `tasks: [${tasks.map((task) => `"${task}"`).join(", ")}]`,
      `category: "${category}"`,
      "items: [",
      `  { kind: skill, name: "${name}-skill", repo: github.com/example-org/sample-skills, path: "skills/${name}", commit: "${commit}" }`,
      "]",
      "",
    );
    return lines.join(lineEnding);
  }
  lines.push(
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
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "",
  );
  return lines.join(lineEnding);
}

function toolBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  server = `${name}-tools`,
  pkg = `npm:@example-org/${name}-tools@1.2.3`,
  tools = [{ name: "summarize_rows", fingerprint: TOOL_FP_A }],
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
    "  - kind: tool",
    `    server: ${server}`,
    `    package: ${pkg}`,
    "    tools:",
    ...tools.flatMap((tool) => [
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
    "",
  ].join("\n");
}

async function makeWorkspace(t) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-return-search-parity-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeBelts(folder, files) {
  for (const [name, text] of files) {
    await writeFile(path.join(folder, name), text, "utf8");
  }
}

async function buildEdition(folder, artifactPath) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  await writeBeltList(artifactPath, result.text);
  const bytes = await readFile(artifactPath);
  const text = utf8Decoder.decode(bytes);
  assert.equal(text, result.text);
  return { result, bytes, text };
}

function makeBytesConsumer({ cachePath, getCurrentBytes, now }) {
  let fetches = 0;
  const index = createPublicBeltIndex({
    url: INDEX_URL,
    file: nodeCacheFile(cachePath),
    fetch: async (url, init) => {
      assert.equal(url, INDEX_URL);
      assert.equal(init?.method, "GET");
      assert.equal(init?.credentials, "omit");
      fetches += 1;
      return new Response(new Uint8Array(getCurrentBytes()), { status: 200 });
    },
    now,
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });
  return {
    index,
    get fetches() {
      return fetches;
    },
  };
}

function hitNames(entries, result) {
  const namesById = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => namesById.get(hit.id));
}

function entryByFile(list, file) {
  const found = list.belts.find((entry) => entry.file === file);
  assert.ok(found, `expected belt list entry for ${file}`);
  return found;
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

test("returning public belt under same version refreshes search parity without stale survivors", async (t) => {
  const root = await makeWorkspace(t);
  const beltsDir = path.join(root, "belts");
  const currentListPath = path.join(root, "current-index.json");
  const cachePath = path.join(root, "consumer-cache.json");
  await mkdir(beltsDir);

  let nowMs = Date.parse("2026-12-30T12:00:00.000Z");
  let currentBytes = new Uint8Array();
  const consumer = makeBytesConsumer({
    cachePath,
    getCurrentBytes: () => currentBytes,
    now: () => new Date(nowMs),
  });

  const alphaInitial = skillBeltYaml({
    name: "alpha",
    version: "1.0.0",
    description: "Inspect static HTML pages for broken links.",
    tasks: ["audit broken links", "verify sitemap entries"],
    category: "testing-and-quality",
    commit: COMMIT_A,
  });
  const bravoNeighbor = toolBeltYaml({
    name: "bravo",
    version: "1.0.0",
    description: "Summarize tabular CSV exports.",
    tasks: ["summarize csv exports"],
    category: "data-and-analysis",
  });
  const charlieRemoved = skillBeltYaml({
    name: "charlie",
    version: "1.0.0",
    description: "Scan container manifests for exposed secrets.",
    tasks: ["scan container manifests"],
    category: "security",
    commit: COMMIT_B,
  });
  const deltaInitial = skillBeltYaml({
    name: "delta",
    version: "1.0.0",
    description: "Check DNS records before cutover.",
    tasks: ["check dns records"],
    category: "infrastructure",
    commit: COMMIT_C,
  });

  await writeBelts(beltsDir, [
    ["alpha.yaml", alphaInitial],
    ["bravo.yaml", bravoNeighbor],
    ["charlie.yaml", charlieRemoved],
    ["delta.yaml", deltaInitial],
  ]);

  const edition0 = await buildEdition(beltsDir, currentListPath);
  currentBytes = edition0.bytes;

  const initialRead = await consumer.index.get();
  assert.equal(initialRead.from, "download");
  assert.equal(initialRead.skipped, 0);
  assert.equal(consumer.fetches, 1);
  assert.deepEqual(
    initialRead.entries.map((entry) => entry.name),
    ["alpha", "bravo", "charlie", "delta"],
  );
  assert.deepEqual(
    hitNames(
      initialRead.entries,
      searchIndex(initialRead.entries, {
        filters: { kind: "belt", task: "audit broken links" },
      }),
    ),
    ["alpha"],
  );
  assert.deepEqual(
    hitNames(
      initialRead.entries,
      searchIndex(initialRead.entries, {
        filters: { kind: "belt", category: "testing-and-quality" },
      }),
    ),
    ["alpha"],
  );
  assert.deepEqual(
    hitNames(
      initialRead.entries,
      searchIndex(initialRead.entries, {
        filters: { kind: "belt", task: "scan container manifests" },
      }),
    ),
    ["charlie"],
  );

  // Failed intermediate build before disappearance leaves serialized bytes and consumer untouched.
  const invalidAlpha = alphaInitial.replace(
    "license: CC-BY-4.0",
    "license: MIT",
  );
  await writeFile(path.join(beltsDir, "alpha.yaml"), invalidAlpha, "utf8");
  const failedPreRemoval = buildBeltList(await readBeltFolder(beltsDir));
  assert.equal(failedPreRemoval.ok, false);
  assert.ok(
    failedPreRemoval.problems.some(
      (problem) => problem.file === "belts/alpha.yaml",
    ),
  );
  assert.deepEqual(await readFile(currentListPath), edition0.bytes);
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([edition0.result, failedPreRemoval]),
    /builds\[1\]/,
  );

  nowMs += 5_000;
  const stillEdition0 = await consumer.index.get({ refresh: true });
  assert.equal(stillEdition0.from, "download");
  assert.deepEqual(stillEdition0.entries, initialRead.entries);

  // Edition 1: alpha, charlie, and delta disappear; unchanged neighbor bravo remains.
  await unlink(path.join(beltsDir, "alpha.yaml"));
  await unlink(path.join(beltsDir, "charlie.yaml"));
  await unlink(path.join(beltsDir, "delta.yaml"));

  const edition1 = await buildEdition(beltsDir, currentListPath);
  assert.equal(isListCurrent(edition0.text, edition1.text), false);
  assert.deepEqual(
    edition1.result.list.belts.map((entry) => entry.file),
    ["belts/bravo.yaml"],
  );
  currentBytes = edition1.bytes;

  nowMs += 5_000;
  const absentRead = await consumer.index.get({ refresh: true });
  assert.equal(absentRead.from, "download");
  assert.deepEqual(
    absentRead.entries.map((entry) => entry.name),
    ["bravo"],
  );
  assert.deepEqual(
    absentRead.entries[0],
    initialRead.entries.find((entry) => entry.name === "bravo"),
  );
  for (const query of [
    { filters: { kind: "belt", task: "audit broken links" } },
    { filters: { kind: "belt", task: "scan container manifests" } },
    { filters: { kind: "belt", task: "check dns records" } },
    { text: "broken links", filters: { kind: "belt" } },
  ]) {
    assert.equal(searchIndex(absentRead.entries, query).total, 0);
  }

  // Failed intermediate return build leaves Edition 1 artifact and consumer state unchanged.
  const brokenReturnAlpha = [
    "format_version: 2",
    "name: alpha",
    "version: 1.0.0",
    "description: Broken format version return.",
    "license: CC-BY-4.0",
    "tasks: [prepare release notes]",
    "category: writing-and-content",
    "items: []",
    "",
  ].join("\n");
  await writeFile(path.join(beltsDir, "alpha.yaml"), brokenReturnAlpha, "utf8");
  const failedReturn = buildBeltList(await readBeltFolder(beltsDir));
  assert.equal(failedReturn.ok, false);
  assert.ok(
    failedReturn.problems.some(
      (problem) => problem.file === "belts/alpha.yaml",
    ),
  );
  assert.deepEqual(await readFile(currentListPath), edition1.bytes);
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([
        edition0.result,
        edition1.result,
        failedReturn,
      ]),
    /builds\[2\]/,
  );

  nowMs += 5_000;
  const stillEdition1 = await consumer.index.get({ refresh: true });
  assert.deepEqual(stillEdition1.entries, absentRead.entries);

  // Edition 2: alpha returns under the same version with revised discovery metadata;
  // delta returns under the same version with only a source formatting change;
  // bravo remains untouched; charlie stays removed.
  const alphaReturned = skillBeltYaml({
    name: "alpha",
    version: "1.0.0",
    description: "Draft release checklists and changelog dates.",
    tasks: ["prepare release notes", "check changelog dates"],
    category: "writing-and-content",
    commit: COMMIT_A,
  });
  const deltaReformatted = skillBeltYaml({
    name: "delta",
    version: "1.0.0",
    description: "Check DNS records before cutover.",
    tasks: ["check dns records"],
    category: "infrastructure",
    commit: COMMIT_C,
    style: "flow",
    comment: "Reformatted YAML without changing belt semantics",
    lineEnding: "\r\n",
  });
  await writeBelts(beltsDir, [
    ["delta.yaml", deltaReformatted],
    ["alpha.yaml", alphaReturned],
  ]);

  const edition2 = await buildEdition(beltsDir, currentListPath);
  currentBytes = edition2.bytes;

  nowMs += 5_000;
  const returnedRead = await consumer.index.get({ refresh: true });
  assert.equal(returnedRead.from, "download");
  assert.equal(returnedRead.skipped, 0);
  assert.deepEqual(
    returnedRead.entries.map((entry) => entry.name),
    ["alpha", "bravo", "delta"],
  );

  // Use public-list-reappearing-versions on successful builds to identify the changed edition.
  const successfulBuilds = [edition0.result, edition1.result, edition2.result];
  const snapshot = structuredClone(successfulBuilds);
  const review = reviewPublicListReappearingVersions(successfulBuilds);
  assert.deepEqual(successfulBuilds, snapshot);

  const alpha0 = entryByFile(edition0.result.list, "belts/alpha.yaml");
  const alpha2 = entryByFile(edition2.result.list, "belts/alpha.yaml");
  const bravo0 = entryByFile(edition0.result.list, "belts/bravo.yaml");
  const bravo1 = entryByFile(edition1.result.list, "belts/bravo.yaml");
  const bravo2 = entryByFile(edition2.result.list, "belts/bravo.yaml");
  const delta0 = entryByFile(edition0.result.list, "belts/delta.yaml");
  const delta2 = entryByFile(edition2.result.list, "belts/delta.yaml");

  assert.equal(bravo0.sha256, bravo1.sha256);
  assert.equal(bravo1.sha256, bravo2.sha256);
  assert.notEqual(delta0.sha256, delta2.sha256);
  assert.deepEqual(delta2.belt, delta0.belt);
  assert.deepEqual(review, {
    reusedVersions: [
      {
        file: "belts/alpha.yaml",
        previousFile: "belts/alpha.yaml",
        name: "alpha",
        version: "1.0.0",
        previousSha256: alpha0.sha256,
        nextSha256: alpha2.sha256,
        changedGroups: ["discovery_metadata"],
        previousBuildIndex: 0,
        nextBuildIndex: 2,
      },
    ],
    sourceOnlyChanges: [
      {
        file: "belts/delta.yaml",
        previousFile: "belts/delta.yaml",
        name: "delta",
        version: "1.0.0",
        previousSha256: delta0.sha256,
        nextSha256: delta2.sha256,
        previousBuildIndex: 0,
        nextBuildIndex: 2,
      },
    ],
  });

  // Verify old tasks, old description, and old category stop matching for alpha.
  for (const retiredQuery of [
    { filters: { kind: "belt", task: "audit broken links" } },
    { text: "audit broken links", filters: { kind: "belt" } },
    { filters: { kind: "belt", task: "verify sitemap entries" } },
    { text: "verify sitemap entries", filters: { kind: "belt" } },
    { text: "broken links", filters: { kind: "belt" } },
    { filters: { kind: "belt", category: "testing-and-quality" } },
  ]) {
    const res = searchIndex(returnedRead.entries, retiredQuery);
    assert.equal(res.total, 0, JSON.stringify(retiredQuery));
    assert.deepEqual(res.hits, []);
  }

  // Searching new alpha description text under its old category hides alpha by category.
  const hiddenByOldCategory = searchIndex(returnedRead.entries, {
    text: "release checklists",
    filters: { kind: "belt", category: "testing-and-quality" },
  });
  assert.equal(hiddenByOldCategory.total, 0);
  assert.equal(hiddenByOldCategory.hidden.total, 1);
  assert.equal(
    hiddenByOldCategory.hidden.best[0].id,
    'belt:["public-list","belts/alpha.yaml"]',
  );
  assert.deepEqual(hiddenByOldCategory.hidden.best[0].hiddenBy, ["category"]);

  // Verify revised tasks, description, and category reach the reader.
  const alphaEntry = returnedRead.entries.find(
    (entry) => entry.name === "alpha",
  );
  assert.ok(alphaEntry);
  assert.equal(alphaEntry.version, "1.0.0");
  assert.equal(
    alphaEntry.description,
    "Draft release checklists and changelog dates.",
  );
  assert.deepEqual(alphaEntry.category, {
    value: "writing-and-content",
    origin: "stated",
  });
  assert.deepEqual(alphaEntry.sourceCategories, ["writing-and-content"]);
  assert.deepEqual(alphaEntry.tasks, {
    value: [
      { verb: "prepare", object: "release notes" },
      { verb: "check", object: "changelog dates" },
    ],
    origin: "stated",
  });

  const newTaskSearch = searchIndex(returnedRead.entries, {
    filters: { kind: "belt", task: "prepare release notes" },
  });
  assert.deepEqual(hitNames(returnedRead.entries, newTaskSearch), ["alpha"]);
  assert.match(newTaskSearch.hits[0].line, /writing-and-content/);
  assert.match(
    newTaskSearch.hits[0].line,
    /Draft release checklists and changelog dates\./,
  );

  const secondNewTaskSearch = searchIndex(returnedRead.entries, {
    filters: { kind: "belt", task: "check changelog dates" },
  });
  assert.deepEqual(hitNames(returnedRead.entries, secondNewTaskSearch), [
    "alpha",
  ]);

  const descriptionSearch = searchIndex(returnedRead.entries, {
    text: "release checklists",
    filters: { kind: "belt" },
  });
  assert.deepEqual(hitNames(returnedRead.entries, descriptionSearch), [
    "alpha",
  ]);
  assert.ok(
    descriptionSearch.hits[0].matched.some(
      (match) => match.field === "description",
    ),
  );

  const newCategorySearch = searchIndex(returnedRead.entries, {
    filters: { kind: "belt", category: "writing-and-content" },
  });
  assert.deepEqual(hitNames(returnedRead.entries, newCategorySearch), [
    "alpha",
  ]);

  // Verify unchanged neighbor and source-formatting-changed belt stay searchable and unchanged.
  assert.deepEqual(
    returnedRead.entries.find((entry) => entry.name === "bravo"),
    initialRead.entries.find((entry) => entry.name === "bravo"),
  );
  assert.deepEqual(
    returnedRead.entries.find((entry) => entry.name === "delta"),
    initialRead.entries.find((entry) => entry.name === "delta"),
  );
  assert.deepEqual(
    hitNames(
      returnedRead.entries,
      searchIndex(returnedRead.entries, {
        filters: { kind: "belt", task: "summarize csv exports" },
      }),
    ),
    ["bravo"],
  );
  assert.deepEqual(
    hitNames(
      returnedRead.entries,
      searchIndex(returnedRead.entries, {
        filters: { kind: "belt", task: "check dns records" },
      }),
    ),
    ["delta"],
  );

  // Verify no removed entry survives in current entries or in the saved cache.
  assert.equal(
    returnedRead.entries.some((entry) => entry.name === "charlie"),
    false,
  );
  for (const removedQuery of [
    { text: "charlie", filters: { kind: "belt" } },
    { filters: { kind: "belt", task: "scan container manifests" } },
    { text: "exposed secrets", filters: { kind: "belt" } },
    { filters: { kind: "belt", category: "security" } },
  ]) {
    const res = searchIndex(returnedRead.entries, removedQuery);
    assert.equal(res.total, 0);
    assert.equal(res.hidden.total, 0);
  }

  const reopenedOffline = createPublicBeltIndex({
    url: INDEX_URL,
    file: nodeCacheFile(cachePath),
    fetch: async () => {
      throw new Error("offline");
    },
    now: () => new Date(nowMs + 1_000),
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });
  const savedRead = await reopenedOffline.get();
  assert.equal(savedRead.from, "saved");
  assert.deepEqual(savedRead.entries, returnedRead.entries);

  // Fresh rebuild in a separate folder with permuted file write order matches byte-for-byte.
  const freshBeltsDir = path.join(root, "fresh-belts");
  const freshListPath = path.join(root, "fresh-index.json");
  const freshCachePath = path.join(root, "fresh-cache.json");
  await mkdir(freshBeltsDir);
  await writeBelts(freshBeltsDir, [
    ["delta.yaml", deltaReformatted],
    ["bravo.yaml", bravoNeighbor],
    ["alpha.yaml", alphaReturned],
  ]);

  const freshEdition = await buildEdition(freshBeltsDir, freshListPath);
  assert.equal(freshEdition.text, edition2.text);
  assert.deepEqual(freshEdition.bytes, edition2.bytes);

  const freshConsumer = makeBytesConsumer({
    cachePath: freshCachePath,
    getCurrentBytes: () => freshEdition.bytes,
    now: () => new Date(nowMs),
  });
  const freshRead = await freshConsumer.index.get();
  assert.equal(freshRead.from, "download");
  assert.deepEqual(freshRead.entries, returnedRead.entries);
  assert.deepEqual(freshRead.entries, parsePublicBeltList(edition2.text));

  const parityQueries = [
    { filters: { kind: "belt", task: "audit broken links" } },
    { filters: { kind: "belt", task: "prepare release notes" } },
    { filters: { kind: "belt", category: "writing-and-content" } },
    { filters: { kind: "belt", category: "testing-and-quality" } },
    { text: "release checklists", filters: { kind: "belt" } },
    { filters: { kind: "belt", task: "summarize csv exports" } },
    { filters: { kind: "belt", task: "check dns records" } },
    { filters: { kind: "belt", task: "scan container manifests" } },
  ];
  for (const query of parityQueries) {
    assert.deepEqual(
      searchIndex(returnedRead.entries, query),
      searchIndex(freshRead.entries, query),
      JSON.stringify(query),
    );
  }

  // Permuting input file order yields identical serialized lists, search entries, and review output.
  const edition2Files = [
    { name: "alpha.yaml", text: alphaReturned },
    { name: "bravo.yaml", text: bravoNeighbor },
    { name: "delta.yaml", text: deltaReformatted },
  ];
  for (const order of permutations(edition2Files)) {
    const permuted = buildBeltList(order);
    assert.equal(permuted.ok, true);
    assert.equal(permuted.text, freshEdition.text);
    assert.deepEqual(parsePublicBeltList(permuted.text), freshRead.entries);
    assert.deepEqual(
      reviewPublicListReappearingVersions([
        edition0.result,
        edition1.result,
        permuted,
      ]),
      review,
    );
  }

  // Existing stale-list check catches every earlier serialized artifact and accepts the current one.
  assert.equal(isListCurrent(edition0.text, edition2.text), false);
  assert.equal(isListCurrent(edition1.text, edition2.text), false);
  assert.equal(isListCurrent(edition0.text, freshEdition.text), false);
  assert.equal(isListCurrent(edition1.text, freshEdition.text), false);
  assert.equal(
    isListCurrent(edition0.text.replace(/\n/g, "\r\n"), freshEdition.text),
    false,
  );
  assert.equal(
    isListCurrent(edition1.text.replace(/\n/g, "\r\n"), freshEdition.text),
    false,
  );
  assert.equal(isListCurrent(edition2.text, freshEdition.text), true);
  assert.equal(
    isListCurrent(edition2.text.replace(/\n/g, "\r\n"), freshEdition.text),
    true,
  );
});

test("failed intermediate build cannot establish a disappearance gap or corrupt saved consumer state", async (t) => {
  const root = await makeWorkspace(t);
  const beltsDir = path.join(root, "belts");
  const listPath = path.join(root, "index.json");
  const cachePath = path.join(root, "cache.json");
  await mkdir(beltsDir);

  let nowMs = Date.parse("2026-12-30T13:00:00.000Z");
  let servedBytes = new Uint8Array();
  const consumer = makeBytesConsumer({
    cachePath,
    getCurrentBytes: () => servedBytes,
    now: () => new Date(nowMs),
  });

  const alphaV1 = skillBeltYaml({
    name: "alpha",
    version: "1.0.0",
    description: "Check accessibility landmarks.",
    tasks: ["check accessibility landmarks"],
    category: "testing-and-quality",
    commit: COMMIT_A,
  });
  const bravo = toolBeltYaml({
    name: "bravo",
    version: "1.0.0",
    description: "Summarize tabular CSV exports.",
    tasks: ["summarize csv exports"],
    category: "data-and-analysis",
  });

  await writeBelts(beltsDir, [
    ["alpha.yaml", alphaV1],
    ["bravo.yaml", bravo],
  ]);
  const first = await buildEdition(beltsDir, listPath);
  servedBytes = first.bytes;

  const initial = await consumer.index.get();
  assert.equal(initial.from, "download");
  assert.deepEqual(
    initial.entries.map((entry) => entry.name),
    ["alpha", "bravo"],
  );

  // Remove alpha while simultaneously breaking bravo so the intermediate build fails.
  await unlink(path.join(beltsDir, "alpha.yaml"));
  await writeFile(
    path.join(beltsDir, "bravo.yaml"),
    bravo.replace("name: bravo", "name: mismatched-bravo"),
    "utf8",
  );
  const failedWithAlphaMissing = buildBeltList(await readBeltFolder(beltsDir));
  assert.equal(failedWithAlphaMissing.ok, false);
  assert.deepEqual(await readFile(listPath), first.bytes);

  // If corrupted bytes are ever handed to the consumer, it refuses them and retains the last valid edition.
  servedBytes = new TextEncoder().encode('{"list_version":1,"belts":[bad');
  nowMs += 5_000;
  const preserved = await consumer.index.get({ refresh: true });
  assert.equal(preserved.from, "stale");
  assert.deepEqual(preserved.entries, initial.entries);

  // Restore valid bravo and write revised alpha under the same version without a successful absence build.
  const alphaRevised = skillBeltYaml({
    name: "alpha",
    version: "1.0.0",
    description: "Draft migration guides for API consumers.",
    tasks: ["draft migration guides"],
    category: "writing-and-content",
    commit: COMMIT_A,
  });
  await writeBelts(beltsDir, [
    ["bravo.yaml", bravo],
    ["alpha.yaml", alphaRevised],
  ]);
  const second = await buildEdition(beltsDir, listPath);
  assert.equal(isListCurrent(first.text, second.text), false);

  // Passing the failed build to reviewPublicListReappearingVersions is rejected,
  // and comparing only successful builds reports no reappearance because no successful gap existed.
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([
        first.result,
        failedWithAlphaMissing,
        second.result,
      ]),
    /builds\[1\]/,
  );
  assert.deepEqual(
    reviewPublicListReappearingVersions([first.result, second.result]),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );

  // Once valid bytes are served, the consumer replaces the stale cache cleanly.
  servedBytes = second.bytes;
  nowMs += 5_000;
  const recovered = await consumer.index.get({ refresh: true });
  assert.equal(recovered.from, "download");
  assert.equal(
    searchIndex(recovered.entries, {
      filters: { kind: "belt", task: "check accessibility landmarks" },
    }).total,
    0,
  );
  assert.deepEqual(
    hitNames(
      recovered.entries,
      searchIndex(recovered.entries, {
        filters: { kind: "belt", task: "draft migration guides" },
      }),
    ),
    ["alpha"],
  );
});

test("source-only formatting return fails stale-list check while keeping search parity across permutations", async (t) => {
  const root = await makeWorkspace(t);
  const beltsDir = path.join(root, "belts");
  const listPath = path.join(root, "index.json");
  const cachePath = path.join(root, "cache.json");
  await mkdir(beltsDir);

  let nowMs = Date.parse("2026-12-30T14:00:00.000Z");
  let servedBytes = new Uint8Array();
  const consumer = makeBytesConsumer({
    cachePath,
    getCurrentBytes: () => servedBytes,
    now: () => new Date(nowMs),
  });

  const bravo = toolBeltYaml({
    name: "bravo",
    version: "1.0.0",
    description: "Summarize tabular CSV exports.",
    tasks: ["summarize csv exports"],
    category: "data-and-analysis",
  });
  const deltaBlock = skillBeltYaml({
    name: "delta",
    version: "1.0.0",
    description: "Check DNS records before cutover.",
    tasks: ["check dns records"],
    category: "infrastructure",
    commit: COMMIT_C,
    style: "block",
  });
  const deltaFlow = skillBeltYaml({
    name: "delta",
    version: "1.0.0",
    description: "Check DNS records before cutover.",
    tasks: ["check dns records"],
    category: "infrastructure",
    commit: COMMIT_C,
    style: "flow",
    comment: "Formatting-only edit",
    lineEnding: "\r\n",
  });

  await writeBelts(beltsDir, [
    ["bravo.yaml", bravo],
    ["delta.yaml", deltaBlock],
  ]);
  const before = await buildEdition(beltsDir, listPath);
  servedBytes = before.bytes;
  const beforeRead = await consumer.index.get();

  await unlink(path.join(beltsDir, "delta.yaml"));
  const gap = await buildEdition(beltsDir, listPath);
  servedBytes = gap.bytes;
  nowMs += 5_000;
  const gapRead = await consumer.index.get({ refresh: true });
  assert.deepEqual(
    gapRead.entries.map((entry) => entry.name),
    ["bravo"],
  );

  await writeFile(path.join(beltsDir, "delta.yaml"), deltaFlow, "utf8");
  const after = await buildEdition(beltsDir, listPath);
  servedBytes = after.bytes;
  nowMs += 5_000;
  const afterRead = await consumer.index.get({ refresh: true });

  // Search entries are identical across the formatting-only return,
  // yet the stale-list check still catches the earlier artifact due to sha256 drift.
  assert.deepEqual(afterRead.entries, beforeRead.entries);
  assert.equal(isListCurrent(before.text, after.text), false);
  assert.equal(isListCurrent(gap.text, after.text), false);

  const review = reviewPublicListReappearingVersions([
    before.result,
    gap.result,
    after.result,
  ]);
  assert.deepEqual(review.reusedVersions, []);
  assert.deepEqual(review.sourceOnlyChanges, [
    {
      file: "belts/delta.yaml",
      previousFile: "belts/delta.yaml",
      name: "delta",
      version: "1.0.0",
      previousSha256: entryByFile(before.result.list, "belts/delta.yaml")
        .sha256,
      nextSha256: entryByFile(after.result.list, "belts/delta.yaml").sha256,
      previousBuildIndex: 0,
      nextBuildIndex: 2,
    },
  ]);

  // Fresh rebuild in reverse write order matches byte-for-byte.
  const freshDir = path.join(root, "fresh");
  const freshPath = path.join(root, "fresh-index.json");
  await mkdir(freshDir);
  await writeBelts(freshDir, [
    ["delta.yaml", deltaFlow],
    ["bravo.yaml", bravo],
  ]);
  const fresh = await buildEdition(freshDir, freshPath);
  assert.equal(isListCurrent(after.text, fresh.text), true);
  assert.equal(isListCurrent(before.text, fresh.text), false);
  assert.deepEqual(parsePublicBeltList(fresh.text), afterRead.entries);
});
