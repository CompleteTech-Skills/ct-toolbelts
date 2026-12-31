import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { SAVED_BELTS_SCOPE } from "../packages/core/src/library-belt-refresh.ts";
import {
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

const SEARCH_SCOPE = "search:public";
const PUBLIC_DISCOVERY_SCOPE = "public-discovery";
const LOCAL_SERVER = "local-tools";
const LOCAL_TOOLS_SCOPE = toolIndexScope(LOCAL_SERVER);

const marked = (value) => ({ value, origin: "stated" });

function makeEntry({
  id,
  name = id,
  kind = "skill",
  sources = ["synthetic"],
  version,
  description,
  isPrivate = false,
  mayBeSaved = true,
}) {
  return {
    id,
    name,
    kind: marked(kind),
    sources: marked(sources),
    private: isPrivate,
    mayBeSaved,
    ...(version === undefined ? {} : { version }),
    ...(description === undefined ? {} : { description }),
  };
}

async function withTempDir(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "index-rebuild-intermediate-visibility-"),
  );
  const directory = await realpath(raw);
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function buildCleanIndex(directory, name, steps) {
  const filename = path.join(directory, `${name}.json`);
  const file = nodeIndexFile(filename);
  const index = await openLocalIndex(file);
  for (const step of steps) {
    if (step.op === "add") {
      await index.add(step.scope, step.entries);
    } else if (step.op === "replaceScope") {
      await index.replaceScope(step.scope, step.entries);
    } else if (step.op === "replaceScopes") {
      await index.replaceScopes(step.replacements);
    } else {
      throw new Error(`Unsupported step op: ${step.op}`);
    }
  }
  return openLocalIndex(file);
}

function assertIndexesMatch(actual, expected, ids, scopes) {
  assert.deepEqual(actual.all(), expected.all());
  assert.deepEqual(actual.shareable(), expected.shareable());
  for (const id of ids) {
    assert.deepEqual(actual.get(id), expected.get(id), `get(${id})`);
    for (const scope of scopes) {
      assert.deepEqual(
        actual.getOutsideScope(scope, id),
        expected.getOutsideScope(scope, id),
        `getOutsideScope(${scope}, ${id})`,
      );
    }
  }
}

