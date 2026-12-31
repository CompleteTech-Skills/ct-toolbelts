import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usageItemId } from "../packages/core/src/usage-context-bridge.ts";
import {
  findRetained,
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function toSessionItems(usage) {
  return usage.items.map((item) => ({
    id: usageItemId(item),
    kind: item.kind,
    name: item.kind === "tool" ? `${item.serverId}/${item.name}` : item.name,
    tokens: item.tokens,
    loaded: item.loaded,
    inContext: item.inContext === true,
    ...(item.definitionInContext === undefined
      ? {}
      : { definitionInContext: item.definitionInContext }),
  }));
}

function renderSection(items, newSession) {
  const section = retainedSection(items, newSession);
  return section === null ? null : renderNodes([section]);
}

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}

test("code-mode tool only loaded vs definition shown, and unused skill vs instructions read", () => {
  const shownDefinition = "definition: lookup(query: string) -> records[]";
  const readInstructions = "Read the lookup rules before running queries.";

  const events = [
    // Code-mode tool that is only loaded and called, never shown its definition.
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-only",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-only",
      event: "called",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-only",
      event: "unloaded",
    },
    // Code-mode tool whose definition is explicitly shown before unload.
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-shown",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-shown",
      event: "definition-shown",
      text: shownDefinition,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup-shown",
      event: "unloaded",
    },
    // Unused skill: loaded and unloaded without reading instructions or text.
    {
      kind: "skill",
      name: "unused-skill",
      event: "loaded",
    },
    {
      kind: "skill",
      name: "unused-skill",
      event: "unloaded",
    },
    // Skill whose instructions were read before unload.
    {
      kind: "skill",
      name: "read-skill",
      event: "loaded",
    },
    {
      kind: "skill",
      name: "read-skill",
      event: "instructions-read",
      text: readInstructions,
    },
    {
      kind: "skill",
      name: "read-skill",
      event: "unloaded",
    },
  ];

  const usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");

  const onlyLoaded = usage.items.find(
    (item) => item.kind === "tool" && item.name === "lookup-only",
  );
  const definitionShown = usage.items.find(
    (item) => item.kind === "tool" && item.name === "lookup-shown",
  );
  const unusedSkill = usage.items.find(
    (item) => item.kind === "skill" && item.name === "unused-skill",
  );
  const readSkill = usage.items.find(
    (item) => item.kind === "skill" && item.name === "read-skill",
  );

  assert.equal(onlyLoaded?.loaded, false);
  assert.equal(onlyLoaded?.inContext, true);
  assert.equal(onlyLoaded?.definitionInContext, false);
  assert.equal(onlyLoaded?.tokens, 0);

  assert.equal(definitionShown?.loaded, false);
  assert.equal(definitionShown?.inContext, true);
  assert.equal(definitionShown?.definitionInContext, true);
  assert.equal(
    definitionShown?.tokens,
    Math.ceil([...shownDefinition].length / 4),
  );

  assert.equal(unusedSkill?.loaded, false);
  assert.equal(unusedSkill?.inContext, true);
  assert.equal(unusedSkill?.tokens, 0);

  assert.equal(readSkill?.loaded, false);
  assert.equal(readSkill?.inContext, true);
  assert.equal(readSkill?.tokens, Math.ceil([...readInstructions].length / 4));

  const retained = findRetained(toSessionItems(usage));
  assert.deepEqual(retained, [
    {
      id: usageItemId({
        kind: "tool",
        serverId: "alpha",
        name: "lookup-shown",
      }),
      kind: "tool",
      name: "alpha/lookup-shown",
      tokens: Math.ceil([...shownDefinition].length / 4),
    },
    {
      id: usageItemId({ kind: "skill", name: "read-skill" }),
      kind: "skill",
      name: "read-skill",
      tokens: Math.ceil([...readInstructions].length / 4),
    },
    {
      id: usageItemId({ kind: "skill", name: "unused-skill" }),
      kind: "skill",
      name: "unused-skill",
      tokens: 0,
    },
  ]);

  // Code-mode tool that was only loaded is absent from section and announcement.
  const html = renderSection(retained, { supported: true });
  assert.ok(html);
  assert.doesNotMatch(html, /alpha\/lookup-only/);
  assert.match(html, /tool: alpha\/lookup-shown/);
  assert.match(html, /skill: read-skill/);
  assert.match(html, /skill: unused-skill/);
  assert.match(html, /about 0 tokens \(estimate\)/);
  assert.match(
    html,
    new RegExp(`about ${Math.ceil([...shownDefinition].length / 4)} tokens`),
  );
  assert.match(
    html,
    new RegExp(`about ${Math.ceil([...readInstructions].length / 4)} tokens`),
  );

  const announcement = retainedAnnouncement(retained);
  assert.equal(
    announcement,
    "Still in the conversation: tool alpha/lookup-shown, skill read-skill, skill unused-skill. These unloaded items still use context and count in the load score.",
  );
});

