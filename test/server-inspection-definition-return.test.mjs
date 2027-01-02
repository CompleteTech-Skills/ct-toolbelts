import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  inspectServerOfferTools,
  openServerOfferChoiceScreen,
  returnToServerOfferChoices,
} from "../packages/picker/src/server-offer-choice-return.ts";
import { serverOfferFingerprintContinuity } from "../packages/picker/src/server-offer-fingerprint-continuity.ts";

const fp = (ch) => `sha256:${ch.repeat(64)}`;

function packageServer(server, pkg, tools) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: tools.map(([name, fingerprint]) => ({ name, fingerprint })),
  };
}

function makeBelt(items, name = "inspection-return-belt") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    description: "In-memory test belt for tool definition return",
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

function decisionByServer(choices) {
  return Object.fromEntries(
    choices.map((entry) => [entry.server, entry.decision]),
  );
}

test("return from tool inspection compares review reasons with fingerprint continuity", () => {
  const previousServers = [
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      ["search", fp("a")],
      ["summarize", fp("b")],
    ]),
    packageServer("beta", "npm:@example-org/beta@2.0.0", [
      ["list_items", fp("d")],
      ["fetch_item", fp("e")],
    ]),
    packageServer("gamma", "npm:@example-org/gamma@1.5.0", [
      ["search", fp("f")],
    ]),
    packageServer("delta", "npm:@example-org/delta@1.0.0", [
      ["audit", fp("1")],
    ]),
    packageServer("epsilon", "npm:@example-org/epsilon@3.0.0", [
      ["deploy_check", fp("2")],
    ]),
  ];

  const refreshedServers = [
    // Fixed server and package, same tool order, changed fingerprint on "search".
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      ["search", fp("c")],
      ["summarize", fp("b")],
    ]),
    // Fixed server and package, identical tool fingerprints, reordered group.
    packageServer("beta", "npm:@example-org/beta@2.0.0", [
      ["fetch_item", fp("e")],
      ["list_items", fp("d")],
    ]),
    // Different server sharing the namesake tool "search" with unchanged fingerprint.
    packageServer("gamma", "npm:@example-org/gamma@1.5.0", [
      ["search", fp("f")],
    ]),
    // Previously declined unaffected server.
    packageServer("delta", "npm:@example-org/delta@1.0.0", [
      ["audit", fp("1")],
    ]),
    // "epsilon" becomes unavailable in the refreshed local preview.
  ];

  const previousBelt = makeBelt(previousServers);
  const refreshedBelt = makeBelt(refreshedServers);

  const initial = openServerOfferChoiceScreen({
    belt: previousBelt,
    known: [],
  });
  assert.equal(initial.proposedOnly, true);
  assert.equal(initial.plan.offers.length, 5);
  assert.equal(initial.hasUnanswered, true);
  assert.equal(initial.hasRefused, false);

  // Capture draft responses and leave to inspect affected tools for "alpha".
  const inspected = inspectServerOfferTools({
    belt: previousBelt,
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [
      [0, "add"], // alpha
      [1, "add"], // beta
      [2, "add"], // gamma
      [3, "refuse"], // delta
      [4, "add"], // epsilon
    ]),
    offerIndex: 0,
    state: initial.state,
  });

  assert.equal(inspected.screen, "inspect-tools");
  assert.equal(inspected.status, "proposed");
  assert.equal(inspected.proposedOnly, true);
  assert.equal(inspected.inspectedIndex, 0);
  assert.equal(inspected.inspectedServer, "alpha");
  assert.equal(inspected.inspectedDecision, "add");
  assert.deepEqual(inspected.inspectedTools, ["search", "summarize"]);

  const inspectHtml = renderPage(inspected.view);
  assert.match(inspectHtml, /npm:@example-org\/alpha@1\.0\.0/);
  assert.match(inspectHtml, /<code>search<\/code>/);
  assert.match(inspectHtml, /<code>summarize<\/code>/);
  assert.match(
    inspectHtml,
    /Leaving to inspect this preview does not grant consent\./,
  );

  // Refresh the local preview and return from inspecting "alpha".
  const returned = returnToServerOfferChoices({
    belt: refreshedBelt,
    known: [],
    state: inspected.state,
  });

  assert.equal(returned.screen, "choice");
  assert.equal(returned.proposedOnly, true);
  assert.equal(returned.carriedCount, 2);
  assert.equal(returned.hasUnanswered, true);
  assert.equal(returned.hasRefused, true);
  assert.deepEqual(decisionByServer(returned.choices), {
    alpha: "unanswered",
    beta: "unanswered",
    gamma: "add",
    delta: "refuse",
  });

  assert.deepEqual(returned.returnTarget, {
    index: 0,
    server: "alpha",
    fieldName: "offer-0",
    decision: "unanswered",
  });

  assert.deepEqual(returned.needsReview, [
    {
      index: 0,
      server: "alpha",
      reason: "definition-changed",
      previousDecision: "add",
      previousDestination: "npm:@example-org/alpha@1.0.0",
      currentDestination: "npm:@example-org/alpha@1.0.0",
      previousTools: ["search", "summarize"],
      currentTools: ["search", "summarize"],
    },
    {
      index: 1,
      server: "beta",
      reason: "tools-changed",
      previousDecision: "add",
      previousDestination: "npm:@example-org/beta@2.0.0",
      currentDestination: "npm:@example-org/beta@2.0.0",
      previousTools: ["list_items", "fetch_item"],
      currentTools: ["fetch_item", "list_items"],
    },
  ]);

  assert.deepEqual(returned.removed, [
    {
      server: "epsilon",
      destination: "npm:@example-org/epsilon@3.0.0",
      tools: ["deploy_check"],
      previousDecision: "add",
    },
  ]);

  const returnedHtml = renderPage(returned.view);
  assert.match(returnedHtml, /Proposals that need another look/);
  assert.match(
    returnedHtml,
    /Offer 1: alpha<\/strong> — Tool definition changed; previous proposal cleared and needs another look\./,
  );
  assert.match(
    returnedHtml,
    /Offer 2: beta<\/strong> — Affected tools changed; previous proposal cleared and needs another look\./,
  );
  assert.match(
    returnedHtml,
    /epsilon<\/strong> — Removed from this plan \(proposed: add was not carried over\)\. Destination was <code>npm:@example-org\/epsilon@3\.0\.0<\/code>\./,
  );
  assert.match(returnedHtml, /npm:@example-org\/alpha@1\.0\.0/);
  assert.match(returnedHtml, /npm:@example-org\/beta@2\.0\.0/);
  assert.match(returnedHtml, /<code>@example-org\/gamma<\/code>/);
  assert.match(returnedHtml, /<code>@example-org\/gamma@1\.5\.0<\/code>/);
  assert.match(returnedHtml, /<code>@example-org\/delta<\/code>/);
  assert.match(returnedHtml, /<code>@example-org\/delta@1\.0\.0<\/code>/);
  assert.match(returnedHtml, /no keys or credentials are collected/);
  assert.match(returnedHtml, /Returned to Offer 1: alpha \(unanswered\)\./);

  // Changed and reordered offers stay unchecked; unaffected offers keep draft choices.
  assert.doesNotMatch(returnedHtml, /id="offer-0-add"[^>]*checked/);
  assert.doesNotMatch(returnedHtml, /id="offer-0-refuse"[^>]*checked/);
  assert.doesNotMatch(returnedHtml, /id="offer-1-add"[^>]*checked/);
  assert.doesNotMatch(returnedHtml, /id="offer-1-refuse"[^>]*checked/);
  assert.match(returnedHtml, /id="offer-2-add"[^>]*checked/);
  assert.match(returnedHtml, /id="offer-3-refuse"[^>]*checked/);

  // Compare with read-only server-offer-fingerprint-continuity.
  const continuity = serverOfferFingerprintContinuity({
    previousServers,
    currentServers: refreshedServers,
    known: [],
    previousChoices: inspected.choices,
  });

  assert.equal(continuity.readOnly, true);
  assert.equal(continuity.carryForwardAnswers, false);
  assert.equal(continuity.hasChanges, true);

  const rowByServer = new Map(continuity.rows.map((row) => [row.server, row]));
  assert.equal(rowByServer.size, 5);

  const alphaRow = rowByServer.get("alpha");
  assert.equal(alphaRow.status, "tools-changed");
  assert.equal(alphaRow.sameAddress, true);
  assert.equal(alphaRow.requiresFreshReview, true);
  assert.equal(alphaRow.previousAddress, "npm:@example-org/alpha@1.0.0");
  assert.equal(alphaRow.currentAddress, "npm:@example-org/alpha@1.0.0");
  assert.deepEqual(alphaRow.counts, {
    changed: 1,
    added: 0,
    removed: 0,
    unchanged: 1,
  });
  assert.deepEqual(alphaRow.tools, [
    {
      name: "search",
      status: "changed",
      previousFingerprint: fp("a"),
      currentFingerprint: fp("c"),
    },
    {
      name: "summarize",
      status: "unchanged",
      previousFingerprint: fp("b"),
      currentFingerprint: fp("b"),
    },
  ]);

  // server-offer-choice-return treats reordered tools as "tools-changed", while
  // server-offer-fingerprint-continuity compares per-tool fingerprint multisets.
  const betaRow = rowByServer.get("beta");
  assert.equal(betaRow.status, "unchanged");
  assert.equal(betaRow.sameAddress, true);
  assert.equal(betaRow.requiresFreshReview, false);
  assert.equal(betaRow.previousAddress, "npm:@example-org/beta@2.0.0");
  assert.equal(betaRow.currentAddress, "npm:@example-org/beta@2.0.0");
  assert.deepEqual(betaRow.counts, {
    changed: 0,
    added: 0,
    removed: 0,
    unchanged: 2,
  });

  // Namesake "search" tool on "gamma" stays unaffected.
  const gammaRow = rowByServer.get("gamma");
  assert.equal(gammaRow.status, "unchanged");
  assert.equal(gammaRow.sameAddress, true);
  assert.equal(gammaRow.requiresFreshReview, false);
  assert.equal(gammaRow.previousAddress, "npm:@example-org/gamma@1.5.0");
  assert.equal(gammaRow.currentAddress, "npm:@example-org/gamma@1.5.0");
  assert.deepEqual(gammaRow.tools, [
    {
      name: "search",
      status: "unchanged",
      previousFingerprint: fp("f"),
      currentFingerprint: fp("f"),
    },
  ]);

  // Previously declined unaffected server stays unchanged.
  const deltaRow = rowByServer.get("delta");
  assert.equal(deltaRow.status, "unchanged");
  assert.equal(deltaRow.sameAddress, true);
  assert.equal(deltaRow.requiresFreshReview, false);
  assert.equal(deltaRow.previousAddress, "npm:@example-org/delta@1.0.0");
  assert.equal(deltaRow.currentAddress, "npm:@example-org/delta@1.0.0");

  // Removed offer requires fresh review in both modules.
  const epsilonRow = rowByServer.get("epsilon");
  assert.equal(epsilonRow.status, "removed");
  assert.equal(epsilonRow.sameAddress, false);
  assert.equal(epsilonRow.requiresFreshReview, true);
  assert.equal(epsilonRow.previousAddress, "npm:@example-org/epsilon@3.0.0");
  assert.equal(epsilonRow.currentAddress, null);
  assert.deepEqual(epsilonRow.counts, {
    changed: 0,
    added: 0,
    removed: 1,
    unchanged: 0,
  });

  // Continuity view keeps every control unchecked and displays both fingerprints.
  const continuityHtml = renderPage(continuity.view);
  assert.doesNotMatch(continuityHtml, /\bchecked\b/);
  assert.match(continuityHtml, new RegExp(fp("a")));
  assert.match(continuityHtml, new RegExp(fp("c")));
  assert.match(continuityHtml, /npm:@example-org\/alpha@1\.0\.0/);
  assert.match(continuityHtml, /npm:@example-org\/epsilon@3\.0\.0/);
  assert.match(continuityHtml, /<code>search<\/code>/);
  assert.match(continuityHtml, /<code>deploy_check<\/code>/);
  assert.match(continuityHtml, /2 of 5 server offers changed\./);
});

