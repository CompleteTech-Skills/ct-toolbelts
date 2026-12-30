import test from "node:test";
import assert from "node:assert/strict";
import { renderPage, renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { beltView, readLoadRequest } from "../packages/picker/src/belt-view.ts";

function makeWarning(level, { estimate = false, personPresent = true } = {}) {
  const display =
    level === "good"
      ? "10"
      : level === "warning"
        ? "30"
        : level === "slow-down"
          ? "55"
          : level === "strong-warning"
            ? "80"
            : "unknown";
  return describeScore({ display, level }, { estimate, personPresent });
}

function makeInput(overrides = {}) {
  return {
    requestId: "req-1",
    name: "Starter belt",
    description: "Tools for everyday tasks.",
    items: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Code review",
        description: "Checks changes for issues.",
        provider: "Acme",
        trust: "verified",
        tokens: 1200,
      },
      {
        id: "tool-1",
        kind: "tool",
        name: "Linter",
        provider: null,
        trust: "community",
        tokens: null,
      },
    ],
    warning: makeWarning("good"),
    ...overrides,
  };
}

function submittedItemsFromForm(html, uncheckedId) {
  const form = html.match(/<form[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(form, "rendered selection form exists");
  return [
    ...form.matchAll(
      /<input type="checkbox" name="item" value="([^"]+)" checked>/g,
    ),
  ]
    .map((match) => match[1])
    .filter((id) => id !== uncheckedId);
}

test("orders name, description, score, items, then load button", () => {
  const warning = makeWarning("warning", { estimate: true });
  const input = makeInput({ warning });
  const view = beltView(input);
  const html = renderNodes(view.body);

  assert.equal(view.title, "Starter belt");
  assert.equal(view.announcement, scoreWarningText(warning));

  const nameIdx = html.indexOf("Starter belt");
  const descIdx = html.indexOf("Tools for everyday tasks.");
  const symbolIdx = html.indexOf(warning.symbol);
  const labelIdx = html.indexOf(warning.label);
  const scoreIdx = html.indexOf(warning.score);
  const messageIdx = html.indexOf(warning.message);
  const noteIdx = html.indexOf(warning.note);
  const itemIdx = html.indexOf("Code review");
  const updateBtnIdx = html.indexOf("Update score");
  const loadBtnIdx = html.indexOf(">Load</button>");

  assert.ok(nameIdx >= 0);
  assert.ok(descIdx > nameIdx);
  assert.ok(symbolIdx > descIdx);
  assert.ok(labelIdx > descIdx);
  assert.ok(scoreIdx > descIdx);
  assert.ok(messageIdx > descIdx);
  assert.ok(noteIdx > descIdx);
  assert.ok(itemIdx > messageIdx);
  assert.ok(itemIdx > noteIdx);
  assert.ok(updateBtnIdx > itemIdx);
  assert.ok(loadBtnIdx > updateBtnIdx);
});

test("renders item details, fallbacks, and hides checkbox for unavailable items", () => {
  const input = makeInput({
    items: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Code review",
        description: "Checks changes.",
        provider: "Acme",
        trust: "verified",
        tokens: 1200,
      },
      {
        id: "tool-1",
        kind: "tool",
        name: "Offline tool",
        provider: null,
        trust: "unverified",
        tokens: null,
        unavailable: "Missing runtime",
      },
    ],
  });
  const html = renderNodes(beltView(input).body);

  assert.match(html, /skill/);
  assert.match(html, /Code review/);
  assert.match(html, /Checks changes\./);
  assert.match(html, /Acme/);
  assert.match(html, /verified/);
  assert.match(html, /about 1200 tokens \(estimate\)/);

  assert.match(html, /tool/);
  assert.match(html, /Offline tool/);
  assert.match(html, /Provider not known/);
  assert.match(html, /unverified/);
  assert.match(html, /Size not known/);
  assert.match(html, /Missing runtime/);

  assert.match(
    html,
    /<input type="checkbox" name="item" value="skill-1" checked>/,
  );
  assert.doesNotMatch(
    html,
    /<input type="checkbox" name="item" value="tool-1"/,
  );
  assert.match(html, /name="action" value="score-items"/);
  assert.match(html, /name="action" value="load-items"/);
  assert.match(html, /name="request" value="req-1"/);
  assert.match(html, /new score/i);
});

