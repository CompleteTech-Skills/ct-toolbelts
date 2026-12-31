import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { draftRemainingOptions } from "../packages/core/src/draft-remaining-options.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

function page(source, ...paths) {
  return combineSearchResults({
    found: [
      {
        source,
        more: false,
        results: paths.map((path) => ({
          source,
          name: "checker",
          repo: "Example/Checks",
          ...(path === undefined ? {} : { path }),
          listingUrl: `https://example.com/${source}/${path}`,
          scores: [],
        })),
      },
    ],
    skipped: [],
  });
}

function skill(hit, id = hit.id) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name: hit.name,
      repo: "github.com/example/checks",
      path: hit.origin.path,
      commit: "a".repeat(40),
    },
    foundOn: hit.foundOn[0],
  };
}

function siteTool(id, name = "check", server = "site") {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server,
      tools: [{ name, fingerprint: "sha256:" + "b".repeat(64) }],
    },
    foundOn: "skills.sh",
  };
}

function start(needs, searchResults) {
  return startPartialBeltCompletion({
    needs,
    discovery: {
      next: "single-items",
      matches: [],
      message: "",
      publicUnavailable: false,
    },
    searchResults,
  });
}

function checkSaveSet(completion, ...expected) {
  const pairs = expected.map(({ ref, item }) => ({ ref, item }));
  assert.deepEqual(completion.added(), pairs);
  const question = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check a site",
    takenNames: [],
  });
  assert.deepEqual(
    question.items.map(({ ref, item }) => ({ ref, item })),
    pairs,
  );
}

function startWithBelt(missing, items, results) {
  return startPartialBeltCompletion({
    needs: ["links", ...missing],
    discovery: {
      next: "offer-partial",
      matches: [
        {
          candidate: { source: "saved", entry: { id: "site" } },
          covers: false,
          matched: ["links"],
          missing,
        },
      ],
      message: "",
      publicUnavailable: false,
    },
    localBelts: new Map([
      [
        "site",
        {
          format_version: 1,
          name: "site",
          version: "1.0.0",
          items,
        },
      ],
    ]),
    searchResults: results,
  });
}

test("a starting skill matches its exact folder and resolved aliases without covering another need", async () => {
  const results = page("skills.sh", "links", "other", undefined);
  const [links, other, alias] = results.results;
  const original = skill(links).item;
  const completion = startWithBelt(["layout"], [original], results);
  const repeated = skill(links, "session-links");
  const ids = new Map([["layout", [links.id, other.id, alias.id]]]);
  const refs = new Map([[links.id, repeated.ref]]);
  const folders = new Map([[alias.id, repeated.item]]);
  const expected = [
    {
      need: "layout",
      alreadyAdded: [links.id, alias.id],
      remaining: [other.id],
      stale: [],
    },
  ];
  assert.deepEqual(
    draftRemainingOptions(completion, ids, refs, folders),
    expected,
  );
  // Neither the input belt nor a returned snapshot can change membership.
  original.path = "other";
  completion.startingItems()[0].path = "other";
  assert.deepEqual(
    await completion.addSelected({
      need: "layout",
      resultId: links.id,
      draftItem: repeated,
      load: async () => assert.fail("the starting belt already contains links"),
    }),
    { status: "already-there" },
  );
  assert.deepEqual(
    draftRemainingOptions(completion, ids, refs, folders),
    expected,
  );
  assert.deepEqual(completion.missing(), ["layout"]);
  checkSaveSet(completion);
});