test("offer that becomes blocked without an address is removed without disturbing declined or unchanged servers", () => {
  const previousServers = [
    packageServer("docs", "npm:@example-org/docs@1.0.0", [
      ["read_docs", fp("a")],
    ]),
    packageServer("notes", "npm:@example-org/notes@1.0.0", [
      ["read_notes", fp("b")],
    ]),
    packageServer("offline", "npm:@example-org/offline@1.0.0", [
      ["lookup", fp("c")],
    ]),
  ];
  const refreshedServers = [
    packageServer("docs", "npm:@example-org/docs@1.0.0", [
      ["read_docs", fp("a")],
    ]),
    packageServer("notes", "npm:@example-org/notes@1.0.0", [
      ["read_notes", fp("b")],
    ]),
    {
      kind: "tool",
      server: "offline",
      tools: [{ name: "lookup", fingerprint: fp("c") }],
    },
  ];

  const inspected = inspectServerOfferTools({
    belt: makeBelt(previousServers),
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [
      [0, "add"],
      [1, "refuse"],
      [2, "add"],
    ]),
    offerIndex: 2,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: makeBelt(refreshedServers),
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.carriedCount, 2);
  assert.deepEqual(returned.needsReview, []);
  assert.equal(returned.returnTarget, null);
  assert.deepEqual(decisionByServer(returned.choices), {
    docs: "add",
    notes: "refuse",
  });
  assert.deepEqual(returned.removed, [
    {
      server: "offline",
      destination: "npm:@example-org/offline@1.0.0",
      tools: ["lookup"],
      previousDecision: "add",
    },
  ]);
  assert.deepEqual(returned.plan.blocked, [
    { server: "offline", reason: "no-address" },
  ]);

  const continuity = serverOfferFingerprintContinuity({
    previousServers,
    currentServers: refreshedServers,
    known: [],
    previousChoices: inspected.choices,
  });
  const rowByServer = new Map(continuity.rows.map((row) => [row.server, row]));
  assert.equal(rowByServer.get("docs").status, "unchanged");
  assert.equal(rowByServer.get("notes").status, "unchanged");
  assert.equal(rowByServer.get("offline").status, "removed");
  assert.equal(rowByServer.get("offline").requiresFreshReview, true);

  const { announcement, main } = renderUpdate(continuity.view);
  assert.match(announcement, /1 server is currently blocked\./);
  assert.match(main, /offline<\/strong>: Blocked: no package or HTTPS address/);
});

