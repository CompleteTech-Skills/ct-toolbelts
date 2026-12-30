import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";
import {
  createTranslatedUnloadDeps,
  parseUsageItemId,
  translateUnloadItemId,
} from "../packages/picker/src/unload-identity-translation.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const startMeasure = (totalWindow = 10_000) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
});

const skillMember = (name, shown = name) => ({ kind: "skill", name, shown });
const toolMember = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (el) => textContent(el) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function createSimulation(initialLoads, initialEvents, totalWindow = 10_000) {
  let sessionState = {
    loads: structuredClone(initialLoads),
    inContext: {},
  };
  let usageState = startUsageContext({
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  });
  let events = [...initialEvents];
  let observationReads = 0;
  let loadReads = 0;

  const sync = () => {
    usageState = applyUsageContext(
      usageState,
      { events },
      startMeasure(totalWindow),
    );
    return usageState;
  };
  sync();

  return {
    get observationReads() {
      return observationReads;
    },
    get loadReads() {
      return loadReads;
    },
    get sessionState() {
      return sessionState;
    },
    get usageState() {
      return usageState;
    },
    pushEvents(...more) {
      events = [...events, ...more];
    },
    setLoads(nextLoads) {
      sessionState = { ...sessionState, loads: structuredClone(nextLoads) };
    },
    setInContext(nextInContext) {
      sessionState = {
        ...sessionState,
        inContext: structuredClone(nextInContext),
      };
    },
    readState() {
      observationReads += 1;
      return sync();
    },
    readLoads() {
      loadReads += 1;
      return structuredClone(sessionState.loads);
    },
    applyPlanUnload(target) {
      const plan = planUnload(sessionState, target);
      sessionState = { ...sessionState, loads: plan.loads };
      return plan;
    },
  };
}

test("parseUsageItemId accepts only canonical usageItemId JSON tuples", () => {
  const skillId = usageItemId({ kind: "skill", name: "search" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });

  assert.deepEqual(parseUsageItemId(skillId), {
    kind: "skill",
    name: "search",
  });
  assert.deepEqual(parseUsageItemId(toolId), {
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });

  const invalid = [
    "",
    "search",
    "skill:search",
    "tool:server-a/search",
    "not json",
    '["skill", "search"]',
    '["skill",""]',
    '["skill","search","extra"]',
    '["tool","server-a"]',
    '["tool","","search"]',
    '["tool","server-a",""]',
    '["tool","server-a","search","extra"]',
    '["other","search"]',
    "{}",
  ];
  for (const id of invalid) {
    assert.equal(parseUsageItemId(id), null, `expected null for ${id}`);
  }
});

