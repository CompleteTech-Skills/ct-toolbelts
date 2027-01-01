import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferCommandReading } from "../packages/picker/src/server-offer-command-reading.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferDraftDifferences } from "../packages/picker/src/server-offer-draft-differences.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

function makeBelt({
  packageSpec = "npm:@example/alpha@1.2.3",
  includeSkill = true,
} = {}) {
  const items = [];
  if (includeSkill) {
    items.push({
      kind: "skill",
      name: "review-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/review-skill",
      commit: "0123456789abcdef0123456789abcdef01234567",
    });
  }
  items.push(
    {
      kind: "tool",
      server: "pkg-alpha",
      package: packageSpec,
      tools: [{ name: "shared_tool" }, { name: "alpha_only" }],
    },
    {
      kind: "tool",
      server: "web-beta",
      url: "https://beta.example.test/mcp",
      tools: [{ name: "shared_tool" }, { name: "beta_only" }],
    },
    {
      kind: "tool",
      server: "blocked-gamma",
      tools: [{ name: "blocked_tool" }],
    },
  );
  return {
    format_version: 1,
    name: "draft-command-consistency-belt",
    version: "1.0.0",
    description: "Synthetic belt for draft command consistency checks.",
    license: "CC-BY-4.0",
    tasks: ["verify command reading matches draft choices"],
    category: "testing-and-quality",
    items,
  };
}

function makePlan(belt, known = []) {
  return planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
}

function formValues(entries) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, value] of entries) {
    values[serverOfferFieldName(index)] = value;
  }
  return values;
}

function readDraft(plan, entries) {
  return readServerOfferChoices(formValues(entries), plan);
}

function assertCommandReadingMatchesPlan(plan, expectedVersion) {
  const reading = serverOfferCommandReading(plan);
  const html = renderNodes([reading]);

  assert.match(
    html,
    new RegExp(
      `Offer 1: pkg-alpha[\\s\\S]*?Package: <code>@example\\/alpha<\\/code>`,
    ),
  );
  assert.match(
    html,
    new RegExp(
      `Version: <code>${expectedVersion.replaceAll(".", "\\.")}<\\/code>`,
    ),
  );
  assert.match(
    html,
    new RegExp(
      `Executable: <code>npx<\\/code>[\\s\\S]*?Argument 1: <code>--yes<\\/code>[\\s\\S]*?Argument 2: <code>@example\\/alpha@${expectedVersion.replaceAll(".", "\\.")}<\\/code>`,
    ),
  );
  assert.match(
    html,
    /Offer 2: web-beta[\s\S]*?HTTPS address: <code>https:\/\/beta\.example\.test\/mcp<\/code>/,
  );
  assert.doesNotMatch(
    html,
    /Offer 2: web-beta[\s\S]*?Proposed program invocation/,
  );
  assert.match(html, /<code>shared_tool<\/code>/);
  assert.match(html, /<code>alpha_only<\/code>/);
  assert.match(html, /<code>beta_only<\/code>/);
  assert.match(
    html,
    /Blocked servers[\s\S]*?blocked-gamma: blocked \(no-address\)/,
  );
  assert.doesNotMatch(html, /<button|type="button"|copy to run/i);
  return html;
}

