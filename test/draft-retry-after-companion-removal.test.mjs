import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeSkillItem = (repo, path, name, foundOn) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  ...(foundOn === undefined ? {} : { found_on: [...foundOn] }),
});

const makeToolItem = (server, name, fillChar) => ({
  kind: "tool",
  server,
  tools: [{ name, fingerprint: `sha256:${fillChar.repeat(64)}` }],
});

const makeListing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const refKey = ({ kind, id }) => `${kind}\0${id}`;
const sortedRefs = (items) =>
  items
    .map(({ ref }) => ref)
    .sort((a, b) => refKey(a).localeCompare(refKey(b)));

function saveRefs(completion) {
  return buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check a website",
    takenNames: [],
  })
    .items.map(({ ref }) => ref)
    .sort((a, b) => refKey(a).localeCompare(refKey(b)));
}

async function setup() {
  const needs = [
    "check links",
    "audit accessibility",
    "check mobile layout",
    "check metadata",
  ];
  const startingBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [makeSkillItem("example/web", "skills/check-links", "check-links")],
  };
  const startingBeltSnapshot = structuredClone(startingBelt);

  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:web-check",
          kind: { value: "belt", basis: "manifest" },
          name: "web-check",
          description: "Synthetic website checks",
          useCases: { value: [needs[0]], basis: "manifest" },
          origin: {
            repo: "github.com/example/belts",
            path: "belts/web-check.yaml",
          },
          sources: [{ name: "local", url: "https://example.com/web-check" }],
        },
      },
    ],
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");

  const searchResults = combineSearchResults({
    found: [
      {
        source: "tools-a",
        results: [
          makeListing(
            "tools-a",
            "a11y-check",
            "github.com/example/shared-tools",
            "tools/a11y-check",
          ),
          makeListing(
            "tools-a",
            "mobile-check",
            "github.com/example/shared-tools",
            "tools/mobile-check",
          ),
        ],
        more: false,
      },
      {
        source: "tools-b",
        results: [
          makeListing(
            "tools-b",
            "a11y-check",
            "github.com/example/shared-tools",
            "tools/a11y-check",
          ),
        ],
        more: false,
      },
      {
        source: "skills.sh",
        results: [
          makeListing(
            "skills.sh",
            "meta-check",
            "github.com/example/meta-check",
            "skills/meta-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", startingBelt]]),
    searchResults,
  });

  const removedToolHit = searchResults.results.find(
    (result) => result.name === "a11y-check",
  );
  const siblingToolHit = searchResults.results.find(
    (result) => result.name === "mobile-check",
  );
  const pendingSkillHit = searchResults.results.find(
    (result) => result.name === "meta-check",
  );
  assert.ok(removedToolHit && siblingToolHit && pendingSkillHit);
  assert.deepEqual(removedToolHit.foundOn, ["tools-a", "tools-b"]);

  const removedTool = {
    ref: { kind: "tool", id: "shared-tools/a11y_check" },
    item: makeToolItem("shared-tools", "a11y_check", "1"),
    foundOn: "tools-a",
  };
  const siblingTool = {
    ref: { kind: "tool", id: "shared-tools/mobile_check" },
    item: makeToolItem("shared-tools", "mobile_check", "2"),
    foundOn: "tools-a",
  };
  const pendingSkill = {
    ref: { kind: "skill", id: pendingSkillHit.id },
    item: makeSkillItem(
      "example/meta-check",
      "skills/meta-check",
      "meta-check",
      pendingSkillHit.foundOn,
    ),
    foundOn: "skills.sh",
  };

  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: [needs[1], needs[2], needs[3]],
    text: "The web-check belt is missing: audit accessibility, check mobile layout, check metadata.",
  });

  return {
    needs,
    startingBelt,
    startingBeltSnapshot,
    completion,
    removedToolHit,
    siblingToolHit,
    pendingSkillHit,
    removedTool,
    siblingTool,
    pendingSkill,
  };
}