test("handleUnload translates matching tool names on two servers and same-named skill cleanly", async () => {
  const toolAId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const toolBId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "search",
  });
  const skillId = usageItemId({ kind: "skill", name: "search" });

  const sim = createSimulation(
    {
      alpha: [
        toolMember("server-a", "search"),
        toolMember("server-b", "search"),
        skillMember("search"),
      ],
    },
    [
      {
        kind: "tool",
        serverId: "server-a",
        name: "search",
        event: "loaded",
        text: "a".repeat(2_000),
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "search",
        event: "loaded",
        text: "b".repeat(800),
      },
      {
        kind: "skill",
        name: "search",
        event: "loaded",
        text: "s".repeat(1_200),
      },
    ],
    10_000,
  );

  const serverTargets = [];
  const deps = createTranslatedUnloadDeps({
    readState: () => sim.readState(),
    readLoads: () => sim.readLoads(),
    async unload(target, resolved) {
      serverTargets.push(target);
      const plan = sim.applyPlanUnload(target);
      assert.equal(plan.removed.length, 1);
      assert.equal(itemKey(plan.removed[0]), target);
      if (resolved.item.kind === "tool") {
        sim.pushEvents({
          kind: "tool",
          serverId: resolved.item.server,
          name: resolved.item.name,
          event: "unloaded",
          text: "",
          textMode: "current",
        });
      } else {
        sim.pushEvents({
          kind: "skill",
          name: resolved.item.name,
          event: "unloaded",
        });
      }
      return { ok: true };
    },
  });

  const beforeScore = Number(buildLoadedSnapshot(sim.usageState).warning.score);
  const viewAfterToolA = await handleUnload({ item: [toolAId] }, deps);
  const afterToolA = buildLoadedSnapshot(sim.usageState);

  assert.deepEqual(serverTargets, ["tool:server-a/search"]);
  assert.ok(Number(afterToolA.warning.score) < beforeScore);
  assert.deepEqual(
    afterToolA.loaded.map((row) => row.id),
    [skillId, toolBId],
  );
  assert.deepEqual(sim.sessionState.loads, {
    alpha: [toolMember("server-b", "search"), skillMember("search")],
  });
  assert.match(
    viewAfterToolA.announcement ?? "",
    /server-a\/search unloaded\./,
  );
  assert.match(
    viewAfterToolA.announcement ?? "",
    new RegExp(afterToolA.warning.score),
  );

  // Now unload the skill sharing the same plain name "search".
  // Retained skill text stays in context and keeps counting in the score.
  const scoreBeforeSkill = Number(afterToolA.warning.score);
  const viewAfterSkill = await handleUnload({ item: [skillId] }, deps);
  const afterSkill = buildLoadedSnapshot(sim.usageState);

  assert.deepEqual(serverTargets, ["tool:server-a/search", "skill:search"]);
  assert.equal(Number(afterSkill.warning.score), scoreBeforeSkill);
  assert.deepEqual(
    afterSkill.loaded.map((row) => row.id),
    [toolBId],
  );
  assert.deepEqual(
    afterSkill.staying.map((row) => [row.id, row.name, row.tokens]),
    [[skillId, "search", 300]],
  );
  assert.deepEqual(sim.sessionState.loads, {
    alpha: [toolMember("server-b", "search")],
  });

  const stayingSection = findSectionByHeading(
    viewAfterSkill,
    "Unloaded, but still counting",
  );
  assert.ok(stayingSection);
  assert.match(textContent(stayingSection), /search/);
  assert.deepEqual(collectElements(stayingSection, "button"), []);
  assert.match(viewAfterSkill.announcement ?? "", /Still counting: search\./);

  const loadedSection = findSectionByHeading(viewAfterSkill, "Loaded items");
  assert.ok(loadedSection);
  assert.deepEqual(collectElements(loadedSection, "button").map(textContent), [
    "Unload server-b/search",
  ]);
});

test("handleUnload preserves retained text warning details from server planUnload", async () => {
  const skillId = usageItemId({ kind: "skill", name: "guide" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "docs",
    name: "read",
  });
  const sim = createSimulation(
    {
      writing: [skillMember("guide"), toolMember("docs", "read")],
    },
    [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "g".repeat(2_000),
      },
      {
        kind: "tool",
        serverId: "docs",
        name: "read",
        event: "loaded",
        text: "d".repeat(800),
      },
    ],
    10_000,
  );
  sim.setInContext({
    "skill:guide": { kind: "skill", name: "guide", tokens: 500 },
  });

  const deps = createTranslatedUnloadDeps({
    readState: () => sim.readState(),
    readLoads: () => sim.readLoads(),
    async unload(target) {
      const plan = sim.applyPlanUnload(target);
      assert.deepEqual(plan.staysInContext, [
        { kind: "skill", name: "guide", tokens: 500 },
      ]);
      sim.pushEvents({
        kind: "skill",
        name: "guide",
        event: "unloaded",
      });
      return { ok: true };
    },
  });

  const before = buildLoadedSnapshot(sim.usageState);
  const view = await handleUnload({ item: [skillId] }, deps);
  const after = buildLoadedSnapshot(sim.usageState);

  assert.equal(after.warning.score, before.warning.score);
  assert.deepEqual(
    after.loaded.map((row) => row.id),
    [toolId],
  );
  assert.deepEqual(
    after.staying.map((row) => row.id),
    [skillId],
  );
  assert.match(view.announcement ?? "", /guide unloaded\./);
  assert.match(view.announcement ?? "", /Still counting: guide\./);
  const stayingSection = findSectionByHeading(
    view,
    "Unloaded, but still counting",
  );
  assert.ok(stayingSection);
  assert.match(textContent(stayingSection), /500 tokens/);
});