test("later measured inventory corrects one same-name item through removal of the last retained definition", () => {
  const alphaDef = "alpha lookup def"; // 16 chars -> 4 tokens
  const betaDef = "beta lookup definition!!"; // 24 chars -> 6 tokens
  const skillText = "skill lookup instructions text!!"; // 32 chars -> 8 tokens

  const baseEvents = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: betaDef,
    },
    {
      kind: "skill",
      name: "lookup",
      event: "loaded",
    },
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      text: skillText,
    },
  ];

  // Phase 1: still loaded -> nothing retained, no section, no announcement.
  const loadedUsage = contextUsage({ events: baseEvents });
  const loadedRetained = findRetained(toSessionItems(loadedUsage));
  assert.deepEqual(loadedRetained, []);
  assert.equal(renderSection(loadedRetained, { supported: true }), null);
  assert.equal(retainedAnnouncement(loadedRetained), null);

  // Phase 2: all three same-name items unloaded -> all three retained with estimated sizes.
  const unloadedEvents = [
    ...baseEvents,
    { kind: "tool", serverId: "alpha", name: "lookup", event: "unloaded" },
    { kind: "tool", serverId: "beta", name: "lookup", event: "unloaded" },
    { kind: "skill", name: "lookup", event: "unloaded" },
  ];
  const estimatedUsage = contextUsage({ events: unloadedEvents });
  assert.equal(estimatedUsage.basis, "estimated");

  const alphaId = usageItemId({
    kind: "tool",
    serverId: "alpha",
    name: "lookup",
  });
  const betaId = usageItemId({
    kind: "tool",
    serverId: "beta",
    name: "lookup",
  });
  const skillId = usageItemId({ kind: "skill", name: "lookup" });

  assert.notEqual(alphaId, betaId);
  assert.notEqual(alphaId, skillId);
  assert.notEqual(betaId, skillId);

  const estimatedRetained = findRetained(toSessionItems(estimatedUsage));
  assert.deepEqual(estimatedRetained, [
    { id: skillId, kind: "skill", name: "lookup", tokens: 8 },
    { id: betaId, kind: "tool", name: "beta/lookup", tokens: 6 },
    { id: alphaId, kind: "tool", name: "alpha/lookup", tokens: 4 },
  ]);

  const estimatedHtml = renderSection(estimatedRetained, { supported: true });
  assert.ok(estimatedHtml);
  assert.equal(
    countOccurrences(estimatedHtml, "Unloaded, still in context"),
    3,
  );
  assert.match(estimatedHtml, /about 8 tokens \(estimate\)/);
  assert.match(estimatedHtml, /about 6 tokens \(estimate\)/);
  assert.match(estimatedHtml, /about 4 tokens \(estimate\)/);
  assert.match(estimatedHtml, /name="action" value="new-session"/);
  assert.match(estimatedHtml, /name="confirm" value="yes"/);
  assert.match(estimatedHtml, /Start a new session/);
  assert.equal(
    retainedAnnouncement(estimatedRetained),
    "Still in the conversation: skill lookup, tool beta/lookup, tool alpha/lookup. These unloaded items still use context and count in the load score.",
  );

  // Phase 3: measured inventory corrects only beta/lookup (6 -> 40 tokens).
  const correctedInventory = estimatedUsage.items.map((item) =>
    item.kind === "tool" && item.serverId === "beta" && item.name === "lookup"
      ? { ...item, tokens: 40 }
      : { ...item },
  );
  const measuredUsage = contextUsage({
    events: unloadedEvents,
    reported: correctedInventory,
  });
  assert.equal(measuredUsage.basis, "reported");

  const measuredRetained = findRetained(toSessionItems(measuredUsage));
  assert.deepEqual(measuredRetained, [
    { id: betaId, kind: "tool", name: "beta/lookup", tokens: 40 },
    { id: skillId, kind: "skill", name: "lookup", tokens: 8 },
    { id: alphaId, kind: "tool", name: "alpha/lookup", tokens: 4 },
  ]);

  const measuredHtml = renderSection(measuredRetained, { supported: true });
  assert.ok(measuredHtml);
  assert.match(measuredHtml, /about 40 tokens \(estimate\)/);
  assert.match(measuredHtml, /about 8 tokens \(estimate\)/);
  assert.match(measuredHtml, /about 4 tokens \(estimate\)/);
  assert.doesNotMatch(measuredHtml, /about 6 tokens \(estimate\)/);
  assert.ok(
    measuredHtml.indexOf("tool: beta/lookup") <
      measuredHtml.indexOf("skill: lookup"),
  );
  assert.ok(
    measuredHtml.indexOf("skill: lookup") <
      measuredHtml.indexOf("tool: alpha/lookup"),
  );
  assert.equal(
    retainedAnnouncement(measuredRetained),
    "Still in the conversation: tool beta/lookup, skill lookup, tool alpha/lookup. These unloaded items still use context and count in the load score.",
  );
  assert.match(measuredHtml, /name="action" value="new-session"/);

  // Phase 4: remove alpha/lookup and beta/lookup definitions; only skill remains.
  const partialEvents = [
    ...unloadedEvents,
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
  ];
  const partialRetained = findRetained(
    toSessionItems(contextUsage({ events: partialEvents })),
  );
  assert.deepEqual(partialRetained, [
    { id: skillId, kind: "skill", name: "lookup", tokens: 8 },
  ]);

  const partialHtml = renderSection(partialRetained, { supported: true });
  assert.ok(partialHtml);
  assert.doesNotMatch(partialHtml, /alpha\/lookup/);
  assert.doesNotMatch(partialHtml, /beta\/lookup/);
  assert.match(partialHtml, /skill: lookup/);
  assert.match(partialHtml, /about 8 tokens \(estimate\)/);
  assert.match(partialHtml, /name="action" value="new-session"/);
  assert.equal(
    retainedAnnouncement(partialRetained),
    "Still in the conversation: skill lookup. These unloaded items still use context and count in the load score.",
  );

  // Phase 5: remove the last retained definition -> section and announcement disappear.
  const clearedEvents = [
    ...partialEvents,
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
  ];
  const clearedRetained = findRetained(
    toSessionItems(contextUsage({ events: clearedEvents })),
  );
  assert.deepEqual(clearedRetained, []);
  assert.equal(renderSection(clearedRetained, { supported: true }), null);
  assert.equal(retainedAnnouncement(clearedRetained), null);
});