test("every starting server tool is already added and only new tools can be saved", async () => {
  const results = page("skills.sh", "a", "b", "c", "d");
  const [check, publish, other, extra] = results.results;
  const server = siteTool("check").item;
  const repeated = siteTool("second", "publish");
  server.tools.push({ ...repeated.item.tools[0] });
  const completion = startWithBelt(["layout", "review"], [server], results);
  const ids = new Map([["layout", [publish.id, check.id, other.id, extra.id]]]);
  const refs = new Map([[publish.id, repeated.ref]]);
  const tools = new Map([
    [check.id, { server: "site", name: "check" }],
    [publish.id, { server: "site", name: "publish" }],
    [other.id, { server: "other", name: "publish" }],
    [extra.id, { server: "site", name: "audit" }],
  ]);
  const layout = () =>
    draftRemainingOptions(completion, ids, refs, undefined, tools)[0];
  const expected = {
    need: "layout",
    alreadyAdded: [publish.id, check.id],
    remaining: [other.id, extra.id],
    stale: [],
  };
  assert.deepEqual(layout(), expected);
  server.tools[1].name = "audit";
  assert.deepEqual(
    await completion.addSelected({
      need: "layout",
      resultId: publish.id,
      draftItem: repeated,
      load: async () =>
        assert.fail("the starting belt already contains site/publish"),
    }),
    { status: "already-there" },
  );
  assert.deepEqual(completion.missing(), ["layout", "review"]);
  assert.deepEqual(layout(), expected);
  checkSaveSet(completion);

  const audit = siteTool(extra.id, "audit");
  await completion.addSelected({
    need: "review",
    resultId: extra.id,
    draftItem: audit,
    load: async () => ({ status: "loaded" }),
  });
  assert.deepEqual(layout().alreadyAdded, [publish.id, check.id, extra.id]);
  checkSaveSet(completion, audit);
  assert.equal(completion.remove(audit.ref), true);
  assert.deepEqual(layout(), expected);
  checkSaveSet(completion);
});