test("refuses load-name collision that would unload an entire belt", async () => {
  const skillId = usageItemId({ kind: "skill", name: "notes" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "docs",
    name: "search",
  });
  const initialLoads = {
    "skill:notes": [skillMember("notes"), toolMember("docs", "search")],
    "tool:docs/search": [skillMember("other")],
  };
  const sim = createSimulation(initialLoads, [
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(800),
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "search",
      event: "loaded",
      text: "d".repeat(400),
    },
    {
      kind: "skill",
      name: "other",
      event: "loaded",
      text: "o".repeat(400),
    },
  ]);

  let unloadCalls = 0;
  const deps = createTranslatedUnloadDeps({
    readState: () => sim.readState(),
    readLoads: () => sim.readLoads(),
    async unload() {
      unloadCalls += 1;
      return { ok: true };
    },
  });

  const skillResult = translateUnloadItemId(
    skillId,
    sim.usageState,
    sim.sessionState.loads,
  );
  assert.equal(skillResult.ok, false);
  assert.equal(skillResult.reason, "load-name-collision");

  const toolResult = translateUnloadItemId(
    toolId,
    sim.usageState,
    sim.sessionState.loads,
  );
  assert.equal(toolResult.ok, false);
  assert.equal(toolResult.reason, "load-name-collision");

  const view = await handleUnload({ item: [skillId] }, deps);
  assert.equal(unloadCalls, 0);
  assert.deepEqual(sim.sessionState.loads, initialLoads);
  assert.match(view.announcement ?? "", /notes was not unloaded\./);
  assert.match(view.announcement ?? "", /same name/i);
});

test("refuses stale observations, unloaded items, missing server members, and ambiguous key collisions", async () => {
  const loadedSkillId = usageItemId({ kind: "skill", name: "live" });
  const unloadedSkillId = usageItemId({ kind: "skill", name: "retained" });
  const missingId = usageItemId({ kind: "skill", name: "gone" });
  const serverMissingId = usageItemId({ kind: "skill", name: "drifted" });

  const sim = createSimulation(
    {
      belt: [skillMember("live")],
    },
    [
      {
        kind: "skill",
        name: "live",
        event: "loaded",
        text: "l".repeat(400),
      },
      {
        kind: "skill",
        name: "retained",
        event: "loaded",
        text: "r".repeat(400),
      },
      {
        kind: "skill",
        name: "retained",
        event: "unloaded",
      },
      {
        kind: "skill",
        name: "drifted",
        event: "loaded",
        text: "d".repeat(400),
      },
    ],
  );

  // Missing from observed rows
  assert.deepEqual(
    translateUnloadItemId(missingId, sim.usageState, sim.sessionState.loads)
      .reason,
    "stale-observation",
  );

  // Present in observations, already unloaded
  assert.deepEqual(
    translateUnloadItemId(
      unloadedSkillId,
      sim.usageState,
      sim.sessionState.loads,
    ).reason,
    "not-loaded-observation",
  );

  // Loaded in observations, absent from current server loads
  assert.deepEqual(
    translateUnloadItemId(
      serverMissingId,
      sim.usageState,
      sim.sessionState.loads,
    ).reason,
    "not-loaded-server",
  );

  // Invalid id string
  assert.deepEqual(
    translateUnloadItemId("skill:live", sim.usageState, sim.sessionState.loads)
      .reason,
    "invalid-id",
  );

  // Tampered observed row id
  const tamperedState = {
    ...sim.usageState,
    items: [{ ...sim.usageState.items[0], id: "skill:tampered" }],
  };
  assert.deepEqual(
    translateUnloadItemId(loadedSkillId, tamperedState, sim.sessionState.loads)
      .reason,
    "stale-observation",
  );

  // Cross-pair itemKey collision: tool(a/b, c) and tool(a, b/c) both map to tool:a/b/c
  const ambiguousToolId = usageItemId({
    kind: "tool",
    serverId: "a/b",
    name: "c",
  });
  const collisionSim = createSimulation(
    {
      belt: [toolMember("a/b", "c"), toolMember("a", "b/c")],
    },
    [
      {
        kind: "tool",
        serverId: "a/b",
        name: "c",
        event: "loaded",
        text: "x".repeat(400),
      },
    ],
  );
  const ambiguousResult = translateUnloadItemId(
    ambiguousToolId,
    collisionSim.usageState,
    collisionSim.sessionState.loads,
  );
  assert.equal(ambiguousResult.ok, false);
  assert.equal(ambiguousResult.reason, "ambiguous-target");

  // handleUnload refuses drifted item with zero callback side effects
  let unloadCalls = 0;
  const view = await handleUnload(
    { item: [serverMissingId] },
    createTranslatedUnloadDeps({
      readState: () => sim.readState(),
      readLoads: () => sim.readLoads(),
      async unload() {
        unloadCalls += 1;
        return { ok: true };
      },
    }),
  );
  assert.equal(unloadCalls, 0);
  assert.match(view.announcement ?? "", /drifted was not unloaded\./);
});

