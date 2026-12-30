import test from "node:test";
import assert from "node:assert/strict";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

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

function httpsServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function formValues(plan, decisions) {
  return {
    action: [SERVER_OFFER_REVIEW_ACTION],
    ...Object.fromEntries(
      plan.offers.flatMap((offer, index) =>
        decisions[offer.server] === undefined
          ? []
          : [[serverOfferFieldName(index), [decisions[offer.server]]]],
      ),
    ),
  };
}

test("revised server choices rebuild only the latest hypothetical remainder", () => {
  const belt = {
    format_version: 1,
    name: "server-choice-revisions",
    version: "1.0.0",
    description: "Synthetic server choice revision fixture.",
    license: "CC-BY-4.0",
    tasks: ["review hypothetical server offers"],
    category: "testing-and-quality",
    items: [
      skill("first-skill"),
      packageServer("usable", "npm:@example-org/usable@1.0.0", [
        "usable_read",
        "usable_search",
      ]),
      skill("middle-skill"),
      packageServer("package-offer", "npm:@example-org/package@2.3.4", [
        "package_read",
        "package_write",
      ]),
      httpsServer("https-offer", "https://offers.example.test/mcp", [
        "https_lookup",
        "https_status",
      ]),
      skill("last-skill"),
    ],
  };
  const originalBelt = structuredClone(belt);
  const known = [
    { server: "usable", package: "npm:@example-org/usable@1.0.0" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  assert.deepEqual(
    plan.offers.map(({ server, kind, tools }) => ({ server, kind, tools })),
    [
      {
        server: "package-offer",
        kind: "runs-program",
        tools: ["package_read", "package_write"],
      },
      {
        server: "https-offer",
        kind: "contacts-address",
        tools: ["https_lookup", "https_status"],
      },
    ],
  );
  const originalPlan = structuredClone(plan);

  const untouched = readServerOfferChoices(
    { action: [SERVER_OFFER_REVIEW_ACTION] },
    plan,
  );
  assert.equal(untouched.status, "proposed");
  assert.deepEqual(
    untouched.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "package-offer", decision: "unanswered" },
      { server: "https-offer", decision: "unanswered" },
    ],
  );
  const untouchedView = structuredClone(untouched.view);

  const firstEdit = readServerOfferChoices(
    formValues(plan, { "package-offer": "refuse" }),
    plan,
  );
  assert.equal(firstEdit.status, "proposed");
  assert.deepEqual(
    firstEdit.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "package-offer", decision: "refuse" },
      { server: "https-offer", decision: "unanswered" },
    ],
  );
  const firstEditView = structuredClone(firstEdit.view);

  const latest = readServerOfferChoices(
    formValues(plan, {
      "package-offer": "add",
      "https-offer": "refuse",
    }),
    plan,
  );
  assert.equal(latest.status, "proposed");
  assert.deepEqual(
    latest.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "package-offer", decision: "add" },
      { server: "https-offer", decision: "refuse" },
    ],
  );

  const remainder = buildServerRefusalRemainder({
    belt,
    known,
    answers: new Map(
      latest.choices.map(({ server, decision }) => [server, decision]),
    ),
  });

  assert.deepEqual(
    remainder.presentServers.map(({ server, tools }) => ({ server, tools })),
    [{ server: "usable", tools: ["usable_read", "usable_search"] }],
  );
  assert.deepEqual(
    remainder.needsSetup.map(({ server, status, installed, tools }) => ({
      server,
      status,
      installed,
      tools,
    })),
    [
      {
        server: "package-offer",
        status: "needs-setup",
        installed: false,
        tools: ["package_read", "package_write"],
      },
    ],
  );
  assert.deepEqual(
    remainder.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "https-offer",
        reason: "refused",
        tools: ["https_lookup", "https_status"],
      },
    ],
  );
  assert.deepEqual(remainder.pendingOffers, []);
  assert.deepEqual(remainder.preservedSkills, [
    "first-skill",
    "middle-skill",
    "last-skill",
  ]);
  assert.deepEqual(
    remainder.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    [
      "skill:first-skill",
      "server:usable",
      "skill:middle-skill",
      "skill:last-skill",
    ],
  );

  assert.deepEqual(plan, originalPlan);
  assert.deepEqual(untouched.view, untouchedView);
  assert.deepEqual(firstEdit.view, firstEditView);
  assert.deepEqual(belt, originalBelt);
});
