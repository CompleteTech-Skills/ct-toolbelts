import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const NOW = new Date("2026-12-30T12:00:00.000Z");
const NEED_LINKS = "check website links";
const NEED_ACCESS = "audit accessibility";
const BASE_NEEDS = [NEED_LINKS, NEED_ACCESS];

const BELTS = {
  savedFull: {
    name: "release-full-kit",
    description: "Check website links and audit accessibility before release.",
    tasks: [NEED_LINKS, NEED_ACCESS],
    skillName: "release-full-skill",
    commit: "111111111111111111111111111111111111111a",
    serverName: "release-full-tools",
    toolName: "run_full_check",
    fingerprint: `sha256:${"1".repeat(64)}`,
  },
  savedLinks: {
    name: "release-links-kit",
    description: "Check website links before release.",
    tasks: [NEED_LINKS],
    skillName: "release-links-skill",
    commit: "222222222222222222222222222222222222222b",
    serverName: "release-links-tools",
    toolName: "run_link_check",
    fingerprint: `sha256:${"2".repeat(64)}`,
  },
  savedAccess: {
    name: "release-access-kit",
    description: "Audit accessibility before release.",
    tasks: [NEED_ACCESS],
    skillName: "release-access-skill",
    commit: "333333333333333333333333333333333333333c",
    serverName: "release-access-tools",
    toolName: "run_access_audit",
    fingerprint: `sha256:${"3".repeat(64)}`,
  },
  importedFull: {
    name: "imported-release-kit",
    description: "Imported kit to check website links and audit accessibility.",
    tasks: [NEED_LINKS, NEED_ACCESS],
    skillName: "imported-release-skill",
    commit: "444444444444444444444444444444444444444d",
    serverName: "imported-release-tools",
    toolName: "run_imported_check",
    fingerprint: `sha256:${"4".repeat(64)}`,
  },
  publicFull: {
    name: "public-release-kit",
    description: "Public kit to check website links and audit accessibility.",
    tasks: [NEED_LINKS, NEED_ACCESS],
    skillName: "public-release-skill",
    commit: "555555555555555555555555555555555555555e",
    serverName: "public-release-tools",
    toolName: "run_public_check",
    fingerprint: `sha256:${"5".repeat(64)}`,
  },
};

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function beltYaml(spec) {
  return [
    "format_version: 1",
    `name: ${spec.name}`,
    "version: 1.0.0",
    `description: ${spec.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...spec.tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${spec.skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${spec.skillName}`,
    `    commit: ${spec.commit}`,
    "  - kind: tool",
    `    server: ${spec.serverName}`,
    `    package: npm:@example-org/${spec.serverName}@1.2.3`,
    "    tools:",
    `      - name: ${spec.toolName}`,
    `        fingerprint: ${spec.fingerprint}`,
    "",
  ].join("\n");
}

function expectedItems(spec) {
  return [
    {
      kind: "skill",
      name: spec.skillName,
      repo: "github.com/example-org/sample-skills",
      path: `skills/${spec.skillName}`,
      commit: spec.commit,
    },
    {
      kind: "tool",
      server: spec.serverName,
      package: `npm:@example-org/${spec.serverName}@1.2.3`,
      tools: [
        {
          name: spec.toolName,
          fingerprint: spec.fingerprint,
        },
      ],
    },
  ];
}

function createLibrary(root) {
  return openBeltLibrary({
    root,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
}

function makeOfflinePublicIndex(listText) {
  const entries = parsePublicBeltList(listText);
  let snapshot = JSON.stringify({
    format: 2,
    url: INDEX_URL,
    fetchedAt: NOW.toISOString(),
    text: JSON.stringify(entries),
    leftOut: 0,
    skipped: 0,
  });
  let fetchCalls = 0;

  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: {
      async read() {
        return snapshot;
      },
      async replace(next) {
        snapshot = next;
      },
    },
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("network access is forbidden in offline discovery test");
    },
  });

  return {
    publicIndex,
    getFetchCalls: () => fetchCalls,
    getSnapshot: () => snapshot,
  };
}

