import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;

function startMeasure(totalWindow = TOTAL_WINDOW) {
  return {
    phase: "start",
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  };
}

function decodeHtml(value) {
  return value.replace(
    /&(#39|quot|gt|lt|amp);/g,
    (_, entity) =>
      ({
        amp: "&",
        lt: "<",
        gt: ">",
        quot: '"',
        "#39": "'",
      })[entity],
  );
}

/**
 * Extract rendered unload forms in exact DOM order from full HTML output.
 */
function parseUnloadForms(html) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const inputs = [];
    for (const input of inner.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = input[1];
      const nameMatch = attrs.match(/\bname="([^"]*)"/);
      const valueMatch = attrs.match(/\bvalue="([^"]*)"/);
      if (nameMatch && valueMatch) {
        inputs.push([decodeHtml(nameMatch[1]), decodeHtml(valueMatch[1])]);
      }
    }
    const action = inputs.find(([name]) => name === "action")?.[1];
    if (action !== "unload") continue;
    const itemValues = inputs
      .filter(([name]) => name === "item")
      .map(([, value]) => value);
    const buttonMatch = inner.match(/<button\b[^>]*>([\s\S]*?)<\/button>/);
    const buttonText = buttonMatch ? decodeHtml(buttonMatch[1]) : "";
    forms.push({
      buttonText,
      actionValues: {
        action: [action],
        item: itemValues,
      },
    });
  }
  return forms;
}

/**
 * Extract rendered list-item text lines from a section identified by its <h2>.
 */
function parseSectionItems(html, heading) {
  const sectionPattern = /<section\b[^>]*>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(sectionPattern)) {
    const inner = match[1];
    const h2 = inner.match(/<h2>([\s\S]*?)<\/h2>/);
    if (!h2 || decodeHtml(h2[1]) !== heading) continue;
    return [...inner.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) =>
      decodeHtml(m[1].replace(/<[^>]+>/g, "")),
    );
  }
  return null;
}

/**
 * Independently compute expected load score using exact BigInt arithmetic
 * for integer item counts, token totals, and window capacity (multiplier = 5).
 */
function expectedScore(itemCount, tokensUsed, totalWindow = TOTAL_WINDOW) {
  const c = BigInt(itemCount);
  const t = BigInt(tokensUsed);
  const cap = BigInt(totalWindow);
  // score = (itemCount + 5 * tokensUsed / totalWindow * 100) / 2
  const num = c * cap + 500n * t;
  const den = 2n * cap;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? `${whole}` : `${whole}.${frac}`;
}

function createFixture(initialEvents, totalWindow = TOTAL_WINDOW) {
  let events = [...initialEvents];
  let reads = 0;
  const unloadedIds = [];

  const computeState = () =>
    applyUsageContext(
      startUsageContext({
        report: { totalWindow, freeSpace: null },
        userSetting: null,
      }),
      { events },
      startMeasure(totalWindow),
    );

  const deps = createUsageUnloadDeps({
    readState() {
      reads += 1;
      return computeState();
    },
    async unload(id) {
      unloadedIds.push(id);
      const parsed = JSON.parse(id);
      if (parsed[0] === "tool") {
        events = [
          ...events,
          {
            kind: "tool",
            serverId: parsed[1],
            name: parsed[2],
            event: "unloaded",
            text: "",
            textMode: "current",
          },
        ];
        return { ok: true };
      }
      if (parsed[0] === "skill") {
        events = [
          ...events,
          {
            kind: "skill",
            name: parsed[1],
            event: "unloaded",
          },
        ];
        return { ok: true };
      }
      return { ok: false, message: `Unexpected id: ${id}` };
    },
  });

  return {
    deps,
    unloadedIds,
    get reads() {
      return reads;
    },
    get events() {
      return [...events];
    },
    replaceEvents(nextEvents) {
      events = [...nextEvents];
    },
    snapshot() {
      return buildLoadedSnapshot(computeState());
    },
    render(view) {
      return renderPage(
        view ?? loadedItemsView(buildLoadedSnapshot(computeState())),
      );
    },
  };
}

function baseEvents() {
  return [
    {
      kind: "tool",
      serverId: "server-b",
      name: "search",
      event: "loaded",
      text: "b".repeat(1_200), // 300 tokens
    },
    {
      kind: "tool",
      serverId: "infra",
      name: "audit",
      event: "loaded",
      text: "i".repeat(2_400), // 600 tokens (largest unrelated item)
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "loaded",
      text: "a".repeat(1_200), // 300 tokens
    },
    {
      kind: "skill",
      name: "search",
      event: "loaded",
      text: "s".repeat(1_200), // 300 tokens
    },
  ];
}

function rotate(list, shift) {
  const n = list.length;
  const k = ((shift % n) + n) % n;
  return [...list.slice(k), ...list.slice(0, k)];
}

/**
 * Reorder loaded events by rotation/reversal while keeping every unloaded
 * event after its corresponding loaded event so logical state is unchanged.
 */