test("command reading, draft differences, and remainder preview agree on the same synthetic plan", () => {
  const belt = makeBelt();
  const plan = makePlan(belt);

  assert.deepEqual(plan.present, []);
  assert.equal(plan.offers.length, 2);
  assert.deepEqual(plan.blocked, [
    { server: "blocked-gamma", reason: "no-address" },
  ]);

  assertCommandReadingMatchesPlan(plan, "1.2.3");

  const baseline = readDraft(plan, [
    [0, ["add"]],
    [1, ["add"]],
  ]);
  assert.equal(baseline.status, "proposed");
  assert.equal(baseline.proposedOnly, true);

  const diff = serverOfferDraftDifferences(
    { plan, choices: baseline.choices },
    { plan, choices: baseline.choices },
  );
  assert.equal(diff.status, "proposed");
  assert.equal(diff.proposedOnly, true);
  assert.deepEqual(
    diff.rows.map((row) => ({
      index: row.index,
      server: row.server,
      address: row.address,
      tools: row.tools,
      change: row.change,
    })),
    [
      {
        index: 0,
        server: "pkg-alpha",
        address: "npm:@example/alpha@1.2.3",
        tools: ["shared_tool", "alpha_only"],
        change: "unchanged-answer",
      },
      {
        index: 1,
        server: "web-beta",
        address: "https://beta.example.test/mcp",
        tools: ["shared_tool", "beta_only"],
        change: "unchanged-answer",
      },
    ],
  );

  const preview = serverOfferRemainderPreview({
    belt,
    known: [],
    values: formValues([
      [0, ["add"]],
      [1, ["add"]],
    ]),
  });
  assert.equal(preview.status, "proposed");
  assert.equal(preview.proposedOnly, true);
  assert.equal(preview.emptyRemainder, false);
  assert.equal(preview.skills.length, 1);
  assert.equal(preview.skills[0]?.name, "review-skill");
  assert.deepEqual(preview.available, []);
  assert.deepEqual(preview.pending, []);
  assert.deepEqual(
    preview.needsSetup.map((entry) => ({
      server: entry.server,
      tools: entry.tools,
    })),
    [
      { server: "pkg-alpha", tools: ["shared_tool", "alpha_only"] },
      { server: "web-beta", tools: ["shared_tool", "beta_only"] },
    ],
  );
  assert.deepEqual(
    preview.excluded.map((entry) => ({
      server: entry.server,
      reason: entry.reason,
      tools: entry.tools,
    })),
    [
      {
        server: "blocked-gamma",
        reason: "no-address",
        tools: ["blocked_tool"],
      },
    ],
  );

  const diffHtml = renderPage(diff.view);
  const previewHtml = renderPage(preview.view);
  for (const token of [
    "pkg-alpha",
    "web-beta",
    "https://beta.example.test/mcp",
    "shared_tool",
    "alpha_only",
    "beta_only",
  ]) {
    assert.ok(diffHtml.includes(token), `expected ${token} in diff HTML`);
    assert.ok(previewHtml.includes(token), `expected ${token} in preview HTML`);
  }
  assert.ok(diffHtml.includes("npm:@example/alpha@1.2.3"));
  assert.ok(previewHtml.includes("@example/alpha@1.2.3"));
  assert.ok(previewHtml.includes("blocked-gamma"));
  assert.ok(previewHtml.includes("no-address"));
});

