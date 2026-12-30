import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

const callableKeys = (loads) =>
  [
    ...new Set(
      Object.values(loads).flatMap((items) =>
        items.map((item) => itemKey(item)),
      ),
    ),
  ].sort();

const retainedKeys = (inContext) => Object.keys(inContext).sort();

const byKey = (entries) =>
  [...entries].sort((a, b) =>
    a.kind === b.kind
      ? a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0
      : a.kind < b.kind
        ? -1
        : 1,
  );

function buildFixture({ includeIndividualOwners }) {
  const sharedSkill = skill("notes", "skill notes");
  const sharedTool = tool("docs", "search", "tool docs/search");
  const beltShared = skill("belt-shared", "skill belt-shared");
  const alphaOnly = skill("alpha-only", "skill alpha-only");
  const betaOnly = tool("git", "status", "tool git/status");

  const loads = {
    ...(includeIndividualOwners
      ? {
          notes: [sharedSkill],
          "docs/search": [sharedTool],
        }
      : {}),
    "belt-alpha": [sharedSkill, sharedTool, beltShared, alphaOnly],
    "belt-beta": [sharedSkill, sharedTool, beltShared, betaOnly],
  };

  const inContext = {
    [itemKey(sharedSkill)]: contextEntry(sharedSkill, 40),
    [itemKey(sharedTool)]: contextEntry(sharedTool, 25),
    [itemKey(beltShared)]: contextEntry(beltShared, 30),
    [itemKey(alphaOnly)]: contextEntry(alphaOnly, 15),
    [itemKey(betaOnly)]: contextEntry(betaOnly, 10),
  };

  return {
    items: { sharedSkill, sharedTool, beltShared, alphaOnly, betaOnly },
    state: { loads, inContext },
  };
}

