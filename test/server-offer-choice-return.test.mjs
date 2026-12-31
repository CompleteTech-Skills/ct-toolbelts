import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferSourceIdentity,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_OFFER_CHOICE_FORM_ID,
  SERVER_OFFER_INSPECT_ACTION,
  SERVER_OFFER_RETURN_ACTION,
  captureServerOfferReturnState,
  inspectServerOfferTools,
  openServerOfferChoiceScreen,
  returnToServerOfferChoices,
} from "../packages/picker/src/server-offer-choice-return.ts";

const fingerprint = `sha256:${"b".repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function packageServer(server, pkg, tools) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function urlServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function makeBelt(items, name = "sample-belt") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    description: "In-memory test belt",
    items,
  };
}

function formValues(action, entries = []) {
  return {
    action: [action],
    ...Object.fromEntries(
      entries.map(([index, decision]) => [
        serverOfferFieldName(index),
        [decision],
      ]),
    ),
  };
}

test("the form targeted by Inspect includes the active preview and offer choices", () => {
  const belt = makeBelt([
    packageServer("docs", "npm:@example-org/docs@1.0.0", ["read_docs"]),
  ]);
  const screen = openServerOfferChoiceScreen({ belt, known: [] });
  const html = renderPage(
    serverOfferDetailsView(screen.plan, { previewId: "preview-1" }),
  );
  const [form] = html.match(/<form\b[^>]*>.*?<\/form>/gs) ?? [];
  assert.ok(form);
  assert.ok(form.includes(`id="${SERVER_OFFER_CHOICE_FORM_ID}"`));
  assert.ok(
    form.includes(`name="action" value="${SERVER_OFFER_REVIEW_ACTION}"`),
  );
  assert.match(form, /name="previewId" value="preview-1"/);
  assert.match(form, /name="offer-0" value="add"/);
  assert.match(form, /name="offer-0" value="refuse"/);
  assert.doesNotMatch(renderPage(screen.view), /name="previewId"/);
});

test("an empty offer review can continue with the same preview and no choices", () => {
  const belt = makeBelt([skill("site-check")]);
  const screen = openServerOfferChoiceScreen({ belt, known: [] });
  const html = renderPage(
    serverOfferDetailsView(screen.plan, { previewId: "preview-2" }),
  );
  const [form] = html.match(/<form\b[^>]*>.*?<\/form>/gs) ?? [];
  assert.ok(form);
  assert.ok(
    form.includes(`name="action" value="${SERVER_OFFER_REVIEW_ACTION}"`),
  );
  assert.match(form, /name="previewId" value="preview-2"/);
  assert.match(form, /<button type="submit">Continue with remainder<\/button>/);
  assert.doesNotMatch(form, /type="radio"/);
  assert.doesNotMatch(renderPage(screen.view), /name="offerIndex"/);
});

test("capturing choices from a previous plan cannot rebind an add to a new source", () => {
  const original = makeBelt([
    urlServer("docs", "https://docs.example.test/v1", ["read_docs"]),
  ]);
  const inspected = inspectServerOfferTools({
    belt: original,
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");
  const belt = makeBelt([
    urlServer("docs", "https://docs.example.test/v2", ["read_docs"]),
  ]);
  const { plan } = openServerOfferChoiceScreen({ belt, known: [] });
  const state = captureServerOfferReturnState(plan, inspected.choices, belt);
  const returned = returnToServerOfferChoices({ belt, known: [], state });
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.doesNotMatch(renderPage(returned.view), / checked/);
});

test("leaves an unanswered proposal to inspect affected tools and returns to the same unanswered choice", () => {
  const belt = makeBelt([
    skill("site-check"),
    packageServer("docs-server", "npm:@example-org/docs@1.0.0", [
      "read_docs",
      "search_docs",
    ]),
  ]);
  const original = structuredClone(belt);

  const initial = openServerOfferChoiceScreen({ belt, known: [] });
  assert.equal(initial.screen, "choice");
  assert.equal(initial.proposedOnly, true);
  assert.equal(initial.hasUnanswered, true);
  assert.equal(initial.choices[0].decision, "unanswered");

  const initialHtml = renderPage(initial.view);
  assert.match(
    initialHtml,
    new RegExp(`<form id="${SERVER_OFFER_CHOICE_FORM_ID}"`),
  );
  assert.match(initialHtml, /Inspect affected tools for Offer 1: docs-server/);
  assert.match(
    initialHtml,
    new RegExp(
      `form="${SERVER_OFFER_CHOICE_FORM_ID}" name="offerIndex" value="0"`,
    ),
  );

  const inspected = inspectServerOfferTools({
    belt,
    known: [],
    values: { offerIndex: ["0"] },
    offerIndex: 0,
    state: initial.state,
  });
  assert.equal(inspected.screen, "inspect-tools");
  assert.equal(inspected.status, "proposed");
  assert.equal(inspected.proposedOnly, true);
  assert.equal(inspected.inspectedServer, "docs-server");
  assert.equal(inspected.inspectedDecision, "unanswered");
  assert.deepEqual(inspected.inspectedTools, ["read_docs", "search_docs"]);
  assert.equal(
    inspected.returnLabel,
    "Return to Offer 1: docs-server (unanswered)",
  );

  const inspectHtml = renderPage(inspected.view);
  assert.match(inspectHtml, /read_docs/);
  assert.match(inspectHtml, /search_docs/);
  assert.match(
    inspectHtml,
    new RegExp(`value="${SERVER_OFFER_RETURN_ACTION}"`),
  );
  assert.match(
    inspectHtml,
    /aria-label="Return to Offer 1: docs-server \(unanswered\)"/,
  );
  assert.match(inspectHtml, /id="offer-0-return"/);
  assert.match(inspectHtml, /does not grant consent/i);
  assert.equal(inspected.preview.needsSetup.length, 0);
  assert.equal(inspected.preview.pending.length, 1);

  const returned = returnToServerOfferChoices({
    belt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.screen, "choice");
  assert.equal(returned.proposedOnly, true);
  assert.equal(returned.carriedCount, 1);
  assert.equal(returned.needsReview.length, 0);
  assert.equal(returned.removed.length, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.hasUnanswered, true);
  assert.deepEqual(returned.returnTarget, {
    index: 0,
    server: "docs-server",
    fieldName: "offer-0",
    decision: "unanswered",
  });
  assert.match(
    returned.view.announcement,
    /Returned to Offer 1: docs-server \(unanswered\)/,
  );
  assert.deepEqual(belt, original);
});

test("reconciles saved proposals when Inspect receives no radio fields", () => {
  const belt = makeBelt([
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", ["tool_a"]),
    packageServer("beta", "npm:@example-org/beta@1.0.0", ["tool_b"]),
  ]);
  const saved = openServerOfferChoiceScreen({ belt, known: [] });
  const state = {
    ...saved.state,
    snapshots: saved.state.snapshots.map((snapshot, i) =>
      i === 0 ? { ...snapshot, decision: "refuse" } : snapshot,
    ),
  };
  const inspected = inspectServerOfferTools({
    belt,
    known: [],
    values: { offerIndex: ["1"] },
    offerIndex: 1,
    state,
  });
  const returned = returnToServerOfferChoices({
    belt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.choices[0].decision, "refuse");
  assert.equal(returned.choices[1].decision, "unanswered");
  assert.deepEqual(
    returned.choices.map((choice) => choice.source),
    saved.plan.offers.map(serverOfferSourceIdentity),
  );
  assert.equal(inspected.preview.choices[0].decision, "refuse");
  assert.deepEqual(
    inspected.preview.excluded.map((entry) => entry.server),
    ["alpha"],
  );
  assert.deepEqual(
    inspected.preview.pending.map((entry) => entry.server),
    ["beta"],
  );
});

test("keeps two offers sharing the same package separate across inspect and return", () => {
  const sharedPackage = "npm:@example-org/shared@2.0.0";
  const belt = makeBelt([
    packageServer("shared-alpha", sharedPackage, ["alpha_tool"]),
    packageServer("shared-beta", sharedPackage, ["beta_tool"]),
  ]);

  const inspected = inspectServerOfferTools({
    belt,
    known: [],
    values: { "offer-0": ["refuse"], offerIndex: ["1"] },
    offerIndex: 1,
  });
  assert.equal(inspected.status, "proposed");
  assert.equal(inspected.inspectedServer, "shared-beta");
  assert.equal(inspected.inspectedDecision, "unanswered");
  assert.deepEqual(inspected.inspectedTools, ["beta_tool"]);
  assert.equal(
    inspected.returnLabel,
    "Return to Offer 2: shared-beta (unanswered)",
  );

  const returned = returnToServerOfferChoices({
    belt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 2);
  assert.equal(returned.needsReview.length, 0);
  assert.deepEqual(
    returned.choices.map((entry) => ({
      server: entry.server,
      decision: entry.decision,
    })),
    [
      { server: "shared-alpha", decision: "refuse" },
      { server: "shared-beta", decision: "unanswered" },
    ],
  );
  assert.equal(returned.returnTarget.server, "shared-beta");
  assert.equal(returned.returnTarget.index, 1);

  const html = renderPage(returned.view);
  assert.match(html, /shared-alpha/);
  assert.match(html, /shared-beta/);
  assert.match(html, /alpha_tool/);
  assert.match(html, /beta_tool/);
});

test("clears carried choice and flags a changed version as needing another look", () => {
  const initialBelt = makeBelt([
    packageServer("builder", "npm:@example-org/builder@1.0.0", ["build_app"]),
  ]);
  const updatedBelt = makeBelt([
    packageServer("builder", "npm:@example-org/builder@1.1.0", ["build_app"]),
  ]);

  const inspected = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: updatedBelt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.hasUnanswered, true);
  assert.equal(returned.needsReview.length, 1);
  assert.equal(returned.needsReview[0].server, "builder");
  assert.equal(returned.needsReview[0].reason, "version-changed");
  assert.equal(returned.needsReview[0].previousDecision, "add");
  assert.equal(
    returned.needsReview[0].previousDestination,
    "npm:@example-org/builder@1.0.0",
  );
  assert.equal(
    returned.needsReview[0].currentDestination,
    "npm:@example-org/builder@1.1.0",
  );

  const html = renderPage(returned.view);
  assert.match(html, /Proposals that need another look/);
  assert.match(html, /Version changed/);
  assert.match(html, /npm:@example-org\/builder@1\.0\.0/);
  assert.match(html, /npm:@example-org\/builder@1\.1\.0/);
  assert.match(html, /Current proposed choice: Unanswered/);
});

test("carries choices across a reordered plan by server, destination, and tools", () => {
  const firstBelt = makeBelt([
    packageServer("first", "npm:@example-org/first@1.0.0", ["one"]),
    urlServer("second", "https://second.example.test/mcp", ["two"]),
  ]);
  const reorderedBelt = makeBelt([
    urlServer("second", "https://second.example.test/mcp", ["two"]),
    packageServer("first", "npm:@example-org/first@1.0.0", ["one"]),
  ]);

  const inspected = inspectServerOfferTools({
    belt: firstBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "refuse"]]),
    offerIndex: 1,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: reorderedBelt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 2);
  assert.equal(returned.needsReview.length, 0);
  assert.equal(returned.removed.length, 0);
  assert.deepEqual(
    returned.choices.map((entry) => ({
      index: entry.index,
      server: entry.server,
      decision: entry.decision,
    })),
    [
      { index: 0, server: "second", decision: "unanswered" },
      { index: 1, server: "first", decision: "refuse" },
    ],
  );
  assert.deepEqual(returned.returnTarget, {
    index: 0,
    server: "second",
    fieldName: "offer-0",
    decision: "unanswered",
  });
});

test("identifies a removed server without carrying its choice onto remaining offers", () => {
  const initialBelt = makeBelt([
    packageServer("removed-one", "npm:@example-org/old@1.0.0", ["old_tool"]),
    packageServer("kept-one", "npm:@example-org/kept@1.0.0", ["kept_tool"]),
  ]);
  const smallerBelt = makeBelt([
    packageServer("kept-one", "npm:@example-org/kept@1.0.0", ["kept_tool"]),
  ]);

  const inspected = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
    offerIndex: 1,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: smallerBelt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 1);
  assert.equal(returned.choices.length, 1);
  assert.equal(returned.choices[0].server, "kept-one");
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.removed.length, 1);
  assert.equal(returned.removed[0].server, "removed-one");
  assert.equal(returned.removed[0].previousDecision, "add");

  const html = renderPage(returned.view);
  assert.match(html, /Proposals that need another look/);
  assert.match(html, /removed-one/);
  assert.match(html, /Removed from this plan/);
  assert.match(html, /was not carried over/i);
});

test("refusal leaves skills and present servers available in remainder preview and return", () => {
  const belt = makeBelt([
    skill("site-check"),
    packageServer("existing", "npm:@example-org/existing@1.0.0", ["read_file"]),
    packageServer("declined", "npm:@example-org/declined@1.0.0", [
      "write_note",
    ]),
    urlServer("pending", "https://pending.example.test/mcp", ["fetch_status"]),
  ]);
  const known = [
    { server: "existing", package: "npm:@example-org/existing@1.0.0" },
  ];

  const inspected = inspectServerOfferTools({
    belt,
    known,
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "refuse"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");
  assert.equal(inspected.inspectedDecision, "refuse");
  assert.equal(
    inspected.returnLabel,
    "Return to Offer 1: declined (proposed: do not add)",
  );
  assert.deepEqual(
    inspected.preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:site-check", "server:existing"],
  );
  assert.equal(inspected.preview.excluded.length, 1);
  assert.equal(inspected.preview.excluded[0].server, "declined");
  assert.equal(inspected.preview.pending.length, 1);
  assert.equal(inspected.preview.pending[0].server, "pending");

  const returned = returnToServerOfferChoices({
    belt,
    known,
    state: inspected.state,
  });
  assert.equal(returned.hasRefused, true);
  assert.equal(returned.hasUnanswered, true);
  assert.equal(returned.choices[0].decision, "refuse");
  assert.equal(returned.choices[1].decision, "unanswered");
});

test("clears carried choice when tools change for the same server and destination", () => {
  const initialBelt = makeBelt([
    urlServer("api", "https://api.example.test/mcp", ["list_items"]),
  ]);
  const changedToolsBelt = makeBelt([
    urlServer("api", "https://api.example.test/mcp", [
      "list_items",
      "delete_item",
    ]),
  ]);

  const inspected = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: changedToolsBelt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.needsReview.length, 1);
  assert.equal(returned.needsReview[0].reason, "tools-changed");
  assert.match(renderPage(returned.view), /Affected tools changed/);
});

test("clears carried choice when a tool definition fingerprint changes", () => {
  const original = makeBelt([
    urlServer("api", "https://api.example.test/mcp", ["list_items"]),
  ]);
  const updated = makeBelt([
    {
      ...urlServer("api", "https://api.example.test/mcp", ["list_items"]),
      tools: [{ name: "list_items", fingerprint: `sha256:${"c".repeat(64)}` }],
    },
  ]);

  const inspected = inspectServerOfferTools({
    belt: original,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: updated,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.needsReview.length, 1);
  assert.equal(returned.needsReview[0].reason, "definition-changed");
  assert.match(renderPage(returned.view), /Tool definition changed/);
});

test("normalizes URL sources before comparing changed tool fingerprints", () => {
  for (const url of [
    "https://API.example.test/mcp",
    "https://api.example.test:443/mcp",
  ]) {
    const original = makeBelt([urlServer("api", url, ["list_items"])]);
    const changedTool = urlServer("api", url, ["list_items"]);
    changedTool.tools[0].fingerprint = `sha256:${"c".repeat(64)}`;
    const updated = makeBelt([changedTool]);

    const inspected = inspectServerOfferTools({
      belt: original,
      known: [],
      values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
      offerIndex: 0,
    });
    const returned = returnToServerOfferChoices({
      belt: updated,
      known: [],
      state: inspected.state,
    });

    assert.equal(returned.carriedCount, 0, url);
    assert.equal(returned.choices[0].decision, "unanswered", url);
    assert.equal(returned.needsReview[0].reason, "definition-changed", url);
  }
});

test("does not carry a proposal when the current tool fingerprint is missing", () => {
  const original = makeBelt([
    urlServer("api", "https://api.example.test/mcp", ["list_items"]),
  ]);
  const updated = makeBelt([
    {
      kind: "tool",
      server: "api",
      url: "https://api.example.test/mcp",
      tools: [{ name: "list_items" }],
    },
  ]);
  const inspected = inspectServerOfferTools({
    belt: original,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });

  const returned = returnToServerOfferChoices({
    belt: updated,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.needsReview[0].reason, "definition-changed");
});

test("rejects wrong action, out-of-range offer index, and invalid choice without granting consent", () => {
  const belt = makeBelt([
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", ["tool_a"]),
  ]);

  const badAction = inspectServerOfferTools({
    belt,
    known: [],
    values: formValues("unknown-action"),
    offerIndex: 0,
  });
  assert.equal(badAction.status, "invalid");
  assert.equal(badAction.choices[0].decision, "unanswered");

  const badIndex = inspectServerOfferTools({
    belt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION),
    offerIndex: 3,
  });
  assert.equal(badIndex.status, "invalid");
  assert.equal(badIndex.choices[0].decision, "unanswered");

  const badChoice = inspectServerOfferTools({
    belt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "yes-please"]]),
    offerIndex: 0,
  });
  assert.equal(badChoice.status, "invalid");
  assert.equal(badChoice.choices[0].decision, "unanswered");
});