test("a shared choice stays visible for other missing needs without covering them", async () => {
  const results = page("skills.sh", "a", "b", "c");
  const [shared, second, third] = results.results;
  const missing = ["layout", "contrast", "speed", "forms"];
  const completion = startWithBelt(
    missing,
    [skill(page("skills.sh", "links").results[0]).item],
    results,
  );
  const ids = new Map([
    [
      "contrast",
      Object.freeze([third.id, shared.id, second.id, third.id, shared.id]),
    ],
    ["links", [second.id]],
    ["layout", [shared.id]],
    ["speed", [shared.id]],
    ["unknown", [shared.id]],
  ]);
  const draftItem = skill(shared);
  assert.deepEqual(
    await completion.addSelected({
      need: "layout",
      resultId: shared.id,
      draftItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  const rows = draftRemainingOptions(completion, ids);
  assert.deepEqual(rows, [
    {
      need: "contrast",
      alreadyAdded: [shared.id],
      remaining: [third.id, second.id],
      stale: [],
    },
    { need: "speed", alreadyAdded: [shared.id], remaining: [], stale: [] },
    { need: "forms", alreadyAdded: [], remaining: [], stale: [] },
  ]);
  rows[0].remaining.pop();
  assert.deepEqual(draftRemainingOptions(completion, ids)[0].remaining, [
    third.id,
    second.id,
  ]);
  assert.deepEqual(completion.missing(), ["contrast", "speed", "forms"]);
  assert.deepEqual(completion.offer.missing, missing);
  checkSaveSet(completion, draftItem);

  assert.equal(completion.remove(draftItem.ref), true);
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    { need: "layout", alreadyAdded: [], remaining: [shared.id], stale: [] },
    {
      need: "contrast",
      alreadyAdded: [],
      remaining: [third.id, shared.id, second.id],
      stale: [],
    },
    { need: "speed", alreadyAdded: [], remaining: [shared.id], stale: [] },
    { need: "forms", alreadyAdded: [], remaining: [], stale: [] },
  ]);
  checkSaveSet(completion);
});

test("pending, waiting, refused and failed loads leave suggestions and the save set unchanged", async () => {
  const results = page("skills.sh", "links");
  const [hit] = results.results;
  const completion = start(["links"], results);
  const ids = new Map([["links", [hit.id]]]);
  const selection = { need: "links", resultId: hit.id, draftItem: skill(hit) };
  function unchanged() {
    assert.deepEqual(draftRemainingOptions(completion, ids), [
      { need: "links", alreadyAdded: [], remaining: [hit.id], stale: [] },
    ]);
    checkSaveSet(completion);
  }
  unchanged();
  for (const status of ["waiting", "refused"]) {
    const gate = Promise.withResolvers();
    const pending = completion.addSelected({
      ...selection,
      load: () => gate.promise,
    });
    unchanged();
    const outcome = { status, message: "no approval" };
    gate.resolve(outcome);
    assert.deepEqual(await pending, outcome);
    unchanged();
  }
  await assert.rejects(
    completion.addSelected({
      ...selection,
      load: async () => {
        throw new Error("unavailable");
      },
    }),
    /unavailable/,
  );
  unchanged();
  await completion.addSelected({
    ...selection,
    load: async () => ({ status: "loaded" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids), []);
  checkSaveSet(completion, selection.draftItem);
});

test("refresh retires old IDs and distinguishes loaded folders from same-name alternatives", async () => {
  const first = page("skills.sh", "a", "b");
  const [shared, old] = first.results;
  const completion = start(["layout", "contrast"], first);
  const draftItem = {
    ...skill(shared),
    // Session references are independent of search IDs, even when they collide.
    ref: { kind: "skill", id: old.id },
  };
  await completion.addSelected({
    need: "layout",
    resultId: shared.id,
    draftItem,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["contrast", [shared.id, old.id]]]);
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    {
      need: "contrast",
      alreadyAdded: [shared.id],
      remaining: [old.id],
      stale: [],
    },
  ]);
  const refreshed = page("skillsmp", "a", "c", "d");
  const [sameFolder, replacement] = refreshed.results;
  const selection = {
    need: "contrast",
    resultId: replacement.id,
    draftItem: skill(replacement),
  };
  await completion.addSelected({
    ...selection,
    searchResults: refreshed,
    load: async () => ({ status: "waiting", message: "review" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    {
      need: "contrast",
      alreadyAdded: [],
      remaining: [],
      stale: [shared.id, old.id],
    },
  ]);
  ids.set("contrast", [old.id, replacement.id, sameFolder.id, old.id]);
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    {
      need: "contrast",
      alreadyAdded: [sameFolder.id],
      remaining: [replacement.id],
      stale: [old.id],
    },
  ]);
  assert.deepEqual(completion.candidates(), refreshed);
  checkSaveSet(completion, draftItem);
  await completion.addSelected({
    ...selection,
    load: async () => ({ status: "loaded" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids), []);
  checkSaveSet(completion, draftItem, selection.draftItem);
});

test("a caller's result-to-ref mapping only matches actual additions of the same kind", async () => {
  const results = page("skills.sh", "a", "b");
  const [hit, other] = results.results;
  const completion = start(["links", "layout"], results);
  const tool = siteTool("site/check");
  const ids = new Map([["layout", [hit.id, other.id]]]);
  const refs = new Map([
    [hit.id, tool.ref],
    [other.id, { kind: "skill", id: tool.ref.id }],
  ]);
  assert.deepEqual(draftRemainingOptions(completion, ids, refs)[1].remaining, [
    hit.id,
    other.id,
  ]);
  await completion.addSelected({
    need: "links",
    resultId: hit.id,
    draftItem: tool,
    load: async () => ({ status: "loaded" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids, refs), [
    {
      need: "layout",
      alreadyAdded: [hit.id],
      remaining: [other.id],
      stale: [],
    },
  ]);
  checkSaveSet(completion, tool);
});

test("a pathless listing matches by result ID only while that ID is current", async () => {
  const results = page("skills.sh", undefined);
  const [hit] = results.results;
  const completion = start(["layout", "speed"], results);
  const draftItem = skill(page("skills.sh", "layout").results[0]);
  draftItem.ref.id = hit.id;
  await completion.addSelected({
    need: "layout",
    resultId: hit.id,
    draftItem,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["speed", [hit.id]]]);
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    { need: "speed", alreadyAdded: [hit.id], remaining: [], stale: [] },
  ]);
  const refreshed = page("skillsmp", "speed");
  const [other] = refreshed.results;
  await completion.addSelected({
    need: "speed",
    resultId: other.id,
    draftItem: skill(other),
    searchResults: refreshed,
    load: async () => ({ status: "refused", message: "declined" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids), [
    { need: "speed", alreadyAdded: [], remaining: [], stale: [hit.id] },
  ]);
  checkSaveSet(completion, draftItem);
});

for (const order of [
  ["a", "b"],
  ["b", "a"],
]) {
  test(`pathless skills sharing a reference match both repositories when loading ${order.join(" then ")}`, async () => {
    const results = combineSearchResults({
      found: [
        {
          source: "skills.sh",
          more: false,
          results: ["a", "b", "c", "unknown"].map((owner) => ({
            source: "skills.sh",
            name: "checker",
            ...(owner === "unknown" ? {} : { repo: `${owner}/checks` }),
            listingUrl: `https://example.com/${owner}/checker`,
            scores: [],
          })),
        },
      ],
      skipped: [],
    });
    const byRepo = new Map(
      results.results.map((hit) => [hit.origin?.repo, hit]),
    );
    const completion = start(["a", "b", "review"], results);
    const additions = [];
    for (const owner of order) {
      const hit = byRepo.get(`${owner}/checks`);
      const draftItem = skill(hit, "shared");
      draftItem.item.repo = `github.com/${hit.origin.repo}`;
      draftItem.item.path = "checker";
      assert.deepEqual(
        await completion.addSelected({
          need: owner,
          resultId: hit.id,
          draftItem,
          load: async () => ({ status: "loaded" }),
        }),
        { status: "added" },
      );
      additions.push(draftItem);
    }

    const refs = new Map(
      results.results.map(({ id }) => [id, additions[0].ref]),
    );
    const [a, b, c, unknown] = [
      "a/checks",
      "b/checks",
      "c/checks",
      undefined,
    ].map((repo) => byRepo.get(repo).id);
    const ids = new Map([["review", [a, b, c, unknown]]]);
    assert.deepEqual(draftRemainingOptions(completion, ids, refs), [
      {
        need: "review",
        alreadyAdded: [a, b, unknown],
        remaining: [c],
        stale: [],
      },
    ]);
    // A resolution can supply a missing repository but cannot replace a listed one.
    const folders = new Map([
      [a, { repo: "c/checks", path: "checker" }],
      [c, { repo: "a/checks", path: "checker" }],
      [unknown, { repo: "a/checks", path: "other" }],
    ]);
    assert.deepEqual(draftRemainingOptions(completion, ids, refs, folders), [
      {
        need: "review",
        alreadyAdded: [b],
        remaining: [a, c, unknown],
        stale: [],
      },
    ]);
    checkSaveSet(completion, ...additions);
  });
}

for (const kind of ["tool", "skill"]) {
  test(`an explicit ${kind} reference cannot be borrowed by an unmapped result`, async () => {
    const results = page("skills.sh", "a", "b", undefined);
    const [hit, other, pathless] = results.results;
    const collision = kind === "tool" ? other : pathless;
    const draftItem =
      kind === "tool" ? siteTool(collision.id) : skill(hit, collision.id);
    const completion = start(["links", "layout"], results);
    await completion.addSelected({
      need: "links",
      resultId: hit.id,
      draftItem,
      load: async () => ({ status: "loaded" }),
    });
    const ids = new Map([["layout", [hit.id, collision.id]]]);
    const refs = new Map([[hit.id, draftItem.ref]]);
    assert.deepEqual(draftRemainingOptions(completion, ids, refs), [
      {
        need: "layout",
        alreadyAdded: [hit.id],
        remaining: [collision.id],
        stale: [],
      },
    ]);

    // The caller can explicitly identify both listings as the same addition.
    refs.set(collision.id, { ...draftItem.ref });
    assert.deepEqual(
      draftRemainingOptions(completion, ids, refs)[0].alreadyAdded,
      [hit.id, collision.id],
    );
    // A mapping of the other kind leaves the implicit ID match available.
    const otherKind = kind === "tool" ? "skill" : "tool";
    const otherRefs = new Map([
      [hit.id, { kind: otherKind, id: collision.id }],
    ]);
    assert.deepEqual(
      draftRemainingOptions(completion, ids, otherRefs)[0].alreadyAdded,
      [collision.id],
    );
    checkSaveSet(completion, draftItem);
  });
}

test("a mapped pathless skill still matches its exact folder by origin", async () => {
  const results = page("skills.sh", "a", "b", undefined);
  const [exact, , pathless] = results.results;
  const completion = start(["links", "layout"], results);
  const draftItem = skill(exact);
  await completion.addSelected({
    need: "links",
    resultId: pathless.id,
    draftItem,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["layout", [exact.id, pathless.id]]]);
  const refs = new Map([[pathless.id, draftItem.ref]]);
  assert.deepEqual(
    draftRemainingOptions(completion, ids, refs)[0].alreadyAdded,
    [exact.id, pathless.id],
  );
  checkSaveSet(completion, draftItem);
});

test("a loaded folder cannot lend its session ID to a pathless alternative", async () => {
  // Two same-name folders keep the pathless listing distinct after merging.
  const results = page("skills.sh", "links", "other", undefined);
  const [links, , layout] = results.results;
  const completion = start(["links", "layout", "review"], results);
  const ids = new Map([
    ["layout", [links.id, layout.id]],
    ["review", [layout.id]],
  ]);
  const loaded = skill(links, layout.id);
  await completion.addSelected({
    need: "links",
    resultId: links.id,
    draftItem: loaded,
    load: async () => ({ status: "loaded" }),
  });

  const expected = [
    {
      need: "layout",
      alreadyAdded: [links.id],
      remaining: [layout.id],
      stale: [],
    },
    { need: "review", alreadyAdded: [], remaining: [layout.id], stale: [] },
  ];
  assert.deepEqual(draftRemainingOptions(completion, ids), expected);
  const refs = new Map([[links.id, loaded.ref]]);
  assert.deepEqual(draftRemainingOptions(completion, ids, refs), expected);
  checkSaveSet(completion, loaded);

  const alternative = skill(layout);
  alternative.item.path = "layout";
  const selection = {
    need: "layout",
    resultId: layout.id,
    draftItem: alternative,
  };
  // The selected folder can leave the page while its session ID stays in use.
  await completion.addSelected({
    ...selection,
    searchResults: page("skills.sh", undefined),
    load: async () => ({ status: "waiting", message: "review" }),
  });
  assert.deepEqual(draftRemainingOptions(completion, ids, refs), [
    {
      need: "layout",
      alreadyAdded: [],
      remaining: [layout.id],
      stale: [links.id],
    },
    expected[1],
  ]);
  checkSaveSet(completion, loaded);

  assert.deepEqual(
    await completion.addSelected({
      ...selection,
      searchResults: results,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  refs.set(layout.id, alternative.ref);
  const review = [
    { need: "review", alreadyAdded: [layout.id], remaining: [], stale: [] },
  ];
  assert.deepEqual(draftRemainingOptions(completion, ids), review);
  assert.deepEqual(draftRemainingOptions(completion, ids, refs), review);
  checkSaveSet(completion, loaded, alternative);
});

test("selecting the pathless result for the same folder identifies both listings", async () => {
  // Two same-name folders keep the pathless listing distinct after merging.
  const results = page("skills.sh", "links", "other", undefined);
  const [links, , layout] = results.results;
  const completion = start(["links", "layout"], results);
  const loaded = skill(links, layout.id);
  await completion.addSelected({
    need: "links",
    resultId: layout.id,
    draftItem: loaded,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["layout", [links.id, layout.id]]]);
  // The saved addition is identical in both directions. The mapping records
  // which result was selected, even though its ID equals the session ID.
  const refs = new Map([[layout.id, loaded.ref]]);
  assert.deepEqual(draftRemainingOptions(completion, ids, refs), [
    {
      need: "layout",
      alreadyAdded: [links.id, layout.id],
      remaining: [],
      stale: [],
    },
  ]);
  checkSaveSet(completion, loaded);
});

for (const outcome of ["removed", "refused"]) {
  test(`a ${outcome} pathless skill stays available when another folder shares its reference`, async () => {
    const results = page("skills.sh", "links", "other", undefined);
    const [links, , layout] = results.results;
    const completion = start(["links", "layout", "review"], results);
    const linkItem = skill(links, "shared");
    const layoutItem = skill(layout, "shared");
    layoutItem.item.path = "layout";
    const ids = new Map([["review", [layout.id, links.id]]]);
    const refs = new Map([
      [layout.id, layoutItem.ref],
      [links.id, linkItem.ref],
    ]);
    const folders = new Map([[layout.id, layoutItem.item]]);
    const review = () =>
      draftRemainingOptions(completion, ids, refs, folders).find(
        (row) => row.need === "review",
      );
    const load = async () => ({ status: "loaded" });
    const selection = {
      need: "layout",
      resultId: layout.id,
      draftItem: layoutItem,
      load,
    };
    if (outcome === "removed") {
      assert.deepEqual(await completion.addSelected(selection), {
        status: "added",
      });
    }
    await completion.addSelected({
      need: "links",
      resultId: links.id,
      draftItem: linkItem,
      load,
    });
    if (outcome === "removed") {
      assert.deepEqual(review().alreadyAdded, [layout.id, links.id]);
      assert.equal(completion.remove(layoutItem.ref), true);
    } else {
      const refusal = { status: "refused", message: "declined" };
      assert.deepEqual(
        await completion.addSelected({
          ...selection,
          load: async () => refusal,
        }),
        refusal,
      );
    }
    checkSaveSet(completion, linkItem);
    assert.deepEqual(review(), {
      need: "review",
      alreadyAdded: [links.id],
      remaining: [layout.id],
      stale: [],
    });
    assert.deepEqual(await completion.addSelected(selection), {
      status: "added",
    });
    assert.deepEqual(review().alreadyAdded, [layout.id, links.id]);
    checkSaveSet(completion, linkItem, layoutItem);
  });
}

test("a resolved pathless alias matches the loaded folder independently of its reference", async () => {
  const results = page("skills.sh", "links", "other", undefined);
  const [links, , alias] = results.results;
  const completion = start(["links", "review"], results);
  const loaded = skill(links, "shared");
  await completion.addSelected({
    need: "links",
    resultId: links.id,
    draftItem: loaded,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["review", [links.id, alias.id]]]);
  const refs = new Map([
    [links.id, loaded.ref],
    [alias.id, { kind: "skill", id: "another" }],
  ]);
  const folders = new Map([
    [alias.id, { repo: "Example/Checks", path: "links" }],
  ]);
  assert.deepEqual(
    draftRemainingOptions(completion, ids, refs, folders)[0].alreadyAdded,
    [links.id, alias.id],
  );
  refs.set(alias.id, loaded.ref);
  assert.deepEqual(draftRemainingOptions(completion, ids, refs, folders), [
    {
      need: "review",
      alreadyAdded: [links.id, alias.id],
      remaining: [],
      stale: [],
    },
  ]);
  assert.deepEqual(
    await completion.addSelected({
      need: "review",
      resultId: alias.id,
      draftItem: loaded,
      load: async () => assert.fail("alias should already be loaded"),
    }),
    { status: "already-there" },
  );
  checkSaveSet(completion, loaded);
});

test("a resolved skill cannot borrow a tool's ID when no reference is mapped", async () => {
  const results = page("skills.sh", "links", "other", undefined);
  const [links, , layout] = results.results;
  const completion = start(["links", "review"], results);
  const tool = siteTool(layout.id);
  await completion.addSelected({
    need: "links",
    resultId: links.id,
    draftItem: tool,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["review", [layout.id]]]);
  const folders = new Map([
    [layout.id, { repo: "example/checks", path: "layout" }],
  ]);
  assert.deepEqual(draftRemainingOptions(completion, ids, undefined, folders), [
    { need: "review", alreadyAdded: [], remaining: [layout.id], stale: [] },
  ]);
  checkSaveSet(completion, tool);
});

for (const [server, name] of [
  ["site", "publish"],
  ["other", "check"],
]) {
  test(`refused ${server}/${name} stays available when site/check shares its reference`, async () => {
    const results = page("skills.sh", "a", "b");
    const [a, b] = results.results;
    const completion = start(["links", "layout", "review"], results);
    const check = siteTool("shared");
    const alternative = siteTool("shared", name, server);
    const ids = new Map([["review", [a.id, b.id]]]);
    const refs = new Map([
      [a.id, check.ref],
      [b.id, alternative.ref],
    ]);
    const tools = new Map([
      [a.id, { server: "site", name: "check" }],
      [b.id, { server, name }],
    ]);
    const review = () =>
      draftRemainingOptions(completion, ids, refs, undefined, tools).find(
        (row) => row.need === "review",
      );
    const load = async () => ({ status: "loaded" });
    await completion.addSelected({
      need: "links",
      resultId: a.id,
      draftItem: check,
      load,
    });
    const selection = {
      need: "layout",
      resultId: b.id,
      draftItem: alternative,
    };
    const refusal = { status: "refused", message: "declined" };
    assert.deepEqual(
      await completion.addSelected({ ...selection, load: async () => refusal }),
      refusal,
    );
    assert.deepEqual(review(), {
      need: "review",
      alreadyAdded: [a.id],
      remaining: [b.id],
      stale: [],
    });
    checkSaveSet(completion, check);

    assert.deepEqual(await completion.addSelected({ ...selection, load }), {
      status: "added",
    });
    assert.deepEqual(review().alreadyAdded, [a.id, b.id]);
    checkSaveSet(completion, check, alternative);
    assert.equal(completion.remove(check.ref), true);
    assert.deepEqual(review(), {
      need: "review",
      alreadyAdded: [b.id],
      remaining: [a.id],
      stale: [],
    });
    checkSaveSet(completion, alternative);
  });
}

test("a tool alias under a different reference matches the one saved addition", async () => {
  const results = page("skills.sh", "a", "b", "c");
  const [a, b, unresolved] = results.results;
  const completion = start(["links", "layout", "review"], results);
  const check = siteTool("shared");
  const alias = siteTool("other");
  await completion.addSelected({
    need: "links",
    resultId: a.id,
    draftItem: check,
    load: async () => ({ status: "loaded" }),
  });
  assert.deepEqual(
    await completion.addSelected({
      need: "layout",
      resultId: b.id,
      draftItem: alias,
      load: async () => assert.fail("the draft already contains site/check"),
    }),
    { status: "already-there" },
  );

  const ids = new Map([["review", [a.id, b.id, unresolved.id]]]);
  const refs = new Map([
    [a.id, check.ref],
    [b.id, alias.ref],
    [unresolved.id, check.ref],
  ]);
  const identity = { server: "site", name: "check" };
  const tools = new Map([
    [a.id, identity],
    [b.id, identity],
  ]);
  assert.deepEqual(
    draftRemainingOptions(completion, ids, refs, undefined, tools),
    [
      {
        need: "review",
        alreadyAdded: [a.id, b.id, unresolved.id],
        remaining: [],
        stale: [],
      },
    ],
  );
  checkSaveSet(completion, check);
});

test("a resolved tool without a reference cannot match a loaded skill folder", async () => {
  const results = page("skills.sh", "a");
  const [hit] = results.results;
  const completion = start(["links", "review"], results);
  const loaded = skill(hit);
  await completion.addSelected({
    need: "links",
    resultId: hit.id,
    draftItem: loaded,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["review", [hit.id]]]);
  const tools = new Map([[hit.id, { server: "site", name: "check" }]]);
  assert.deepEqual(
    draftRemainingOptions(completion, ids, undefined, undefined, tools),
    [{ need: "review", alreadyAdded: [], remaining: [hit.id], stale: [] }],
  );
  checkSaveSet(completion, loaded);
});

test("a resolved tool cannot lend its session ID to an unrelated result", async () => {
  const results = page("skills.sh", "a", "b");
  const [a, b] = results.results;
  const completion = start(["links", "review"], results);
  const check = siteTool(b.id);
  await completion.addSelected({
    need: "links",
    resultId: a.id,
    draftItem: check,
    load: async () => ({ status: "loaded" }),
  });
  const ids = new Map([["review", [a.id, b.id]]]);
  const tools = new Map([[a.id, { server: "site", name: "check" }]]);
  assert.deepEqual(
    draftRemainingOptions(completion, ids, undefined, undefined, tools),
    [{ need: "review", alreadyAdded: [a.id], remaining: [b.id], stale: [] }],
  );
  checkSaveSet(completion, check);
});
