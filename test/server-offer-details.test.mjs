import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";

test("renders package and URL offers distinctly with actual tools and details", () => {
  const plan = planServerOffers(
    [
      {
        server: "local-tool",
        package: "npm:@example-org/tool@1.2.3",
        tools: [{ name: "read_file" }, { name: "list_files" }],
      },
      {
        server: "container-tool",
        package: "oci:registry.example/team/worker@2.0.0",
        tools: [{ name: "run_check" }],
      },
      {
        server: "remote-docs",
        url: "https://docs.example.test/mcp",
        tools: [{ name: "search_docs" }],
      },
    ],
    [],
  );

  const view = serverOfferDetailsView(plan);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(view.title, "Review missing servers");
  assert.match(update.announcement ?? "", /3 missing servers/);

  // Package offers are clearly distinguished as running a program.
  assert.match(html, /Runs a program on this computer/);
  assert.ok(html.includes("local-tool"));
  assert.ok(html.includes("@example-org/tool"));
  assert.ok(html.includes("1.2.3"));
  assert.ok(html.includes("read_file"));
  assert.ok(html.includes("list_files"));
  assert.ok(html.includes("<code>npx</code>"));
  assert.ok(html.includes("<code>--yes</code>"));
  assert.ok(html.includes("<code>@example-org/tool@1.2.3</code>"));

  // OCI package offer details come directly from ServerOffer.
  assert.ok(html.includes("container-tool"));
  assert.ok(html.includes("registry.example/team/worker"));
  assert.ok(html.includes("2.0.0"));
  assert.ok(html.includes("run_check"));
  assert.ok(html.includes("<code>docker</code>"));
  assert.ok(html.includes("<code>registry.example/team/worker:2.0.0</code>"));

  // URL offer is clearly distinguished as contacting an HTTPS destination.
  assert.match(html, /Contacts an HTTPS address/);
  assert.ok(html.includes("remote-docs"));
  assert.ok(html.includes("https://docs.example.test/mcp"));
  assert.ok(html.includes("docs.example.test"));
  assert.ok(html.includes("search_docs"));

  // Destination URL is displayed as inert text, never as a clickable link.
  assert.equal(html.includes('href="https://docs.example.test/mcp"'), false);

  // Separate radio groups for each offer, none pre-selected.
  assert.ok(html.includes(`name="${serverOfferFieldName(0)}"`));
  assert.ok(html.includes(`name="${serverOfferFieldName(1)}"`));
  assert.ok(html.includes(`name="${serverOfferFieldName(2)}"`));
  assert.equal(html.includes(" checked"), false);

  // No credentials, permission grants, installations, server contact, or settings changes.
  assert.equal(html.includes('type="password"'), false);
  assert.match(html, /proposed choice only/i);
  assert.match(html, /no keys or credentials/i);
  assert.match(html, /no agent settings/i);
});

test("displays command arguments and offer text as inert escaped text", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "weird-<server>\u202e",
        tools: ["tool;rm -rf /"],
        kind: "runs-program",
        package: "@scope/pkg",
        version: "1.0.0",
        command: [
          "npx",
          "--arg=$(whoami)",
          "a && b | <script>alert(1)</script>\u0007\n",
        ],
      },
    ],
    blocked: [],
  };

  const html = renderPage(serverOfferDetailsView(plan));

  assert.ok(html.includes("weird-&lt;server&gt;"));
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.ok(html.includes("<code>tool;rm -rf /</code>"));
  assert.ok(html.includes("<code>--arg=$(whoami)</code>"));
  assert.ok(
    html.includes(
      "<code>a &amp;&amp; b | &lt;script&gt;alert(1)&lt;/script&gt;</code>",
    ),
  );
  assert.equal(html.includes("<script>alert(1)</script>"), false);
});