test("changing one decision at a time keeps explanatory text, server identity, and remainder preview aligned", () => {
  const belt = makeBelt();
  const plan = makePlan(belt);
  assertCommandReadingMatchesPlan(plan, "1.2.3");

  // Baseline: both proposed to add.
  const step0Values = formValues([
    [0, ["add"]],
    [1, ["add"]],
  ]);
  const step0 = readServerOfferChoices(step0Values, plan);

  // Step 1: refuse only pkg-alpha; web-beta remains add and keeps overlapping shared_tool.
  const step1Values = formValues([
    [0, ["refuse"]],
    [1, ["add"]],
  ]);
  const step1 = readServerOfferChoices(step1Values, plan);
  const diff1 = serverOfferDraftDifferences(
    { plan, choices: step0.choices },
    { plan, choices: step1.choices },
  );
  assert.equal(diff1.status, "proposed");
  assert.deepEqual(
    diff1.rows.map((row) => ({
      server: row.server,
      previous: row.previous,
      current: row.current,
      change: row.change,
    })),
    [
      {
        server: "pkg-alpha",
        previous: "add",
        current: "refuse",
        change: "newly-refused",
      },
      {
        server: "web-beta",
        previous: "add",
        current: "add",
        change: "unchanged-answer",
      },
    ],
  );
  const diff1Html = renderPage(diff1.view);
  assert.match(diff1Html, /pkg-alpha[\s\S]*?Newly refused/);
  assert.match(diff1Html, /web-beta[\s\S]*?Unchanged answer/);

  const preview1 = serverOfferRemainderPreview({
    belt,
    known: [],
    values: step1Values,
  });
  assert.equal(preview1.status, "proposed");
  assert.deepEqual(
    preview1.excluded.map((entry) => [entry.server, entry.reason, entry.tools]),
    [
      ["pkg-alpha", "refused", ["shared_tool", "alpha_only"]],
      ["blocked-gamma", "no-address", ["blocked_tool"]],
    ],
  );
  assert.deepEqual(
    preview1.needsSetup.map((entry) => [entry.server, entry.tools]),
    [["web-beta", ["shared_tool", "beta_only"]]],
  );
  assert.deepEqual(preview1.pending, []);
  assert.equal(preview1.skills.length, 1);

  // Step 2: leave web-beta unanswered; pkg-alpha stays refused.
  const step2Values = formValues([
    [0, ["refuse"]],
    [1, []],
  ]);
  const step2 = readServerOfferChoices(step2Values, plan);
  const diff2 = serverOfferDraftDifferences(
    { plan, choices: step1.choices },
    { plan, choices: step2.choices },
  );
  assert.equal(diff2.status, "proposed");
  assert.deepEqual(
    diff2.rows.map((row) => ({
      server: row.server,
      previous: row.previous,
      current: row.current,
      change: row.change,
    })),
    [
      {
        server: "pkg-alpha",
        previous: "refuse",
        current: "refuse",
        change: "unchanged-answer",
      },
      {
        server: "web-beta",
        previous: "add",
        current: "unanswered",
        change: "withdrawn-proposal",
      },
    ],
  );
  const diff2Html = renderPage(diff2.view);
  assert.match(diff2Html, /pkg-alpha[\s\S]*?Unchanged answer/);
  assert.match(diff2Html, /web-beta[\s\S]*?Withdrawn proposal/);

  const preview2 = serverOfferRemainderPreview({
    belt,
    known: [],
    values: step2Values,
  });
  assert.equal(preview2.status, "proposed");
  assert.deepEqual(
    preview2.excluded.map((entry) => [entry.server, entry.reason]),
    [
      ["pkg-alpha", "refused"],
      ["blocked-gamma", "no-address"],
    ],
  );
  assert.deepEqual(
    preview2.pending.map((entry) => [entry.server, entry.tools]),
    [["web-beta", ["shared_tool", "beta_only"]]],
  );
  assert.deepEqual(preview2.needsSetup, []);
  assert.equal(preview2.skills.length, 1);

  // Step 3: withdraw pkg-alpha refusal to unanswered; both offers are unanswered.
  const step3Values = formValues([
    [0, []],
    [1, []],
  ]);
  const step3 = readServerOfferChoices(step3Values, plan);
  const diff3 = serverOfferDraftDifferences(
    { plan, choices: step2.choices },
    { plan, choices: step3.choices },
  );
  assert.equal(diff3.status, "proposed");
  assert.deepEqual(
    diff3.rows.map((row) => ({
      server: row.server,
      previous: row.previous,
      current: row.current,
      change: row.change,
    })),
    [
      {
        server: "pkg-alpha",
        previous: "refuse",
        current: "unanswered",
        change: "unanswered",
      },
      {
        server: "web-beta",
        previous: "unanswered",
        current: "unanswered",
        change: "unanswered",
      },
    ],
  );

  const preview3 = serverOfferRemainderPreview({
    belt,
    known: [],
    values: step3Values,
  });
  assert.equal(preview3.status, "proposed");
  assert.deepEqual(
    preview3.pending.map((entry) => [entry.server, entry.tools]),
    [
      ["pkg-alpha", ["shared_tool", "alpha_only"]],
      ["web-beta", ["shared_tool", "beta_only"]],
    ],
  );
  assert.deepEqual(
    preview3.excluded.map((entry) => [entry.server, entry.reason]),
    [["blocked-gamma", "no-address"]],
  );
  assert.deepEqual(preview3.needsSetup, []);
  assert.equal(preview3.skills.length, 1);
});