test("separate skill and tool owners survive unloading overlapping belts until explicit final unload", () => {
  const { items, state } = buildFixture({ includeIndividualOwners: true });
  const { sharedSkill, sharedTool, beltShared, alphaOnly, betaOnly } = items;
  const originalSnapshot = structuredClone(state);
  const expectedRetained = retainedKeys(state.inContext);

  assert.deepEqual(callableKeys(state.loads), [
    "skill:alpha-only",
    "skill:belt-shared",
    "skill:notes",
    "tool:docs/search",
    "tool:git/status",
  ]);

  // Step 1: Remove belt-alpha; belt-beta and individual loads still own shared members.
  const plan1 = planUnload(state, "belt-alpha");
  assert.deepEqual(plan1.loads, {
    notes: [sharedSkill],
    "docs/search": [sharedTool],
    "belt-beta": [sharedSkill, sharedTool, beltShared, betaOnly],
  });
  assert.deepEqual(plan1.removed, [alphaOnly]);
  assert.deepEqual(plan1.sharedKept, ["belt-shared", "docs/search", "notes"]);
  assert.deepEqual(plan1.stillLoaded, [
    "belt-shared",
    "docs/search",
    "git/status",
    "notes",
  ]);
  assert.deepEqual(plan1.staysInContext, [contextEntry(alphaOnly, 15)]);
  assert.deepEqual(plan1.earlierInContext, []);
  assert.match(plan1.message, /Unloaded belt-alpha/);
  assert.match(
    plan1.message,
    /Kept shared items still used by another load: belt-shared, docs\/search, notes/,
  );
  assert.match(
    plan1.message,
    /Still loaded: belt-shared, docs\/search, git\/status, notes/,
  );
  assert.match(plan1.message, /alpha-only \(15 tokens\)/);
  assert.match(plan1.message, /Start a new session to clear it/);

  const after1 = { loads: plan1.loads, inContext: state.inContext };
  assert.deepEqual(callableKeys(after1.loads), [
    "skill:belt-shared",
    "skill:notes",
    "tool:docs/search",
    "tool:git/status",
  ]);
  assert.deepEqual(retainedKeys(after1.inContext), expectedRetained);

  // Step 2: Remove belt-beta (last belt); separate loads still own notes and docs/search.
  const plan2 = planUnload(after1, "belt-beta");
  assert.deepEqual(plan2.loads, {
    notes: [sharedSkill],
    "docs/search": [sharedTool],
  });
  assert.deepEqual(plan2.removed, [beltShared, betaOnly]);
  assert.deepEqual(plan2.sharedKept, ["docs/search", "notes"]);
  assert.deepEqual(plan2.stillLoaded, ["docs/search", "notes"]);
  assert.deepEqual(plan2.staysInContext, [
    contextEntry(beltShared, 30),
    contextEntry(betaOnly, 10),
  ]);
  assert.deepEqual(plan2.earlierInContext, [contextEntry(alphaOnly, 15)]);
  assert.match(plan2.message, /Unloaded belt-beta/);
  assert.match(
    plan2.message,
    /Kept shared items still used by another load: docs\/search, notes/,
  );
  assert.match(plan2.message, /Still loaded: docs\/search, notes/);
  assert.match(plan2.message, /belt-shared \(30 tokens\)/);
  assert.match(plan2.message, /git\/status \(10 tokens\)/);
  assert.match(
    plan2.message,
    /Earlier items still in the conversation: alpha-only \(15 tokens\)/,
  );

  const after2 = { loads: plan2.loads, inContext: after1.inContext };
  assert.deepEqual(callableKeys(after2.loads), [
    "skill:notes",
    "tool:docs/search",
  ]);
  assert.deepEqual(retainedKeys(after2.inContext), expectedRetained);

  // Step 3: Explicit final unload removes the remaining individual owners.
  const plan3 = planUnload(after2);
  assert.deepEqual(plan3.loads, {});
  assert.deepEqual(plan3.removed, [sharedSkill, sharedTool]);
  assert.deepEqual(plan3.sharedKept, []);
  assert.deepEqual(plan3.stillLoaded, []);
  assert.deepEqual(plan3.staysInContext, [
    contextEntry(sharedSkill, 40),
    contextEntry(sharedTool, 25),
  ]);
  assert.deepEqual(
    byKey(plan3.earlierInContext),
    byKey([
      contextEntry(alphaOnly, 15),
      contextEntry(beltShared, 30),
      contextEntry(betaOnly, 10),
    ]),
  );
  assert.match(plan3.message, /Unloaded all loads \(docs\/search, notes\)/);
  assert.match(plan3.message, /notes \(40 tokens\)/);
  assert.match(plan3.message, /docs\/search \(25 tokens\)/);
  assert.match(plan3.message, /Earlier items still in the conversation:/);
  assert.match(plan3.message, /Start a new session to clear it/);
  assert.doesNotMatch(plan3.message, /Still loaded:/);
  assert.doesNotMatch(plan3.message, /Kept shared items/);

  const after3 = { loads: plan3.loads, inContext: after2.inContext };
  assert.deepEqual(callableKeys(after3.loads), []);
  assert.deepEqual(retainedKeys(after3.inContext), expectedRetained);

  // Purity: original state was never mutated.
  assert.deepEqual(state, originalSnapshot);
});

test("control without individual loads drops shared members when the last belt disappears", () => {
  const owned = buildFixture({ includeIndividualOwners: true });
  const control = buildFixture({ includeIndividualOwners: false });
  const { sharedSkill, sharedTool, beltShared, alphaOnly, betaOnly } =
    control.items;
  const expectedRetained = retainedKeys(control.state.inContext);

  // Step 1: With belt-beta still loaded, both cases behave the same on belt-alpha removal.
  const ownedStep1 = planUnload(owned.state, "belt-alpha");
  const controlStep1 = planUnload(control.state, "belt-alpha");
  assert.deepEqual(controlStep1.removed, ownedStep1.removed);
  assert.deepEqual(controlStep1.sharedKept, ownedStep1.sharedKept);
  assert.deepEqual(controlStep1.stillLoaded, ownedStep1.stillLoaded);
  assert.deepEqual(controlStep1.staysInContext, ownedStep1.staysInContext);
  assert.deepEqual(controlStep1.loads, {
    "belt-beta": [sharedSkill, sharedTool, beltShared, betaOnly],
  });

  // Step 2: Removing belt-beta diverges because control has no individual owners.
  const ownedAfter1 = {
    loads: ownedStep1.loads,
    inContext: owned.state.inContext,
  };
  const controlAfter1 = {
    loads: controlStep1.loads,
    inContext: control.state.inContext,
  };

  const ownedStep2 = planUnload(ownedAfter1, "belt-beta");
  const controlStep2 = planUnload(controlAfter1, "belt-beta");

  assert.deepEqual(controlStep2.loads, {});
  assert.deepEqual(controlStep2.removed, [
    sharedSkill,
    sharedTool,
    beltShared,
    betaOnly,
  ]);
  assert.deepEqual(controlStep2.sharedKept, []);
  assert.deepEqual(controlStep2.stillLoaded, []);
  assert.deepEqual(controlStep2.staysInContext, [
    contextEntry(sharedSkill, 40),
    contextEntry(sharedTool, 25),
    contextEntry(beltShared, 30),
    contextEntry(betaOnly, 10),
  ]);
  assert.deepEqual(controlStep2.earlierInContext, [
    contextEntry(alphaOnly, 15),
  ]);
  assert.doesNotMatch(controlStep2.message, /Still loaded:/);
  assert.doesNotMatch(controlStep2.message, /Kept shared items/);

  // Callable membership diverges while retained context text stays identical.
  assert.deepEqual(callableKeys(ownedStep2.loads), [
    "skill:notes",
    "tool:docs/search",
  ]);
  assert.deepEqual(callableKeys(controlStep2.loads), []);
  assert.deepEqual(retainedKeys(ownedAfter1.inContext), expectedRetained);
  assert.deepEqual(retainedKeys(controlAfter1.inContext), expectedRetained);
});