test("return target follows a reordered tool group when offer indices move", () => {
  const previousBelt = makeBelt([
    packageServer("beta", "npm:@example-org/beta@2.0.0", [
      ["list_items", fp("d")],
      ["fetch_item", fp("e")],
    ]),
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      ["search", fp("a")],
    ]),
  ]);
  const refreshedBelt = makeBelt([
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      ["search", fp("a")],
    ]),
    packageServer("beta", "npm:@example-org/beta@2.0.0", [
      ["fetch_item", fp("e")],
      ["list_items", fp("d")],
    ]),
  ]);

  const inspected = inspectServerOfferTools({
    belt: previousBelt,
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [
      [0, "add"], // beta
      [1, "refuse"], // alpha
    ]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: refreshedBelt,
    known: [],
    state: inspected.state,
  });

  assert.equal(returned.carriedCount, 1);
  assert.deepEqual(decisionByServer(returned.choices), {
    alpha: "refuse",
    beta: "unanswered",
  });
  assert.deepEqual(returned.returnTarget, {
    index: 1,
    server: "beta",
    fieldName: "offer-1",
    decision: "unanswered",
  });
  assert.equal(returned.needsReview.length, 1);
  assert.equal(returned.needsReview[0].server, "beta");
  assert.equal(returned.needsReview[0].reason, "tools-changed");

  const html = renderPage(returned.view);
  assert.match(html, /Returned to Offer 2: beta \(unanswered\)\./);
  assert.match(html, /npm:@example-org\/beta@2\.0\.0/);
  assert.match(html, /<code>fetch_item<\/code>/);
  assert.match(html, /<code>list_items<\/code>/);
});

test("invalid inspection action leaves prior snapshots unchanged", () => {
  const belt = makeBelt([
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      ["search", fp("a")],
    ]),
  ]);
  const initial = openServerOfferChoiceScreen({ belt, known: [] });
  const before = structuredClone(initial.state);

  const invalid = inspectServerOfferTools({
    belt,
    known: [],
    values: formValues("unexpected-action", [[0, "add"]]),
    offerIndex: 0,
    state: initial.state,
  });

  assert.equal(invalid.screen, "inspect-tools");
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.proposedOnly, true);
  assert.deepEqual(invalid.state, before);
  assert.deepEqual(decisionByServer(invalid.choices), {
    alpha: "unanswered",
  });
});
