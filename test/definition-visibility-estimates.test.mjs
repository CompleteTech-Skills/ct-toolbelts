import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function findItem(usage, kind, name, serverId) {
  const matches = usage.items.filter(
    (item) =>
      item.kind === kind &&
      item.name === name &&
      (kind === "skill"
        ? item.serverId === undefined
        : item.serverId === serverId),
  );
  assert.equal(matches.length, 1);
  return matches[0];
}

test("parallel ordinary and deferred histories match estimateItemSize and converge when equal definitions are shown", () => {
  const toolName = "lookup_entry";
  const serverA = "server-alpha";
  const serverB = "server-beta";
  const sharedDefinition =
    '{"name":"lookup_entry","description":"Find one record by key.","inputSchema":{"type":"object","properties":{"key":{"type":"string"}}}}';
  const serverBDefinition =
    '{"name":"lookup_entry","description":"Fetch a remote entry → summary.","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"full":{"type":"boolean"}}}}';
  const skillSummary = "lookup_entry: guide for checking entry keys";
  const skillInstructions = "\nCheck key format before looking up an entry.";

  const ordinaryEvents = [
    {
      kind: "tool",
      serverId: serverA,
      name: toolName,
      event: "loaded",
      text: sharedDefinition,
    },
    {
      kind: "tool",
      serverId: serverB,
      name: toolName,
      event: "loaded",
      text: serverBDefinition,
    },
    {
      kind: "skill",
      name: toolName,
      event: "loaded",
      text: skillSummary,
    },
  ];

  const deferredEvents = [
    {
      kind: "tool",
      serverId: serverA,
      name: toolName,
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: serverB,
      name: toolName,
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "skill",
      name: toolName,
      event: "loaded",
      text: skillSummary,
    },
  ];

  // Initial state: ordinary loading counts the shown definitions; deferred mode waits for lookup.
  const ordinaryInitial = contextUsage({ events: ordinaryEvents });
  const deferredInitial = contextUsage({ events: deferredEvents });

  assert.equal(ordinaryInitial.basis, "estimated");
  assert.equal(deferredInitial.basis, "estimated");
  assert.equal(ordinaryInitial.items.length, 3);
  assert.equal(deferredInitial.items.length, 3);

  const ordinaryAlphaInit = findItem(
    ordinaryInitial,
    "tool",
    toolName,
    serverA,
  );
  const ordinaryBetaInit = findItem(ordinaryInitial, "tool", toolName, serverB);
  const ordinarySkillInit = findItem(ordinaryInitial, "skill", toolName);

  assert.equal(ordinaryAlphaInit.loaded, true);
  assert.equal(ordinaryAlphaInit.inContext, true);
  assert.equal(ordinaryAlphaInit.definitionInContext, true);
  assert.equal(ordinaryAlphaInit.tokens, estimateItemSize(sharedDefinition));

  assert.equal(ordinaryBetaInit.loaded, true);
  assert.equal(ordinaryBetaInit.inContext, true);
  assert.equal(ordinaryBetaInit.definitionInContext, true);
  assert.equal(ordinaryBetaInit.tokens, estimateItemSize(serverBDefinition));

  assert.equal(ordinarySkillInit.loaded, true);
  assert.equal(ordinarySkillInit.inContext, true);
  assert.equal(ordinarySkillInit.tokens, estimateItemSize(skillSummary));

  const deferredAlphaInit = findItem(
    deferredInitial,
    "tool",
    toolName,
    serverA,
  );
  const deferredBetaInit = findItem(deferredInitial, "tool", toolName, serverB);
  const deferredSkillInit = findItem(deferredInitial, "skill", toolName);

  assert.equal(deferredAlphaInit.loaded, true);
  assert.equal(deferredAlphaInit.inContext, true);
  assert.equal(deferredAlphaInit.definitionInContext, false);
  assert.equal(deferredAlphaInit.tokens, 0);

  assert.equal(deferredBetaInit.loaded, true);
  assert.equal(deferredBetaInit.inContext, true);
  assert.equal(deferredBetaInit.definitionInContext, false);
  assert.equal(deferredBetaInit.tokens, 0);

  assert.equal(deferredSkillInit.loaded, true);
  assert.equal(deferredSkillInit.inContext, true);
  assert.equal(deferredSkillInit.tokens, estimateItemSize(skillSummary));

  // Repeated calls without definition text add no unseen definition cost in either history.
  for (let i = 0; i < 3; i += 1) {
    ordinaryEvents.push(
      { kind: "tool", serverId: serverA, name: toolName, event: "called" },
      { kind: "tool", serverId: serverB, name: toolName, event: "called" },
    );
    deferredEvents.push(
      { kind: "tool", serverId: serverA, name: toolName, event: "called" },
      { kind: "tool", serverId: serverB, name: toolName, event: "called" },
    );
  }

  const ordinaryAfterCalls = contextUsage({ events: ordinaryEvents });
  const deferredAfterCalls = contextUsage({ events: deferredEvents });

  assert.equal(ordinaryAfterCalls.basis, "estimated");
  assert.equal(deferredAfterCalls.basis, "estimated");
  assert.equal(
    findItem(ordinaryAfterCalls, "tool", toolName, serverA).tokens,
    estimateItemSize(sharedDefinition),
  );
  assert.equal(
    findItem(ordinaryAfterCalls, "tool", toolName, serverB).tokens,
    estimateItemSize(serverBDefinition),
  );
  assert.equal(
    findItem(deferredAfterCalls, "tool", toolName, serverA).tokens,
    0,
  );
  assert.equal(
    findItem(deferredAfterCalls, "tool", toolName, serverA).definitionInContext,
    false,
  );
  assert.equal(
    findItem(deferredAfterCalls, "tool", toolName, serverB).tokens,
    0,
  );
  assert.equal(
    findItem(deferredAfterCalls, "tool", toolName, serverB).definitionInContext,
    false,
  );
  assert.equal(
    findItem(ordinaryAfterCalls, "skill", toolName).tokens,
    estimateItemSize(skillSummary),
  );
  assert.equal(
    findItem(deferredAfterCalls, "skill", toolName).tokens,
    estimateItemSize(skillSummary),
  );

  // Later lookup on server A converges with the ordinary estimate without affecting server B or the skill.
  deferredEvents.push({
    kind: "tool",
    serverId: serverA,
    name: toolName,
    event: "definition-shown",
    text: sharedDefinition,
  });

  const deferredAfterAlphaLookup = contextUsage({ events: deferredEvents });
  assert.equal(deferredAfterAlphaLookup.basis, "estimated");

  const deferredAlphaShown = findItem(
    deferredAfterAlphaLookup,
    "tool",
    toolName,
    serverA,
  );
  assert.equal(deferredAlphaShown.loaded, true);
  assert.equal(deferredAlphaShown.inContext, true);
  assert.equal(deferredAlphaShown.definitionInContext, true);
  assert.equal(deferredAlphaShown.tokens, estimateItemSize(sharedDefinition));
  assert.equal(
    deferredAlphaShown.tokens,
    findItem(ordinaryAfterCalls, "tool", toolName, serverA).tokens,
  );

  assert.equal(
    findItem(deferredAfterAlphaLookup, "tool", toolName, serverB).tokens,
    0,
  );
  assert.equal(
    findItem(deferredAfterAlphaLookup, "tool", toolName, serverB)
      .definitionInContext,
    false,
  );
  assert.equal(
    findItem(deferredAfterAlphaLookup, "skill", toolName).tokens,
    estimateItemSize(skillSummary),
  );

  // Reading full instructions for the same-name skill updates only the skill item.
  ordinaryEvents.push({
    kind: "skill",
    name: toolName,
    event: "instructions-read",
    text: skillInstructions,
    textMode: "additional",
  });
  deferredEvents.push({
    kind: "skill",
    name: toolName,
    event: "instructions-read",
    text: skillInstructions,
    textMode: "additional",
  });

  // Repeating the same lookup and looking up server B converges both servers to their matching ordinary estimates.
  deferredEvents.push(
    {
      kind: "tool",
      serverId: serverA,
      name: toolName,
      event: "definition-shown",
      text: sharedDefinition,
    },
    {
      kind: "tool",
      serverId: serverB,
      name: toolName,
      event: "definition-shown",
      text: serverBDefinition,
    },
  );

  const ordinaryAfterSkill = contextUsage({ events: ordinaryEvents });
  const deferredConverged = contextUsage({ events: deferredEvents });

  assert.equal(ordinaryAfterSkill.basis, "estimated");
  assert.equal(deferredConverged.basis, "estimated");
  assert.equal(
    findItem(deferredConverged, "tool", toolName, serverA).tokens,
    findItem(ordinaryAfterSkill, "tool", toolName, serverA).tokens,
  );
  assert.equal(
    findItem(deferredConverged, "tool", toolName, serverB).tokens,
    findItem(ordinaryAfterSkill, "tool", toolName, serverB).tokens,
  );
  assert.equal(
    findItem(ordinaryAfterSkill, "skill", toolName).tokens,
    estimateItemSize(skillSummary + skillInstructions),
  );
  assert.equal(
    findItem(deferredConverged, "skill", toolName).tokens,
    estimateItemSize(skillSummary + skillInstructions),
  );

  // Unloading without clearing retains previously shown definition text in both histories.
  ordinaryEvents.push({
    kind: "tool",
    serverId: serverA,
    name: toolName,
    event: "unloaded",
  });
  deferredEvents.push({
    kind: "tool",
    serverId: serverA,
    name: toolName,
    event: "unloaded",
  });

  const ordinaryUnloaded = contextUsage({ events: ordinaryEvents });
  const deferredUnloaded = contextUsage({ events: deferredEvents });

  for (const usage of [ordinaryUnloaded, deferredUnloaded]) {
    assert.equal(usage.basis, "estimated");
    assert.equal(usage.items.length, 3);

    const alpha = findItem(usage, "tool", toolName, serverA);
    assert.equal(alpha.loaded, false);
    assert.equal(alpha.inContext, true);
    assert.equal(alpha.definitionInContext, true);
    assert.equal(alpha.tokens, estimateItemSize(sharedDefinition));

    const beta = findItem(usage, "tool", toolName, serverB);
    assert.equal(beta.loaded, true);
    assert.equal(beta.inContext, true);
    assert.equal(beta.definitionInContext, true);
    assert.equal(beta.tokens, estimateItemSize(serverBDefinition));

    const skill = findItem(usage, "skill", toolName);
    assert.equal(skill.loaded, true);
    assert.equal(skill.inContext, true);
    assert.equal(
      skill.tokens,
      estimateItemSize(skillSummary + skillInstructions),
    );
  }
});