test("same item in multiple belts translates unambiguously and removes from both belts via planUnload", async () => {
  const sharedId = usageItemId({
    kind: "tool",
    serverId: "docs",
    name: "lookup",
  });
  const sim = createSimulation(
    {
      beta: [toolMember("docs", "lookup"), skillMember("keep-b")],
      alpha: [toolMember("docs", "lookup"), skillMember("keep-a")],
    },
    [
      {
        kind: "tool",
        serverId: "docs",
        name: "lookup",
        event: "loaded",
        text: "d".repeat(800),
      },
      {
        kind: "skill",
        name: "keep-a",
        event: "loaded",
        text: "a".repeat(400),
      },
      {
        kind: "skill",
        name: "keep-b",
        event: "loaded",
        text: "b".repeat(400),
      },
    ],
  );

  const translated = translateUnloadItemId(
    sharedId,
    sim.usageState,
    sim.sessionState.loads,
  );
  assert.equal(translated.ok, true);
  assert.equal(translated.target, "tool:docs/lookup");
  assert.deepEqual(translated.loadNames, ["alpha", "beta"]);

  const view = await handleUnload(
    { item: [sharedId] },
    createTranslatedUnloadDeps({
      readState: () => sim.readState(),
      readLoads: () => sim.readLoads(),
      async unload(target) {
        sim.applyPlanUnload(target);
        sim.pushEvents({
          kind: "tool",
          serverId: "docs",
          name: "lookup",
          event: "unloaded",
          text: "",
          textMode: "current",
        });
        return { ok: true };
      },
    }),
  );

  assert.deepEqual(sim.sessionState.loads, {
    beta: [skillMember("keep-b")],
    alpha: [skillMember("keep-a")],
  });
  assert.match(view.announcement ?? "", /docs\/lookup unloaded\./);
});

test("failed unload operation leaves server loads untouched and rebuilds warning from fresh observations", async () => {
  const skillId = usageItemId({ kind: "skill", name: "writer" });
  const initialLoads = { writing: [skillMember("writer")] };
  const sim = createSimulation(initialLoads, [
    {
      kind: "skill",
      name: "writer",
      event: "loaded",
      text: "w".repeat(1_200),
    },
  ]);

  const returnedFailure = await handleUnload(
    { item: [skillId] },
    createTranslatedUnloadDeps({
      readState: () => sim.readState(),
      readLoads: () => sim.readLoads(),
      async unload(target) {
        assert.equal(target, "skill:writer");
        return { ok: false, message: "Server refused unload." };
      },
    }),
  );
  assert.deepEqual(sim.sessionState.loads, initialLoads);
  assert.match(
    returnedFailure.announcement ?? "",
    /writer was not unloaded\. Server refused unload\./,
  );
  assert.deepEqual(
    collectElements(
      findSectionByHeading(returnedFailure, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload writer"],
  );

  const thrownFailure = await handleUnload(
    { item: [skillId] },
    createTranslatedUnloadDeps({
      readState: () => sim.readState(),
      readLoads: () => sim.readLoads(),
      async unload(target) {
        assert.equal(target, "skill:writer");
        throw new Error("simulated failure");
      },
    }),
  );
  assert.deepEqual(sim.sessionState.loads, initialLoads);
  assert.match(
    thrownFailure.announcement ?? "",
    /writer: the unload request failed, so its outcome could not be confirmed/,
  );
  assert.deepEqual(
    collectElements(
      findSectionByHeading(thrownFailure, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload writer"],
  );
});