function reorderPreservingTimeline(events, transform) {
  const loaded = events.filter((e) => e.event === "loaded");
  const unloaded = events.filter((e) => e.event !== "loaded");
  return [...transform(loaded), ...unloaded];
}

test("unloading tied items via rendered forms after successive reorders preserves identity, tie order, and score", async () => {
  const auditId = usageItemId({
    kind: "tool",
    serverId: "infra",
    name: "audit",
  });
  const skillId = usageItemId({ kind: "skill", name: "search" });
  const serverAId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const serverBId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "search",
  });

  const fixture = createFixture(baseEvents());

  // Repeatedly reorder the event feed before any unload and verify canonical order.
  for (let shift = 0; shift < 4; shift += 1) {
    fixture.replaceEvents(rotate(baseEvents(), shift));
    const snap = fixture.snapshot();
    assert.equal(snap.warning.score, expectedScore(4, 1_500));
    const forms = parseUnloadForms(fixture.render(loadedItemsView(snap)));
    assert.deepEqual(
      forms.map((f) => [f.buttonText, f.actionValues.item]),
      [
        ["Unload infra/audit", [auditId]],
        ["Unload search", [skillId]],
        ["Unload server-a/search", [serverAId]],
        ["Unload server-b/search", [serverBId]],
      ],
    );
  }

  // Reorder one more time (reversed), then unload the last tied row (server-b/search).
  fixture.replaceEvents(baseEvents().reverse());
  let currentView = loadedItemsView(fixture.snapshot());
  let forms = parseUnloadForms(fixture.render(currentView));
  const serverBForm = forms.find(
    (f) => f.buttonText === "Unload server-b/search",
  );
  assert.ok(serverBForm);

  currentView = await handleUnload(serverBForm.actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [serverBId]);
  assert.equal(fixture.reads, 2);

  let afterSnap = fixture.snapshot();
  assert.equal(afterSnap.warning.score, expectedScore(3, 1_200));
  assert.deepEqual(
    parseUnloadForms(fixture.render(currentView)).map((f) => [
      f.buttonText,
      f.actionValues.item,
    ]),
    [
      ["Unload infra/audit", [auditId]],
      ["Unload search", [skillId]],
      ["Unload server-a/search", [serverAId]],
    ],
  );
  assert.equal(
    parseSectionItems(
      fixture.render(currentView),
      "Unloaded, but still counting",
    ),
    null,
  );

  // Refresh from observations and reorder loaded events; order and score must match.
  fixture.replaceEvents(
    reorderPreservingTimeline(fixture.events, (loaded) => rotate(loaded, 2)),
  );
  currentView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    fixture.deps,
  );
  assert.equal(fixture.reads, 3);
  assert.deepEqual(
    parseUnloadForms(fixture.render(currentView)).map(
      (f) => f.actionValues.item,
    ),
    [[auditId], [skillId], [serverAId]],
  );
  assert.equal(fixture.snapshot().warning.score, expectedScore(3, 1_200));

  // Submit the rendered form for the tied skill "search"; it stays in context.
  forms = parseUnloadForms(fixture.render(currentView));
  const skillForm = forms.find((f) => f.buttonText === "Unload search");
  assert.ok(skillForm);

  currentView = await handleUnload(skillForm.actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [serverBId, skillId]);
  afterSnap = fixture.snapshot();
  assert.equal(afterSnap.warning.score, expectedScore(3, 1_200));
  assert.match(currentView.announcement ?? "", /Still counting: search\./);

  const htmlAfterSkill = fixture.render(currentView);
  assert.deepEqual(
    parseUnloadForms(htmlAfterSkill).map((f) => [
      f.buttonText,
      f.actionValues.item,
    ]),
    [
      ["Unload infra/audit", [auditId]],
      ["Unload server-a/search", [serverAId]],
    ],
  );
  const stayingAfterSkill = parseSectionItems(
    htmlAfterSkill,
    "Unloaded, but still counting",
  );
  assert.ok(stayingAfterSkill);
  assert.equal(stayingAfterSkill.length, 1);
  assert.match(stayingAfterSkill[0], /^skill: search — about 300 tokens/);

  // Reorder again and unload server-a/search via its rendered form.
  fixture.replaceEvents(
    reorderPreservingTimeline(fixture.events, (loaded) =>
      [...loaded].reverse(),
    ),
  );
  currentView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    fixture.deps,
  );
  forms = parseUnloadForms(fixture.render(currentView));
  const serverAForm = forms.find(
    (f) => f.buttonText === "Unload server-a/search",
  );
  assert.ok(serverAForm);

  currentView = await handleUnload(serverAForm.actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [serverBId, skillId, serverAId]);
  afterSnap = fixture.snapshot();
  assert.equal(afterSnap.warning.score, expectedScore(2, 900));
  assert.deepEqual(
    parseUnloadForms(fixture.render(currentView)).map((f) => [
      f.buttonText,
      f.actionValues.item,
    ]),
    [["Unload infra/audit", [auditId]]],
  );
});