test("strong warning requires confirmation click in view and readLoadRequest", () => {
  const input = makeInput({
    warning: makeWarning("strong-warning", { personPresent: true }),
  });
  const html = renderNodes(beltView(input).body);

  assert.match(
    html,
    /<input type="checkbox" name="confirmed" value="yes" required>/,
  );
  assert.match(
    html,
    /<button type="submit" name="action" value="score-items" formnovalidate>Update score<\/button>/,
  );
  assert.match(html, /Load anyway/);
  assert.match(html, />Load</);

  const missingClick = readLoadRequest(
    { request: ["req-1"], item: ["skill-1", "tool-1"] },
    input,
  );
  assert.equal(missingClick.ok, false);

  const wrongValue = readLoadRequest(
    { request: ["req-1"], item: ["skill-1", "tool-1"], confirmed: ["true"] },
    input,
  );
  assert.equal(wrongValue.ok, false);

  const duplicateYes = readLoadRequest(
    {
      request: ["req-1"],
      item: ["skill-1", "tool-1"],
      confirmed: ["yes", "yes"],
    },
    input,
  );
  assert.equal(duplicateYes.ok, false);

  const confirmed = readLoadRequest(
    { request: ["req-1"], item: ["skill-1", "tool-1"], confirmed: ["yes"] },
    input,
  );
  assert.deepEqual(confirmed, { ok: true, items: ["skill-1", "tool-1"] });
});

test("waiting warning renders no load button and refuses loading", () => {
  const input = makeInput({
    warning: makeWarning("strong-warning", { personPresent: false }),
  });
  const html = renderNodes(beltView(input).body);

  assert.doesNotMatch(html, /name="action" value="load-items"/);
  assert.doesNotMatch(html, />Load<\/button>/);
  assert.match(html, /Waiting for a person/);

  const refused = readLoadRequest(
    { request: ["req-1"], item: ["skill-1", "tool-1"], confirmed: ["yes"] },
    input,
  );
  assert.equal(refused.ok, false);
});

test("readLoadRequest refuses stale request ids", () => {
  const input = makeInput();

  assert.equal(
    readLoadRequest(
      { request: ["req-old"], item: ["skill-1", "tool-1"] },
      input,
    ).ok,
    false,
  );
  assert.equal(
    readLoadRequest({ item: ["skill-1", "tool-1"] }, input).ok,
    false,
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-1", "req-1"], item: ["skill-1", "tool-1"] },
      input,
    ).ok,
    false,
  );
});

test("readLoadRequest refuses empty, unknown, repeated, unavailable, and changed selections", () => {
  const input = makeInput({
    items: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Code review",
        provider: "Acme",
        trust: "verified",
        tokens: 100,
      },
      {
        id: "tool-1",
        kind: "tool",
        name: "Linter",
        provider: "Acme",
        trust: "verified",
        tokens: 50,
      },
      {
        id: "tool-off",
        kind: "tool",
        name: "Disabled",
        provider: null,
        trust: "unverified",
        tokens: null,
        unavailable: "Not installed",
      },
    ],
  });

  // No items
  assert.equal(readLoadRequest({ request: ["req-1"] }, input).ok, false);
  assert.equal(
    readLoadRequest({ request: ["req-1"], item: [] }, input).ok,
    false,
  );

  // Unknown item
  assert.equal(
    readLoadRequest(
      { request: ["req-1"], item: ["skill-1", "tool-1", "unknown"] },
      input,
    ).ok,
    false,
  );

  // Repeated item
  assert.equal(
    readLoadRequest(
      { request: ["req-1"], item: ["skill-1", "skill-1", "tool-1"] },
      input,
    ).ok,
    false,
  );

  // Unavailable item included
  assert.equal(
    readLoadRequest(
      { request: ["req-1"], item: ["skill-1", "tool-1", "tool-off"] },
      input,
    ).ok,
    false,
  );

  // Changed selection (subset of available items)
  assert.equal(
    readLoadRequest({ request: ["req-1"], item: ["skill-1"] }, input).ok,
    false,
  );

  // Valid (order independent)
  assert.deepEqual(
    readLoadRequest({ request: ["req-1"], item: ["tool-1", "skill-1"] }, input),
    { ok: true, items: ["tool-1", "skill-1"] },
  );
});

test("Load submits the checked items from the rendered selection form", () => {
  const input = makeInput();
  const html = renderNodes(beltView(input).body);
  const submitted = submittedItemsFromForm(html, "tool-1");

  assert.deepEqual(submitted, ["skill-1"]);
  assert.deepEqual(
    readLoadRequest({ request: ["req-1"], item: submitted }, input),
    { ok: false, message: "Changed ticks need a new score first." },
  );
});

test("escapes hostile text in belt and item fields", () => {
  const payload = `<script>alert("xss")</script>&'`;
  const input = makeInput({
    requestId: payload,
    name: payload,
    description: payload,
    items: [
      {
        id: payload,
        kind: "skill",
        name: payload,
        description: payload,
        provider: payload,
        trust: payload,
        tokens: 42,
      },
      {
        id: "off",
        kind: "tool",
        name: "Off",
        provider: null,
        trust: payload,
        tokens: null,
        unavailable: payload,
      },
    ],
  });

  const view = beltView(input);
  const page = renderPage(view);
  assert.doesNotMatch(page, /<script>alert\("xss"\)<\/script>/);
  assert.match(
    page,
    /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
});