test("repeated calls before any load or lookup add no unseen definition cost", () => {
  const toolName = "shared_tool";
  const serverId = "server-one";
  const definition =
    '{"name":"shared_tool","description":"Synthetic tool definition."}';

  const events = [
    { kind: "tool", serverId, name: toolName, event: "called" },
    { kind: "tool", serverId, name: toolName, event: "called" },
  ];
  const beforeLookup = contextUsage({ events });
  assert.equal(beforeLookup.basis, "estimated");
  assert.deepEqual(beforeLookup.items, [
    {
      kind: "tool",
      serverId,
      name: toolName,
      tokens: 0,
      loaded: false,
      resident: false,
      inContext: false,
      definitionInContext: false,
      charactersUntilNextToken: null,
      trailingCharactersToRemoveForOneToken: null,
    },
  ]);

  events.push(
    {
      kind: "tool",
      serverId,
      name: toolName,
      event: "definition-shown",
      text: definition,
    },
    { kind: "tool", serverId, name: toolName, event: "unloaded" },
  );
  const afterUnload = contextUsage({ events });
  assert.equal(afterUnload.basis, "estimated");
  assert.deepEqual(afterUnload.items, [
    {
      kind: "tool",
      serverId,
      name: toolName,
      tokens: estimateItemSize(definition),
      loaded: false,
      resident: false,
      inContext: true,
      definitionInContext: true,
      charactersUntilNextToken: 4 - (([...definition].length - 1) % 4),
      trailingCharactersToRemoveForOneToken:
        (([...definition].length - 1) % 4) + 1,
    },
  ]);
});