test("after largest item disappears and a previously tied row becomes first, unloading still targets the intended item", async () => {
  const auditId = usageItemId({
    kind: "tool",
    serverId: "infra",
    name: "audit",
  });
  const skillId = usageItemId({ kind: "skill", name: "search" });
  const serverAId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const serverBId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "search",
  });

  const fixture = createFixture(rotate(baseEvents(), 1));

  // First unload the largest unrelated item (infra/audit) from its rendered form.
  let view = loadedItemsView(fixture.snapshot());
  let forms = parseUnloadForms(fixture.render(view));
  assert.equal(forms[0].buttonText, "Unload infra/audit");
  view = await handleUnload(forms[0].actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [auditId]);
  assert.equal(fixture.snapshot().warning.score, expectedScore(3, 900));

  // The previously tied skill "search" is now first across multiple reorders.
  const remainingEvents = fixture.events;
  const loadedCount = remainingEvents.filter(
    (e) => e.event === "loaded",
  ).length;
  for (let shift = 0; shift < loadedCount; shift += 1) {
    fixture.replaceEvents(
      reorderPreservingTimeline(remainingEvents, (loaded) =>
        rotate(loaded, shift),
      ),
    );
    view = await handleUnload(
      { action: [REFRESH_LOADED_ITEMS_ACTION] },
      fixture.deps,
    );
    forms = parseUnloadForms(fixture.render(view));
    assert.deepEqual(
      forms.map((f) => [f.buttonText, f.actionValues.item]),
      [
        ["Unload search", [skillId]],
        ["Unload server-a/search", [serverAId]],
        ["Unload server-b/search", [serverBId]],
      ],
    );
    assert.equal(fixture.snapshot().warning.score, expectedScore(3, 900));
  }

  // Unload the middle tied row (server-a/search).
  const middleForm = forms[1];
  assert.equal(middleForm.buttonText, "Unload server-a/search");
  view = await handleUnload(middleForm.actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [auditId, serverAId]);
  assert.equal(fixture.snapshot().warning.score, expectedScore(2, 600));

  forms = parseUnloadForms(fixture.render(view));
  assert.deepEqual(
    forms.map((f) => [f.buttonText, f.actionValues.item]),
    [
      ["Unload search", [skillId]],
      ["Unload server-b/search", [serverBId]],
    ],
  );

  // Unload the now-first tied skill row ("search") and confirm it stays counting.
  view = await handleUnload(forms[0].actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [auditId, serverAId, skillId]);
  assert.equal(fixture.snapshot().warning.score, expectedScore(2, 600));
  assert.match(view.announcement ?? "", /Still counting: search\./);

  forms = parseUnloadForms(fixture.render(view));
  assert.deepEqual(
    forms.map((f) => [f.buttonText, f.actionValues.item]),
    [["Unload server-b/search", [serverBId]]],
  );

  // Unload the final remaining actionable tool row.
  view = await handleUnload(forms[0].actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [
    auditId,
    serverAId,
    skillId,
    serverBId,
  ]);
  assert.equal(fixture.snapshot().warning.score, expectedScore(1, 300));
  const finalHtml = fixture.render(view);
  assert.deepEqual(parseUnloadForms(finalHtml), []);
  assert.match(finalHtml, /No loaded items\./);
  const finalStaying = parseSectionItems(
    finalHtml,
    "Unloaded, but still counting",
  );
  assert.ok(finalStaying);
  assert.equal(finalStaying.length, 1);
  assert.match(finalStaying[0], /^skill: search — about 300 tokens/);
});

test("tied tools with identical display names break ties by qualified id and unload independently", async () => {
  const firstById = usageItemId({
    kind: "tool",
    serverId: "a",
    name: "b/c",
  });
  const secondById = usageItemId({
    kind: "tool",
    serverId: "a/b",
    name: "c",
  });
  // Verify the chosen ids sort in the expected code-unit order.
  assert.ok(firstById < secondById);

  const collidingEvents = [
    {
      kind: "tool",
      serverId: "a/b",
      name: "c",
      event: "loaded",
      text: "x".repeat(800), // 200 tokens
    },
    {
      kind: "tool",
      serverId: "a",
      name: "b/c",
      event: "loaded",
      text: "y".repeat(800), // 200 tokens
    },
  ];

  const fixture = createFixture(collidingEvents);
  const forms = parseUnloadForms(fixture.render());
  assert.deepEqual(
    forms.map((f) => [f.buttonText, f.actionValues.item]),
    [
      [`Unload tool a/b/c (${firstById})`, [firstById]],
      [`Unload tool a/b/c (${secondById})`, [secondById]],
    ],
  );

  // Submitting the second rendered form removes only ["tool","a/b","c"].
  const view = await handleUnload(forms[1].actionValues, fixture.deps);
  assert.deepEqual(fixture.unloadedIds, [secondById]);
  assert.equal(fixture.snapshot().warning.score, expectedScore(1, 200));
  assert.deepEqual(
    parseUnloadForms(fixture.render(view)).map((f) => [
      f.buttonText,
      f.actionValues.item,
    ]),
    [["Unload a/b/c", [firstById]]],
  );
});