function assertDataOnlyResolution(result) {
  for (const forbidden of [
    "trust",
    "trusted",
    "approved",
    "rank",
    "score",
    "loaded",
    "starter",
  ]) {
    assert.equal(Object.hasOwn(result, forbidden), false);
  }
}

function coverageRows(matches) {
  return matches.map((match) => ({
    source: match.candidate.source,
    name: match.candidate.entry.name,
    covers: match.covers,
    matched: match.matched,
    missing: match.missing,
  }));
}

async function runSplitScenario(t, { reversed }) {
  const rawTemp = await mkdtemp(path.join(tmpdir(), "ct-belt-split-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const library = createLibrary(tempRoot);
  const needs = reversed ? [...BASE_NEEDS].reverse() : [...BASE_NEEDS];

  const builtPublic = buildBeltList([
    {
      name: `${BELTS.publicFull.name}.yaml`,
      text: beltYaml(BELTS.publicFull),
    },
  ]);
  assert.equal(builtPublic.ok, true);
  const initialPublicText = builtPublic.text;
  const publicEntryDigest = JSON.parse(initialPublicText).belts[0].sha256;

  const offlinePublic = makeOfflinePublicIndex(initialPublicText);
  const initialSnapshot = offlinePublic.getSnapshot();

  const initialPuts = [
    { origin: "saved", spec: BELTS.savedFull },
    { origin: "imported", spec: BELTS.importedFull },
  ];
  if (reversed) initialPuts.reverse();

  for (const item of initialPuts) {
    const stored = await library.put(beltYaml(item.spec), item.origin);
    assert.equal(stored.status, "stored");
  }

  // Stage 1: saved full belt covers both needs and outranks imported and public.
  const beforeSplit = await discoverBelts({
    needs,
    library,
    publicIndex: offlinePublic.publicIndex,
  });
  assert.equal(beforeSplit.next, "offer-belt");
  assert.equal(beforeSplit.publicUnavailable, false);
  assert.equal(beforeSplit.publicData.status, "saved");
  assert.deepEqual(beforeSplit.unreadable, []);
  assert.deepEqual(coverageRows(beforeSplit.matches), [
    {
      source: "saved",
      name: BELTS.savedFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
    {
      source: "imported",
      name: BELTS.importedFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
    {
      source: "public",
      name: BELTS.publicFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
  ]);

  const savedFullMatch = beforeSplit.matches[0];
  const beforeListing = await library.list();
  const savedResolved = resolveBeltMatch({
    match: savedFullMatch,
    libraryEntries: beforeListing.entries,
    publicList: initialPublicText,
  });
  assert.equal(savedResolved.status, "resolved");
  assert.equal(savedResolved.source, "saved");
  assert.equal(savedResolved.name, BELTS.savedFull.name);
  assert.equal(savedResolved.refreshRequired, false);
  assertDataOnlyResolution(savedResolved);
  assert.deepEqual(savedResolved.belt.items, expectedItems(BELTS.savedFull));

  // Stage 2: split the saved full belt into two narrower saved belts.
  await rm(
    path.join(tempRoot, `${localId("saved", BELTS.savedFull.name)}.json`),
    {
      force: true,
    },
  );
  const splitPuts = [BELTS.savedLinks, BELTS.savedAccess];
  if (reversed) splitPuts.reverse();
  for (const spec of splitPuts) {
    const stored = await library.put(beltYaml(spec), "saved");
    assert.equal(stored.status, "stored");
  }

  const afterSplit = await discoverBelts({
    needs,
    library,
    publicIndex: offlinePublic.publicIndex,
  });
  assert.equal(afterSplit.next, "offer-belt");
  assert.equal(afterSplit.publicUnavailable, false);
  assert.equal(afterSplit.publicData.status, "saved");
  assert.deepEqual(afterSplit.unreadable, []);
  assert.deepEqual(coverageRows(afterSplit.matches), [
    {
      source: "imported",
      name: BELTS.importedFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
    {
      source: "public",
      name: BELTS.publicFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
    {
      source: "saved",
      name: BELTS.savedAccess.name,
      covers: false,
      matched: [NEED_ACCESS],
      missing: [NEED_LINKS],
    },
    {
      source: "saved",
      name: BELTS.savedLinks.name,
      covers: false,
      matched: [NEED_LINKS],
      missing: [NEED_ACCESS],
    },
  ]);

  const afterSplitListing = await library.list();
  const importedMatch = afterSplit.matches[0];
  const importedResolved = resolveBeltMatch({
    match: importedMatch,
    libraryEntries: afterSplitListing.entries,
    publicList: initialPublicText,
  });
  assert.equal(importedResolved.status, "resolved");
  assert.equal(importedResolved.source, "imported");
  assert.equal(importedResolved.name, BELTS.importedFull.name);
  assert.equal(importedResolved.refreshRequired, false);
  assertDataOnlyResolution(importedResolved);
  assert.deepEqual(
    importedResolved.belt.items,
    expectedItems(BELTS.importedFull),
  );

  // Former full saved match no longer resolves after removal/split.
  const staleSaved = resolveBeltMatch({
    match: savedFullMatch,
    libraryEntries: afterSplitListing.entries,
    publicList: initialPublicText,
  });
  assert.equal(staleSaved.status, "refresh-required");
  assert.equal(staleSaved.reason, "missing");
  assert.equal(staleSaved.refreshRequired, true);

  // Stage 3: remove the imported candidate and confirm public fallback.
  await rm(
    path.join(tempRoot, `${localId("imported", BELTS.importedFull.name)}.json`),
    { force: true },
  );

  const afterImportedRemoved = await discoverBelts({
    needs,
    library,
    publicIndex: offlinePublic.publicIndex,
  });
  assert.equal(afterImportedRemoved.next, "offer-belt");
  assert.equal(afterImportedRemoved.publicUnavailable, false);
  assert.equal(afterImportedRemoved.publicData.status, "saved");
  assert.deepEqual(afterImportedRemoved.unreadable, []);
  assert.deepEqual(coverageRows(afterImportedRemoved.matches), [
    {
      source: "public",
      name: BELTS.publicFull.name,
      covers: true,
      matched: needs,
      missing: [],
    },
    {
      source: "saved",
      name: BELTS.savedAccess.name,
      covers: false,
      matched: [NEED_ACCESS],
      missing: [NEED_LINKS],
    },
    {
      source: "saved",
      name: BELTS.savedLinks.name,
      covers: false,
      matched: [NEED_LINKS],
      missing: [NEED_ACCESS],
    },
  ]);

  const afterRemovalListing = await library.list();
  const publicResolved = resolveBeltMatch({
    match: afterImportedRemoved.matches[0],
    libraryEntries: afterRemovalListing.entries,
    publicList: initialPublicText,
  });
  assert.equal(publicResolved.status, "resolved");
  assert.equal(publicResolved.source, "public");
  assert.equal(publicResolved.name, BELTS.publicFull.name);
  assert.equal(publicResolved.file, `belts/${BELTS.publicFull.name}.yaml`);
  assert.equal(publicResolved.sha256, publicEntryDigest);
  assert.equal(publicResolved.refreshRequired, false);
  assertDataOnlyResolution(publicResolved);
  assert.deepEqual(publicResolved.belt.items, expectedItems(BELTS.publicFull));

  // Former imported match no longer resolves after removal.
  const staleImported = resolveBeltMatch({
    match: importedMatch,
    libraryEntries: afterRemovalListing.entries,
    publicList: initialPublicText,
  });
  assert.equal(staleImported.status, "refresh-required");
  assert.equal(staleImported.reason, "missing");
  assert.equal(staleImported.refreshRequired, true);

  assert.equal(offlinePublic.getFetchCalls(), 0);
  assert.equal(offlinePublic.getSnapshot(), initialSnapshot);
}

test("task split keeps coverage per candidate with imported then public fallback", async (t) => {
  await runSplitScenario(t, { reversed: false });
});

test("task split keeps coverage per candidate with reversed input order", async (t) => {
  await runSplitScenario(t, { reversed: true });
});