for (const outcome of ["waiting", "refused", "loaded"]) {
  test(`retry removed companion tool under a different source while pending item resolves as ${outcome}`, async () => {
    const {
      needs,
      startingBelt,
      startingBeltSnapshot,
      completion,
      removedToolHit,
      siblingToolHit,
      pendingSkillHit,
      removedTool,
      siblingTool,
      pendingSkill,
    } = await setup();

    const loadCalls = [];
    const loadWithGate = (label, gate) => () => {
      loadCalls.push(label);
      return gate.promise;
    };

    const removedToolGate = deferred();
    const removedToolAdd = completion.addSelected({
      need: needs[1],
      resultId: removedToolHit.id,
      draftItem: removedTool,
      load: loadWithGate("a11y:tools-a", removedToolGate),
    });
    removedToolGate.resolve({ status: "loaded" });
    assert.deepEqual(await removedToolAdd, { status: "added" });

    const siblingToolGate = deferred();
    const siblingToolAdd = completion.addSelected({
      need: needs[2],
      resultId: siblingToolHit.id,
      draftItem: siblingTool,
      load: loadWithGate("mobile:tools-a", siblingToolGate),
    });
    siblingToolGate.resolve({ status: "loaded" });
    assert.deepEqual(await siblingToolAdd, { status: "added" });

    assert.deepEqual(completion.missing(), [needs[3]]);
    assert.deepEqual(
      sortedRefs(completion.added()),
      [removedTool.ref, siblingTool.ref].sort((a, b) =>
        refKey(a).localeCompare(refKey(b)),
      ),
    );
    assert.deepEqual(
      saveRefs(completion),
      [removedTool.ref, siblingTool.ref].sort((a, b) =>
        refKey(a).localeCompare(refKey(b)),
      ),
    );

    // Start a pending single-item addition, then remove one tool on shared-tools.
    const pendingGate = deferred();
    const pendingAdd = completion.addSelected({
      need: needs[3],
      resultId: pendingSkillHit.id,
      draftItem: pendingSkill,
      load: loadWithGate("meta:skills.sh", pendingGate),
    });

    assert.equal(completion.remove(removedTool.ref), true);
    assert.equal(completion.remove(removedTool.ref), false);

    // Sibling tool on the same server stays present and covers its need.
    assert.deepEqual(completion.missing(), [needs[1], needs[3]]);
    assert.deepEqual(sortedRefs(completion.added()), [siblingTool.ref]);
    assert.deepEqual(saveRefs(completion), [siblingTool.ref]);

    if (outcome === "waiting") {
      pendingGate.resolve({ status: "waiting", message: "synthetic wait" });
      assert.deepEqual(await pendingAdd, {
        status: "waiting",
        message: "synthetic wait",
      });
    } else if (outcome === "refused") {
      pendingGate.resolve({ status: "refused", message: "synthetic refusal" });
      assert.deepEqual(await pendingAdd, {
        status: "refused",
        message: "synthetic refusal",
      });
    } else {
      pendingGate.resolve({ status: "loaded" });
      assert.deepEqual(await pendingAdd, { status: "added" });
    }

    const pendingAdded = outcome === "loaded";
    assert.deepEqual(
      completion.missing(),
      pendingAdded ? [needs[1]] : [needs[1], needs[3]],
    );
    const refsAfterPending = [
      siblingTool.ref,
      ...(pendingAdded ? [pendingSkill.ref] : []),
    ].sort((a, b) => refKey(a).localeCompare(refKey(b)));
    assert.deepEqual(sortedRefs(completion.added()), refsAfterPending);
    assert.deepEqual(saveRefs(completion), refsAfterPending);

    // Retry the removed tool under its alternate source choice.
    const alternateTool = {
      ...removedTool,
      foundOn: "tools-b",
    };
    const retryGate = deferred();
    const retryAdd = completion.addSelected({
      need: needs[1],
      resultId: removedToolHit.id,
      draftItem: alternateTool,
      load: loadWithGate("a11y:tools-b", retryGate),
    });
    retryGate.resolve({ status: "loaded" });
    assert.deepEqual(await retryAdd, { status: "added" });

    // Re-selecting the same tool under its original source counts once.
    const duplicateGate = deferred();
    const duplicateAdd = completion.addSelected({
      need: needs[1],
      resultId: removedToolHit.id,
      draftItem: removedTool,
      load: loadWithGate("a11y:tools-a-duplicate", duplicateGate),
    });
    duplicateGate.resolve({ status: "loaded" });
    assert.deepEqual(await duplicateAdd, { status: "already-there" });

    const finalRefs = [
      alternateTool.ref,
      siblingTool.ref,
      ...(pendingAdded ? [pendingSkill.ref] : []),
    ].sort((a, b) => refKey(a).localeCompare(refKey(b)));

    assert.deepEqual(completion.missing(), pendingAdded ? [] : [needs[3]]);
    assert.deepEqual(sortedRefs(completion.added()), finalRefs);
    assert.deepEqual(saveRefs(completion), finalRefs);
    assert.equal(
      completion
        .added()
        .filter(({ ref }) => refKey(ref) === refKey(removedTool.ref)).length,
      1,
    );
    assert.equal(
      completion
        .added()
        .filter(
          ({ item }) => item.kind === "tool" && item.server === "shared-tools",
        ).length,
      2,
    );
    assert.equal(
      completion
        .added()
        .some(
          ({ item }) => item.kind === "skill" && item.name === "check-links",
        ),
      false,
    );
    assert.deepEqual(startingBelt, startingBeltSnapshot);
    assert.deepEqual(loadCalls, [
      "a11y:tools-a",
      "mobile:tools-a",
      "meta:skills.sh",
      "a11y:tools-b",
    ]);
  });
}