test("explicit named unloads of individual owners remove each one independently after belts are gone", () => {
  const { items, state } = buildFixture({ includeIndividualOwners: true });
  const { sharedSkill, sharedTool, beltShared, alphaOnly, betaOnly } = items;

  const afterAlpha = {
    loads: planUnload(state, "belt-alpha").loads,
    inContext: state.inContext,
  };
  const afterBeta = {
    loads: planUnload(afterAlpha, "belt-beta").loads,
    inContext: afterAlpha.inContext,
  };

  // Unload the individual skill first; the tool stays callable.
  const unloadSkill = planUnload(afterBeta, "notes");
  assert.deepEqual(unloadSkill.loads, { "docs/search": [sharedTool] });
  assert.deepEqual(unloadSkill.removed, [sharedSkill]);
  assert.deepEqual(unloadSkill.sharedKept, []);
  assert.deepEqual(unloadSkill.stillLoaded, ["docs/search"]);
  assert.deepEqual(unloadSkill.staysInContext, [contextEntry(sharedSkill, 40)]);
  assert.deepEqual(
    byKey(unloadSkill.earlierInContext),
    byKey([
      contextEntry(alphaOnly, 15),
      contextEntry(beltShared, 30),
      contextEntry(betaOnly, 10),
    ]),
  );
  assert.deepEqual(callableKeys(unloadSkill.loads), ["tool:docs/search"]);

  // Unload the individual tool last; callable membership becomes empty while retained text stays.
  const afterSkill = {
    loads: unloadSkill.loads,
    inContext: afterBeta.inContext,
  };
  const unloadTool = planUnload(afterSkill, "docs/search");
  assert.deepEqual(unloadTool.loads, {});
  assert.deepEqual(unloadTool.removed, [sharedTool]);
  assert.deepEqual(unloadTool.sharedKept, []);
  assert.deepEqual(unloadTool.stillLoaded, []);
  assert.deepEqual(unloadTool.staysInContext, [contextEntry(sharedTool, 25)]);
  assert.deepEqual(
    byKey(unloadTool.earlierInContext),
    byKey([
      contextEntry(alphaOnly, 15),
      contextEntry(beltShared, 30),
      contextEntry(sharedSkill, 40),
      contextEntry(betaOnly, 10),
    ]),
  );
  assert.deepEqual(callableKeys(unloadTool.loads), []);
  assert.deepEqual(
    retainedKeys(afterSkill.inContext),
    retainedKeys(state.inContext),
  );
});

