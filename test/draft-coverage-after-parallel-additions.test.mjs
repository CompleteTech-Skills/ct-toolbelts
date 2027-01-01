import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";

const contrast = "check contrast";
const links = "check links";
const labels = "check labels";

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/site-checks",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  };
}

async function setup(gaps = [contrast, links]) {
  const belt = {
    format_version: 1,
    name: "site-review",
    version: "1.0.0",
    items: [skill("spelling")],
  };
  const original = structuredClone(belt);
  const id = "saved:site-review";
  const needs = ["check spelling", ...gaps];
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id,
          name: belt.name,
          kind: { value: "belt", origin: "stated" },
          useCases: { value: ["check spelling"], origin: "stated" },
          sources: { value: ["local"], origin: "stated" },
          private: true,
          mayBeSaved: true,
        },
      },
    ],
    publicBelts: async () => [],
  });

  const source = "skills.sh";
  const searchResults = combineSearchResults({
    found: [
      {
        source,
        more: false,
        results: [skill("accessibility"), skill("link-checker")].map(
          ({ name, repo, path }) => ({
            source,
            name,
            listingUrl: `https://example.com/${name}`,
            repo,
            path,
            scores: [],
          }),
        ),
      },
    ],
    skipped: [],
  });
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([[id, belt]]),
    searchResults,
  });
  assert.equal(completion.startBeltId, id);
  assert.equal(completion.offer.id, id);
  assert.equal(completion.offer.name, belt.name);

  function selection(need, name, refId = name) {
    const hit = searchResults.results.find((result) => result.name === name);
    return {
      need,
      resultId: hit.id,
      draftItem: {
        ref: { kind: "skill", id: refId },
        item: { ...skill(name), found_on: [source] },
        foundOn: source,
      },
    };
  }

  const calls = [];
  function start(selection) {
    const { promise, resolve } = Promise.withResolvers();
    const result = completion.addSelected({
      ...structuredClone(selection),
      load() {
        calls.push(selection.draftItem.ref.id);
        return promise;
      },
    });
    return { result, resolve };
  }

  function check(missing, ...successful) {
    assert.deepEqual(completion.offer.missing, gaps);
    assert.deepEqual(completion.missing(), missing);
    // Compare complete save candidates without requiring a particular order.
    const expected = successful.map(({ draftItem: { ref, item } }) => ({
      ref,
      item,
    }));
    const byRef = (a, b) => a.ref.id.localeCompare(b.ref.id);
    assert.deepEqual(completion.added().sort(byRef), expected.sort(byRef));
    assert.deepEqual(belt, original);
  }

  check(gaps);
  return {
    start,
    check,
    calls,
    audit: selection(contrast, "accessibility"),
    linkCheck: selection(links, "link-checker"),
    labelCheck: selection(labels, "accessibility", "label-review"),
  };
}

const loaded = { status: "loaded" };
const added = { status: "added" };
const waiting = { status: "waiting", message: "Approval pending" };
const refused = { status: "refused", message: "Approval declined" };

for (const outcome of [loaded, waiting, refused]) {
  test(`links load before the contrast check returns "${outcome.status}"`, async () => {
    const { start, check, calls, audit, linkCheck } = await setup();
    const first = start(audit);
    const second = start(linkCheck);
    assert.deepEqual(calls, ["accessibility", "link-checker"]);
    check([contrast, links]);

    second.resolve(loaded);
    assert.deepEqual(await second.result, added);
    check([contrast], linkCheck);

    first.resolve(outcome);
    assert.deepEqual(
      await first.result,
      outcome.status === "loaded" ? added : outcome,
    );
    assert.deepEqual(calls, ["accessibility", "link-checker"]);
    if (outcome.status !== "loaded") {
      check([contrast], linkCheck);

      const retry = start(audit);
      assert.deepEqual(calls, [
        "accessibility",
        "link-checker",
        "accessibility",
      ]);
      check([contrast], linkCheck);
      retry.resolve(loaded);
      assert.deepEqual(await retry.result, added);
    }
    check([], audit, linkCheck);
  });
}

test("a waiting second selection leaves both gaps until the first loads", async () => {
  const { start, check, calls, audit, linkCheck } = await setup();
  const first = start(audit);
  const second = start(linkCheck);
  assert.deepEqual(calls, ["accessibility", "link-checker"]);
  check([contrast, links]);

  second.resolve(waiting);
  assert.deepEqual(await second.result, waiting);
  check([contrast, links]);

  first.resolve(loaded);
  assert.deepEqual(await first.result, added);
  check([links], audit);
});

for (const outcome of [loaded, refused]) {
  test(`contrast and labels share one "${outcome.status}" result without losing the link checker`, async () => {
    const { start, check, calls, audit, linkCheck, labelCheck } = await setup([
      contrast,
      links,
      labels,
    ]);
    const first = start(audit);
    const alias = start(labelCheck);
    const companion = start(linkCheck);
    assert.deepEqual(calls, ["accessibility", "link-checker"]);
    check([contrast, links, labels]);

    companion.resolve(loaded);
    assert.deepEqual(await companion.result, added);
    check([contrast, labels], linkCheck);

    first.resolve(outcome);
    const expected = outcome.status === "loaded" ? added : refused;
    assert.deepEqual(await Promise.all([first.result, alias.result]), [
      expected,
      expected,
    ]);
    assert.deepEqual(calls, ["accessibility", "link-checker"]);
    if (outcome.status === "loaded") {
      check([], audit, linkCheck);
    } else {
      check([contrast, labels], linkCheck);
      // A fresh attempt covers only the need selected again.
      const retry = start(labelCheck);
      assert.deepEqual(calls, [
        "accessibility",
        "link-checker",
        "label-review",
      ]);
      check([contrast, labels], linkCheck);
      retry.resolve(loaded);
      assert.deepEqual(await retry.result, added);
      check([contrast], labelCheck, linkCheck);
    }
  });
}