test("replacing the package version between drafts never applies an earlier choice to the new proposal", () => {
  const earlierBelt = makeBelt({ packageSpec: "npm:@example/alpha@1.2.3" });
  const updatedBelt = makeBelt({ packageSpec: "npm:@example/alpha@1.2.4" });
  const earlierPlan = makePlan(earlierBelt);
  const updatedPlan = makePlan(updatedBelt);

  const earlierReadingHtml = assertCommandReadingMatchesPlan(
    earlierPlan,
    "1.2.3",
  );
  const updatedReadingHtml = assertCommandReadingMatchesPlan(
    updatedPlan,
    "1.2.4",
  );
  assert.equal(earlierReadingHtml.includes("1.2.4"), false);
  assert.equal(updatedReadingHtml.includes("1.2.3"), false);

  const earlierDraft = readDraft(earlierPlan, [
    [0, ["add"]],
    [1, ["refuse"]],
  ]);
  const updatedDraft = readDraft(updatedPlan, [
    [0, []],
    [1, []],
  ]);

  // Comparing drafts across changed package versions is refused.
  const crossVersion = serverOfferDraftDifferences(
    { plan: earlierPlan, choices: earlierDraft.choices },
    { plan: updatedPlan, choices: updatedDraft.choices },
  );
  assert.equal(crossVersion.status, "invalid");
  assert.equal(crossVersion.proposedOnly, true);
  assert.match(crossVersion.message, /fresh review/i);

  const crossVersionHtml = renderPage(crossVersion.view);
  assert.ok(crossVersionHtml.includes("1.2.4"));
  assert.equal(crossVersionHtml.includes("1.2.3"), false);
  assert.equal(crossVersionHtml.includes("checked"), false);
  assert.equal(crossVersionHtml.includes("Current proposed choice:"), false);

  // Re-rendering the updated plan with the earlier draft's choices ignores pkg-alpha's old choice.
  const rerenderedUpdated = renderPage(
    serverOfferDetailsView(updatedPlan, { choices: earlierDraft.choices }),
  );
  const alphaFieldset =
    rerenderedUpdated.match(
      /<fieldset>[\s\S]*?Offer 1: pkg-alpha[\s\S]*?<\/fieldset>/,
    )?.[0] ?? "";
  assert.ok(alphaFieldset.includes("1.2.4"));
  assert.equal(alphaFieldset.includes("1.2.3"), false);
  assert.match(alphaFieldset, /Current proposed choice: Unanswered/);
  assert.equal(alphaFieldset.includes("checked"), false);

  // The unchanged HTTPS offer (web-beta) still matches its own source identity.
  const betaFieldset =
    rerenderedUpdated.match(
      /<fieldset>[\s\S]*?Offer 2: web-beta[\s\S]*?<\/fieldset>/,
    )?.[0] ?? "";
  assert.match(betaFieldset, /Current proposed choice: Do not add/);
});

test("invalid submissions are treated as unanswered rather than add, and refusing all offers without skills yields an empty remainder", () => {
  const belt = makeBelt({ includeSkill: false });
  const plan = makePlan(belt);

  const baseline = readDraft(plan, [
    [0, ["add"]],
    [1, ["add"]],
  ]);
  const invalidValues = formValues([
    [0, ["approve-all"]],
    [1, ["refuse"]],
  ]);
  const invalidDraft = readServerOfferChoices(invalidValues, plan);
  assert.equal(invalidDraft.status, "invalid");
  assert.equal(invalidDraft.proposedOnly, true);
  assert.deepEqual(invalidDraft.invalidFields, ["offer-0"]);
  assert.equal(invalidDraft.choices[0]?.decision, "unanswered");
  assert.equal(invalidDraft.choices[1]?.decision, "refuse");

  const diff = serverOfferDraftDifferences(
    { plan, choices: baseline.choices },
    { plan, choices: invalidDraft.choices },
  );
  assert.equal(diff.status, "proposed");
  assert.deepEqual(
    diff.rows.map((row) => [row.server, row.current, row.change]),
    [
      ["pkg-alpha", "unanswered", "withdrawn-proposal"],
      ["web-beta", "refuse", "newly-refused"],
    ],
  );

  const invalidPreview = serverOfferRemainderPreview({
    belt,
    known: [],
    values: invalidValues,
  });
  assert.equal(invalidPreview.status, "invalid");
  assert.equal(invalidPreview.proposedOnly, true);
  assert.equal(invalidPreview.choices[0]?.decision, "unanswered");

  const refusedAllPreview = serverOfferRemainderPreview({
    belt,
    known: [],
    values: formValues([
      [0, ["refuse"]],
      [1, ["refuse"]],
    ]),
  });
  assert.equal(refusedAllPreview.status, "proposed");
  assert.equal(refusedAllPreview.proposedOnly, true);
  assert.equal(refusedAllPreview.emptyRemainder, true);
  assert.deepEqual(refusedAllPreview.skills, []);
  assert.deepEqual(refusedAllPreview.available, []);
  assert.deepEqual(refusedAllPreview.pending, []);
  assert.deepEqual(refusedAllPreview.needsSetup, []);
  assert.deepEqual(
    refusedAllPreview.excluded.map((entry) => [entry.server, entry.reason]),
    [
      ["pkg-alpha", "refused"],
      ["web-beta", "refused"],
      ["blocked-gamma", "no-address"],
    ],
  );
  assert.match(renderPage(refusedAllPreview.view), /Empty remainder/);
});