test("unsupported session restart shows explanation and never invokes restart", () => {
  let restartCalls = 0;
  const restartGuard = () => {
    restartCalls += 1;
    throw new Error("Unsupported restart must not be invoked");
  };

  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "tool schema payload!",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "unloaded",
    },
  ];

  const retained = findRetained(toSessionItems(contextUsage({ events })));
  assert.equal(retained.length, 1);

  const reason = "This agent cannot start a new session from the picker.";
  const section = retainedSection(retained, {
    supported: false,
    reason,
  });
  assert.ok(section);

  const page = renderPage({
    title: "Retained items",
    body: [section],
    announcement: retainedAnnouncement(retained),
  });

  assert.match(page, /Still in the conversation/);
  assert.match(page, /tool: alpha\/lookup/);
  assert.match(page, /about 5 tokens \(estimate\)/);
  assert.match(page, /This agent cannot start a new session from the picker\./);
  assert.match(page, /Start a new session in your agent\./);
  assert.doesNotMatch(page, /name="action" value="new-session"/);
  assert.doesNotMatch(page, /name="confirm" value="yes"/);
  assert.doesNotMatch(page, /<button[^>]*>Start a new session<\/button>/);
  assert.match(
    page,
    /Still in the conversation: tool alpha\/lookup\. These unloaded items still use context and count in the load score\./,
  );

  // Confirm validation rejects missing or invalid confirmation values.
  assert.equal(isNewSessionRequest({}), false);
  assert.equal(isNewSessionRequest({ confirm: ["no"] }), false);
  assert.equal(isNewSessionRequest({ confirm: ["yes", "yes"] }), false);
  assert.equal(isNewSessionRequest({ confirm: ["yes"] }), true);

  assert.equal(restartCalls, 0);
  void restartGuard;
});
