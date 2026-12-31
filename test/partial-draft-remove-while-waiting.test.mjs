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
  found_on: [...foundOn],
});

const makeToolItem = (name) => ({
  kind: "tool",
  server: "shared-tools",
  tools: [{ name, fingerprint: `sha256:${name.padEnd(64, "b")}` }],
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
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const startingBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [
      makeSkillItem("example/web", "skills/check-links", "check-links", []),
    ],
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
          description: "Synthetic web checks",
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
  const searchResults = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          makeListing(
            "skills.sh",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: false,
      },
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: false,
      },
      {
        source: "tools-a",
        results: [
          makeListing(
            "tools-a",
            "mobile-check-one",
            "github.com/example/tools",
            "tools/mobile-check-one",
          ),
        ],
        more: false,
      },
      {
        source: "tools-b",
        results: [
          makeListing(
            "tools-b",
            "mobile-check-two",
            "github.com/example/tools",
            "tools/mobile-check-two",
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
  const skillHit = searchResults.results.find(
    (result) => result.name === "a11y-audit",
  );
  const firstToolHit = searchResults.results.find(
    (result) => result.name === "mobile-check-one",
  );
  const secondToolHit = searchResults.results.find(
    (result) => result.name === "mobile-check-two",
  );
  assert.ok(skillHit && firstToolHit && secondToolHit);
  const removedSkill = {
    ref: { kind: "skill", id: skillHit.id },
    item: makeSkillItem(
      "example/a11y",
      "skills/a11y-audit",
      "a11y-audit",
      skillHit.foundOn,
    ),
    foundOn: "skills.sh",
  };
  const waitingTool = {
    ref: { kind: "tool", id: "shared-tools/mobile-check-one" },
    item: makeToolItem("mobile_check_one"),
    foundOn: "tools-a",
  };
  const keptTool = {
    ref: { kind: "tool", id: "shared-tools/mobile-check-two" },
    item: makeToolItem("mobile_check_two"),
    foundOn: "tools-b",
  };
  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: [needs[1], needs[2]],
    text: "The web-check belt is missing: audit accessibility, check mobile layout.",
  });
  return {
    needs,
    startingBelt,
    startingBeltSnapshot,
    completion,
    skillHit,
    firstToolHit,
    secondToolHit,
    removedSkill,
    waitingTool,
    keptTool,
  };
}

async function loadedAddition(completion, hit, draftItem, need) {
  const gate = deferred();
  const pending = completion.addSelected({
    need,
    resultId: hit.id,
    draftItem,
    load: () => gate.promise,
  });
  gate.resolve({ status: "loaded" });
  assert.deepEqual(await pending, { status: "added" });
}

for (const outcome of ["success", "refusal", "retry"]) {
  test(`removing an added reference while another load is pending: ${outcome}`, async () => {
    const scenario = await setup();
    const {
      completion,
      needs,
      startingBelt,
      startingBeltSnapshot,
      skillHit,
      firstToolHit,
      secondToolHit,
      removedSkill,
      waitingTool,
      keptTool,
    } = scenario;
    assert.deepEqual(completion.missing(), [needs[1], needs[2]]);
    assert.deepEqual(saveRefs(completion), []);

    await loadedAddition(completion, skillHit, removedSkill, needs[1]);
    assert.deepEqual(completion.missing(), [needs[2]]);
    assert.deepEqual(saveRefs(completion), [removedSkill.ref]);

    const pendingGate = deferred();
    const pendingAdd = completion.addSelected({
      need: needs[2],
      resultId: firstToolHit.id,
      draftItem: waitingTool,
      load: () => pendingGate.promise,
    });
    assert.deepEqual(completion.missing(), [needs[2]]);
    assert.deepEqual(saveRefs(completion), [removedSkill.ref]);
    assert.equal(completion.remove(removedSkill.ref), true);
    assert.deepEqual(completion.missing(), [needs[1], needs[2]]);
    assert.deepEqual(
      completion.offer.text,
      "The web-check belt is missing: audit accessibility, check mobile layout.",
    );
    assert.deepEqual(saveRefs(completion), []);
    assert.equal(completion.remove(removedSkill.ref), false);

    // A second tool on the same server can load while the first tool remains pending.
    await loadedAddition(completion, secondToolHit, keptTool, needs[2]);
    assert.deepEqual(completion.missing(), [needs[1]]);
    assert.deepEqual(saveRefs(completion), [keptTool.ref]);

    if (outcome === "success") {
      pendingGate.resolve({ status: "loaded" });
      assert.deepEqual(await pendingAdd, { status: "added" });
    } else {
      pendingGate.resolve({ status: "refused", message: "synthetic refusal" });
      assert.deepEqual(await pendingAdd, {
        status: "refused",
        message: "synthetic refusal",
      });
      assert.deepEqual(completion.missing(), [needs[1]]);
      assert.deepEqual(saveRefs(completion), [keptTool.ref]);
      if (outcome === "retry") {
        await loadedAddition(completion, firstToolHit, waitingTool, needs[2]);
      }
    }

    const shouldHaveFirstTool = outcome !== "refusal";
    assert.deepEqual(completion.missing(), [needs[1]]);
    assert.deepEqual(
      saveRefs(completion),
      shouldHaveFirstTool ? [waitingTool.ref, keptTool.ref] : [keptTool.ref],
    );

    // Select the removed skill again using its other merged listing/source.
    const alternateSkill = {
      ...removedSkill,
      item: makeSkillItem(
        "example/a11y",
        "skills/a11y-audit",
        "a11y-audit",
        skillHit.foundOn,
      ),
      foundOn: "skillsmp",
    };
    await loadedAddition(completion, skillHit, alternateSkill, needs[1]);
    assert.deepEqual(completion.missing(), []);
    const expectedRefs = [
      alternateSkill.ref,
      keptTool.ref,
      ...(shouldHaveFirstTool ? [waitingTool.ref] : []),
    ];
    assert.deepEqual(
      saveRefs(completion),
      expectedRefs.sort((a, b) => refKey(a).localeCompare(refKey(b))),
    );
    assert.deepEqual(
      sortedRefs(completion.added()),
      expectedRefs.sort((a, b) => refKey(a).localeCompare(refKey(b))),
    );
    assert.deepEqual(startingBelt, startingBeltSnapshot);
    assert.equal(
      completion
        .added()
        .some(
          ({ item }) => item.kind === "skill" && item.name === "check-links",
        ),
      false,
    );
    assert.equal(
      completion
        .added()
        .filter(
          ({ item }) => item.kind === "tool" && item.server === "shared-tools",
        ).length,
      shouldHaveFirstTool ? 2 : 1,
    );
  });
}