test("retained text stays separate from callable membership for unused and earlier items", () => {
  const sharedSkill = skill("notes", "skill notes");
  const unusedBeltTool = tool("calc", "add", "tool calc/add");
  const earlierSkill = skill("legacy", "skill legacy");

  const state = {
    loads: {
      notes: [sharedSkill],
      "belt-a": [sharedSkill, unusedBeltTool],
    },
    inContext: {
      [itemKey(sharedSkill)]: contextEntry(sharedSkill, 20),
      [itemKey(earlierSkill)]: contextEntry(earlierSkill, 12),
    },
  };

  const planBelt = planUnload(state, "belt-a");
  assert.deepEqual(planBelt.loads, { notes: [sharedSkill] });
  assert.deepEqual(planBelt.removed, [unusedBeltTool]);
  assert.deepEqual(planBelt.sharedKept, ["notes"]);
  assert.deepEqual(planBelt.stillLoaded, ["notes"]);
  assert.deepEqual(planBelt.staysInContext, []);
  assert.deepEqual(planBelt.earlierInContext, [contextEntry(earlierSkill, 12)]);
  assert.deepEqual(callableKeys(planBelt.loads), ["skill:notes"]);
  assert.deepEqual(retainedKeys(state.inContext), [
    "skill:legacy",
    "skill:notes",
  ]);
  assert.match(
    planBelt.message,
    /Earlier items still in the conversation: legacy \(12 tokens\)/,
  );
  assert.match(
    planBelt.message,
    /They keep counting in the load score until a new session\. Start a new session to clear it\./,
  );

  const afterBelt = { loads: planBelt.loads, inContext: state.inContext };
  const planNotes = planUnload(afterBelt, "notes");
  assert.deepEqual(planNotes.loads, {});
  assert.deepEqual(planNotes.removed, [sharedSkill]);
  assert.deepEqual(planNotes.staysInContext, [contextEntry(sharedSkill, 20)]);
  assert.deepEqual(planNotes.earlierInContext, [
    contextEntry(earlierSkill, 12),
  ]);
  assert.deepEqual(callableKeys(planNotes.loads), []);
  assert.deepEqual(retainedKeys(afterBelt.inContext), [
    "skill:legacy",
    "skill:notes",
  ]);
});

test("removing the individual owner while a belt remains keeps the member until the belt is removed", () => {
  const sharedSkill = skill("notes", "skill notes");
  const alphaOnly = skill("alpha-only", "skill alpha-only");
  const state = {
    loads: {
      notes: [sharedSkill],
      "belt-alpha": [sharedSkill, alphaOnly],
    },
    inContext: {
      [itemKey(sharedSkill)]: contextEntry(sharedSkill, 40),
      [itemKey(alphaOnly)]: contextEntry(alphaOnly, 15),
    },
  };

  const dropOwner = planUnload(state, "notes");
  assert.deepEqual(dropOwner.loads, {
    "belt-alpha": [sharedSkill, alphaOnly],
  });
  assert.deepEqual(dropOwner.removed, []);
  assert.deepEqual(dropOwner.sharedKept, ["notes"]);
  assert.deepEqual(dropOwner.stillLoaded, ["alpha-only", "notes"]);
  assert.deepEqual(dropOwner.staysInContext, []);
  assert.deepEqual(callableKeys(dropOwner.loads), [
    "skill:alpha-only",
    "skill:notes",
  ]);

  const afterOwner = { loads: dropOwner.loads, inContext: state.inContext };
  const dropBelt = planUnload(afterOwner, "belt-alpha");
  assert.deepEqual(dropBelt.loads, {});
  assert.deepEqual(dropBelt.removed, [sharedSkill, alphaOnly]);
  assert.deepEqual(dropBelt.sharedKept, []);
  assert.deepEqual(dropBelt.stillLoaded, []);
  assert.deepEqual(dropBelt.staysInContext, [
    contextEntry(sharedSkill, 40),
    contextEntry(alphaOnly, 15),
  ]);
  assert.deepEqual(callableKeys(dropBelt.loads), []);
  assert.deepEqual(retainedKeys(afterOwner.inContext), [
    "skill:alpha-only",
    "skill:notes",
  ]);
});

test("refused unload of an unknown belt leaves ownership and retained text unchanged", () => {
  const { state } = buildFixture({ includeIndividualOwners: true });
  const snapshot = structuredClone(state);

  assert.throws(
    () => planUnload(state, "belt-missing"),
    (error) => {
      assert.match(error.message, /^belt-missing is not loaded/);
      assert.match(error.message, /belt-alpha/);
      assert.match(error.message, /belt-beta/);
      assert.match(error.message, /notes/);
      assert.match(error.message, /docs\/search/);
      return true;
    },
  );

  assert.deepEqual(state, snapshot);
});