test("explains blocked entries separately from servers already present", () => {
  const plan = planServerOffers(
    [
      { server: "existing-ok", package: "npm:one@1.0.0", tools: [] },
      { server: "existing-ok", package: "npm:two@1.0.0", tools: [] },
      { server: "missing-addr", tools: [{ name: "t" }] },
      { server: "bad-addr", url: "http://insecure.example.test", tools: [] },
    ],
    [{ server: "existing-ok", package: "npm:one@1.0.0" }],
  );

  const html = renderPage(serverOfferDetailsView(plan));

  const presentIdx = html.indexOf("Already present");
  const blockedIdx = html.indexOf("Blocked servers");
  const offersIdx = html.indexOf("Missing servers");

  assert.ok(offersIdx >= 0);
  assert.ok(blockedIdx > offersIdx);
  assert.ok(presentIdx > blockedIdx);

  const blockedSection = html.slice(blockedIdx, presentIdx);
  const presentSection = html.slice(presentIdx);

  assert.ok(presentSection.includes("existing-ok"));
  assert.match(presentSection, /already configured/i);

  assert.ok(blockedSection.includes("existing-ok"));
  assert.match(
    blockedSection,
    /already uses this name with a different address/i,
  );

  assert.ok(blockedSection.includes("missing-addr"));
  assert.match(blockedSection, /no package or HTTPS address was provided/i);

  assert.ok(blockedSection.includes("bad-addr"));
  assert.match(blockedSection, /not valid or is ambiguous/i);
});

test("handles refusal on one offer while keeping another offer available", () => {
  const plan = planServerOffers(
    [
      {
        server: "first",
        package: "npm:first@1.0.0",
        tools: [{ name: "alpha" }],
      },
      {
        server: "second",
        url: "https://second.example.test/mcp",
        tools: [{ name: "beta" }],
      },
    ],
    [],
  );

  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
      [serverOfferFieldName(1)]: ["add"],
    },
    plan,
  );

  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.equal(result.hasRefused, true);
  assert.equal(result.hasUnanswered, false);
  assert.deepEqual(result.choices, [
    {
      index: 0,
      server: "first",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "refuse",
    },
    {
      index: 1,
      server: "second",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "add",
    },
  ]);

  const html = renderPage(result.view);
  // Both offers remain rendered as separate selectable fieldsets.
  assert.ok(html.includes(`name="${serverOfferFieldName(0)}"`));
  assert.ok(html.includes(`name="${serverOfferFieldName(1)}"`));
  assert.match(html, /Current proposed choice: Do not add/i);
  assert.match(html, /Current proposed choice: Propose adding/i);
});

test("leaves an unanswered offer unanswered and keeps it available after refusing another", () => {
  const plan = planServerOffers(
    [
      {
        server: "refused-server",
        package: "npm:refused@1.0.0",
        tools: [],
      },
      {
        server: "pending-server",
        url: "https://pending.example.test/mcp",
        tools: [{ name: "query" }],
      },
    ],
    [],
  );

  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
    },
    plan,
  );

  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.equal(result.hasRefused, true);
  assert.equal(result.hasUnanswered, true);
  assert.deepEqual(result.choices, [
    {
      index: 0,
      server: "refused-server",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "refuse",
    },
    {
      index: 1,
      server: "pending-server",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "unanswered",
    },
  ]);

  const html = renderPage(result.view);
  assert.ok(html.includes("pending-server"));
  assert.ok(html.includes("<code>query</code>"));
  assert.match(html, /Current proposed choice: Unanswered/i);
  assert.match(html, /1 offer still unanswered/i);
});

test("rejects invalid action values and never treats invalid choices as add", () => {
  const plan = planServerOffers(
    [
      { server: "one", package: "npm:one@1.0.0", tools: [] },
      { server: "two", url: "https://two.example.test/mcp", tools: [] },
    ],
    [],
  );

  const wrongAction = readServerOfferChoices(
    {
      action: ["wrong-action"],
      [serverOfferFieldName(0)]: ["add"],
    },
    plan,
  );
  assert.equal(wrongAction.status, "invalid");
  assert.equal(wrongAction.proposedOnly, true);
  assert.deepEqual(
    wrongAction.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );

  const badChoices = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["yes"],
      [serverOfferFieldName(1)]: ["add", "refuse"],
    },
    plan,
  );
  assert.equal(badChoices.status, "invalid");
  assert.equal(badChoices.proposedOnly, true);
  assert.deepEqual(badChoices.invalidFields, [
    serverOfferFieldName(0),
    serverOfferFieldName(1),
  ]);
  assert.deepEqual(
    badChoices.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );

  const nonObject = readServerOfferChoices(null, plan);
  assert.equal(nonObject.status, "invalid");
  assert.equal(nonObject.proposedOnly, true);
});