function syntheticFixtures() {
  const beltSharedId = "belt:saved:release-helper";
  const beltRetiredId = "belt:saved:legacy-notes";
  const toolSharedId = toolEntryId(LOCAL_SERVER, "format-check");
  const toolLocalOnlyId = toolEntryId(LOCAL_SERVER, "local-audit");
  const unrelatedSearchId = "skill:synthetic:unrelated-search";
  const publicOnlyId = "skill:synthetic:public-only";
  const privateMemoryOnlyId = "skill:synthetic:private-memory-only";

  const unrelatedSearch = makeEntry({
    id: unrelatedSearchId,
    name: "Unrelated Search Result",
    sources: ["search-catalog"],
    version: "1.0.0",
    description: "Unrelated public search result that must survive",
    isPrivate: false,
    mayBeSaved: true,
  });

  const savedBeltV1 = makeEntry({
    id: beltSharedId,
    name: "Release Helper",
    kind: "belt",
    sources: ["saved"],
    version: "1.0.0",
    description: "Private saved belt v1",
    isPrivate: true,
    mayBeSaved: true,
  });

  const savedBeltRetired = makeEntry({
    id: beltRetiredId,
    name: "Legacy Notes",
    kind: "belt",
    sources: ["saved"],
    version: "0.9.0",
    description: "Retired private belt",
    isPrivate: true,
    mayBeSaved: true,
  });

  const savedBeltV2 = makeEntry({
    id: beltSharedId,
    name: "Release Helper",
    kind: "belt",
    sources: ["saved"],
    version: "2.0.0",
    description: "Private saved belt v2",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolV1 = makeEntry({
    id: toolSharedId,
    name: "format-check",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "1.0.0",
    description: "Local tool v1",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolOnly = makeEntry({
    id: toolLocalOnlyId,
    name: "local-audit",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "1.0.0",
    description: "Local-only private tool",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolV2 = makeEntry({
    id: toolSharedId,
    name: "format-check",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "2.0.0",
    description: "Local tool v2",
    isPrivate: true,
    mayBeSaved: true,
  });

  const publicOverlappingBeltV1 = makeEntry({
    id: beltSharedId,
    name: "Release Helper",
    kind: "belt",
    sources: ["public-discovery"],
    version: "1.0.0",
    description: "Public discovery belt v1",
    isPrivate: false,
    mayBeSaved: true,
  });

  const publicOverlappingToolV2 = makeEntry({
    id: toolSharedId,
    name: "format-check",
    kind: "tool",
    sources: ["public-discovery"],
    version: "2.0.0",
    description: "Public discovery tool v2",
    isPrivate: false,
    mayBeSaved: true,
  });

  const publicOnly = makeEntry({
    id: publicOnlyId,
    name: "Public Only Skill",
    sources: ["public-discovery"],
    version: "1.0.0",
    description: "Publicly shareable discovered skill",
    isPrivate: false,
    mayBeSaved: true,
  });

  const privateMemoryOnly = makeEntry({
    id: privateMemoryOnlyId,
    name: "Private Memory Only",
    sources: ["personal-memory"],
    version: "1.0.0",
    description: "Must never be written to disk",
    isPrivate: true,
    mayBeSaved: false,
  });

  const allIds = [
    beltSharedId,
    beltRetiredId,
    toolSharedId,
    toolLocalOnlyId,
    unrelatedSearchId,
    publicOnlyId,
    privateMemoryOnlyId,
  ];
  const allScopes = [
    SEARCH_SCOPE,
    SAVED_BELTS_SCOPE,
    LOCAL_TOOLS_SCOPE,
    PUBLIC_DISCOVERY_SCOPE,
  ];

  return {
    beltSharedId,
    beltRetiredId,
    toolSharedId,
    toolLocalOnlyId,
    unrelatedSearchId,
    publicOnlyId,
    privateMemoryOnlyId,
    unrelatedSearch,
    savedBeltV1,
    savedBeltRetired,
    savedBeltV2,
    localToolV1,
    localToolOnly,
    localToolV2,
    publicOverlappingBeltV1,
    publicOverlappingToolV2,
    publicOnly,
    privateMemoryOnly,
    allIds,
    allScopes,
  };
}

test("discovery batch arriving between personal scope replacements matches clean reconstruction after each reopen", async () => {
  await withTempDir(async (directory) => {
    const f = syntheticFixtures();
    const indexPath = path.join(directory, "index.json");
    const file = nodeIndexFile(indexPath);

    // Step 1: seed unrelated search results, saved belt, and local tools.
    const rebuildHandle = await openLocalIndex(file);
    await rebuildHandle.add(SEARCH_SCOPE, [f.unrelatedSearch]);
    await rebuildHandle.replaceScope(SAVED_BELTS_SCOPE, [
      f.savedBeltV1,
      f.savedBeltRetired,
    ]);
    await rebuildHandle.replaceScope(LOCAL_TOOLS_SCOPE, [
      f.localToolV1,
      f.localToolOnly,
    ]);

    const step1Steps = [
      { op: "add", scope: SEARCH_SCOPE, entries: [f.unrelatedSearch] },
      {
        op: "replaceScope",
        scope: SAVED_BELTS_SCOPE,
        entries: [f.savedBeltV1, f.savedBeltRetired],
      },
      {
        op: "replaceScope",
        scope: LOCAL_TOOLS_SCOPE,
        entries: [f.localToolV1, f.localToolOnly],
      },
    ];
    let reopened = await openLocalIndex(file);
    let clean = await buildCleanIndex(directory, "clean-step1", step1Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [f.unrelatedSearchId],
    );

    // Step 2: add overlapping public results through a second handle.
    const publicHandle = await openLocalIndex(nodeIndexFile(indexPath));
    await publicHandle.add(PUBLIC_DISCOVERY_SCOPE, [
      f.publicOverlappingBeltV1,
      f.publicOverlappingToolV2,
      f.publicOnly,
    ]);

    const step2Steps = [
      ...step1Steps,
      {
        op: "add",
        scope: PUBLIC_DISCOVERY_SCOPE,
        entries: [
          f.publicOverlappingBeltV1,
          f.publicOverlappingToolV2,
          f.publicOnly,
        ],
      },
    ];
    reopened = await openLocalIndex(file);
    clean = await buildCleanIndex(directory, "clean-step2", step2Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);

    // Belt v1 merged with public discovery keeps private: true.
    assert.equal(reopened.get(f.beltSharedId)?.version, "1.0.0");
    assert.equal(reopened.get(f.beltSharedId)?.private, true);
    assert.deepEqual(reopened.get(f.beltSharedId)?.sources.value, [
      "saved",
      "public-discovery",
    ]);
    // Tool v2 replaced stale v1 while keeping private: true.
    assert.equal(reopened.get(f.toolSharedId)?.version, "2.0.0");
    assert.equal(reopened.get(f.toolSharedId)?.private, true);
    assert.equal(
      reopened.getOutsideScope(PUBLIC_DISCOVERY_SCOPE, f.toolSharedId),
      undefined,
    );
    // Only unrelated search and public-only entries are shareable.
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [f.publicOnlyId, f.unrelatedSearchId],
    );

    // Step 3: finish rebuild with replaceScopes on the first handle.
    await rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    const step3Steps = [
      ...step2Steps,
      {
        op: "replaceScopes",
        replacements: [
          { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
          { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
        ],
      },
    ];
    reopened = await openLocalIndex(file);
    clean = await buildCleanIndex(directory, "clean-step3", step3Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);

    // Stale belt v1, retired belt, and removed local-only tool disappear.
    assert.equal(reopened.get(f.beltSharedId)?.version, "2.0.0");
    assert.equal(reopened.get(f.beltSharedId)?.private, true);
    assert.equal(
      reopened.getOutsideScope(SAVED_BELTS_SCOPE, f.beltSharedId),
      undefined,
    );
    assert.equal(reopened.get(f.beltRetiredId), undefined);
    assert.equal(reopened.get(f.toolLocalOnlyId), undefined);
    // Tool v2 matches public discovery v2, so both scopes coexist with private: true.
    assert.equal(reopened.get(f.toolSharedId)?.version, "2.0.0");
    assert.equal(reopened.get(f.toolSharedId)?.private, true);
    assert.equal(
      reopened.getOutsideScope(LOCAL_TOOLS_SCOPE, f.toolSharedId)?.version,
      "2.0.0",
    );
    // Unrelated search survives and private items stay out of shareable().
    assert.deepEqual(reopened.get(f.unrelatedSearchId), f.unrelatedSearch);
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [f.publicOnlyId, f.unrelatedSearchId],
    );
  });
});

test("public discovery batch arriving after replaceScopes matches clean reconstruction after each reopen", async () => {
  await withTempDir(async (directory) => {
    const f = syntheticFixtures();
    const indexPath = path.join(directory, "index.json");
    const file = nodeIndexFile(indexPath);

    const rebuildHandle = await openLocalIndex(file);
    await rebuildHandle.add(SEARCH_SCOPE, [f.unrelatedSearch]);
    await rebuildHandle.replaceScope(SAVED_BELTS_SCOPE, [
      f.savedBeltV1,
      f.savedBeltRetired,
    ]);
    await rebuildHandle.replaceScope(LOCAL_TOOLS_SCOPE, [
      f.localToolV1,
      f.localToolOnly,
    ]);

    const step1Steps = [
      { op: "add", scope: SEARCH_SCOPE, entries: [f.unrelatedSearch] },
      {
        op: "replaceScope",
        scope: SAVED_BELTS_SCOPE,
        entries: [f.savedBeltV1, f.savedBeltRetired],
      },
      {
        op: "replaceScope",
        scope: LOCAL_TOOLS_SCOPE,
        entries: [f.localToolV1, f.localToolOnly],
      },
    ];
    let reopened = await openLocalIndex(file);
    let clean = await buildCleanIndex(directory, "last-step1", step1Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);

    // Finish replaceScopes before the public discovery batch arrives.
    await rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    const step2Steps = [
      ...step1Steps,
      {
        op: "replaceScopes",
        replacements: [
          { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
          { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
        ],
      },
    ];
    reopened = await openLocalIndex(file);
    clean = await buildCleanIndex(directory, "last-step2", step2Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);

    // Now the public discovery batch arrives last through another handle.
    const publicHandle = await openLocalIndex(nodeIndexFile(indexPath));
    await publicHandle.add(PUBLIC_DISCOVERY_SCOPE, [
      f.publicOverlappingBeltV1,
      f.publicOverlappingToolV2,
      f.publicOnly,
    ]);

    const step3Steps = [
      ...step2Steps,
      {
        op: "add",
        scope: PUBLIC_DISCOVERY_SCOPE,
        entries: [
          f.publicOverlappingBeltV1,
          f.publicOverlappingToolV2,
          f.publicOnly,
        ],
      },
    ];
    reopened = await openLocalIndex(file);
    clean = await buildCleanIndex(directory, "last-step3", step3Steps);
    assertIndexesMatch(reopened, clean, f.allIds, f.allScopes);

    // Following update precedence, the later public belt v1 supersedes saved belt v2
    // while inheriting private: true from the replaced copy.
    assert.equal(reopened.get(f.beltSharedId)?.version, "1.0.0");
    assert.equal(reopened.get(f.beltSharedId)?.private, true);
    assert.equal(
      reopened.getOutsideScope(PUBLIC_DISCOVERY_SCOPE, f.beltSharedId),
      undefined,
    );
    assert.equal(reopened.get(f.beltRetiredId), undefined);
    assert.equal(reopened.get(f.toolLocalOnlyId), undefined);
    assert.deepEqual(reopened.get(f.unrelatedSearchId), f.unrelatedSearch);
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [f.publicOnlyId, f.unrelatedSearchId],
    );
  });
});

test("failed replaceScopes leaves disk and memory unchanged and retry completes cleanly", async () => {
  await withTempDir(async (directory) => {
    const f = syntheticFixtures();
    const indexPath = path.join(directory, "index.json");
    const file = nodeIndexFile(indexPath);

    const seed = await openLocalIndex(file);
    await seed.add(SEARCH_SCOPE, [f.unrelatedSearch]);
    await seed.replaceScope(SAVED_BELTS_SCOPE, [
      f.savedBeltV1,
      f.savedBeltRetired,
    ]);
    await seed.replaceScope(LOCAL_TOOLS_SCOPE, [
      f.localToolV1,
      f.localToolOnly,
    ]);

    const publicHandle = await openLocalIndex(nodeIndexFile(indexPath));
    await publicHandle.add(PUBLIC_DISCOVERY_SCOPE, [
      f.publicOverlappingBeltV1,
      f.publicOverlappingToolV2,
      f.publicOnly,
    ]);

    const preFailureSteps = [
      { op: "add", scope: SEARCH_SCOPE, entries: [f.unrelatedSearch] },
      {
        op: "replaceScope",
        scope: SAVED_BELTS_SCOPE,
        entries: [f.savedBeltV1, f.savedBeltRetired],
      },
      {
        op: "replaceScope",
        scope: LOCAL_TOOLS_SCOPE,
        entries: [f.localToolV1, f.localToolOnly],
      },
      {
        op: "add",
        scope: PUBLIC_DISCOVERY_SCOPE,
        entries: [
          f.publicOverlappingBeltV1,
          f.publicOverlappingToolV2,
          f.publicOnly,
        ],
      },
    ];
    const cleanBefore = await buildCleanIndex(
      directory,
      "retry-before",
      preFailureSteps,
    );
    const rawBefore = await readFile(indexPath, "utf8");

    // Wrap nodeIndexFile so the first replaceScopes attempt fails during write.
    let shouldFail = true;
    const failingFile = {
      ...file,
      async replace(text) {
        if (shouldFail) {
          throw new Error("simulated write failure");
        }
        await file.replace(text);
      },
    };
    const failingHandle = await openLocalIndex(failingFile);

    await assert.rejects(
      () =>
        failingHandle.replaceScopes([
          { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
          { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
        ]),
      /simulated write failure/,
    );

    // Neither disk nor in-memory state changed after the failed replacement.
    assert.equal(await readFile(indexPath, "utf8"), rawBefore);
    assertIndexesMatch(failingHandle, cleanBefore, f.allIds, f.allScopes);
    const reopenedAfterFailure = await openLocalIndex(file);
    assertIndexesMatch(
      reopenedAfterFailure,
      cleanBefore,
      f.allIds,
      f.allScopes,
    );

    // Retry succeeds and matches a clean reconstruction.
    shouldFail = false;
    await failingHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    const finalSteps = [
      ...preFailureSteps,
      {
        op: "replaceScopes",
        replacements: [
          { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
          { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
        ],
      },
    ];
    const reopenedAfterRetry = await openLocalIndex(file);
    const cleanAfter = await buildCleanIndex(
      directory,
      "retry-after",
      finalSteps,
    );
    assertIndexesMatch(reopenedAfterRetry, cleanAfter, f.allIds, f.allScopes);
    assert.equal(reopenedAfterRetry.get(f.beltSharedId)?.version, "2.0.0");
    assert.equal(reopenedAfterRetry.get(f.beltRetiredId), undefined);
    assert.equal(reopenedAfterRetry.get(f.toolLocalOnlyId), undefined);
    assert.deepEqual(
      reopenedAfterRetry.shareable().map((entry) => entry.id),
      [f.publicOnlyId, f.unrelatedSearchId],
    );
  });
});

test("memory-only private contribution stays local and never persists to disk", async () => {
  await withTempDir(async (directory) => {
    const f = syntheticFixtures();
    const indexPath = path.join(directory, "index.json");
    const file = nodeIndexFile(indexPath);

    const handle = await openLocalIndex(file);
    await handle.add(SEARCH_SCOPE, [f.unrelatedSearch]);
    await handle.replaceScope(SAVED_BELTS_SCOPE, [f.privateMemoryOnly]);

    // Visible only in memory on the owning handle and excluded from shareable().
    assert.equal(
      handle.get(f.privateMemoryOnlyId)?.description,
      "Must never be written to disk",
    );
    assert.equal(handle.get(f.privateMemoryOnlyId)?.private, true);
    assert.equal(
      handle.getOutsideScope(SEARCH_SCOPE, f.privateMemoryOnlyId),
      undefined,
    );
    assert.deepEqual(
      handle.shareable().map((entry) => entry.id),
      [f.unrelatedSearchId],
    );

    const disk = await readFile(indexPath, "utf8");
    assert.equal(disk.includes(f.privateMemoryOnlyId), false);
    assert.equal(disk.includes("Must never be written to disk"), false);

    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(f.privateMemoryOnlyId), undefined);
    assert.deepEqual(reopened.get(f.unrelatedSearchId), f.unrelatedSearch);
  });
});
