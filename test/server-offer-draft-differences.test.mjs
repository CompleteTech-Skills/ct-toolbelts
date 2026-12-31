import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferDraftDifferences } from "../packages/picker/src/server-offer-draft-differences.ts";

function draft(plan, fields) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, value] of fields)
    values[serverOfferFieldName(index)] = value;
  return readServerOfferChoices(values, plan);
}

function compare(plan, before, after) {
  const result = serverOfferDraftDifferences(
    { plan, choices: before.choices },
    { plan, choices: after.choices },
  );
  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  return { result, html: renderPage(result.view) };
}

test("shows newly refused, withdrawn, unchanged and unanswered offers with exact details", () => {
  const plan = planServerOffers(
    [
      {
        server: "new-refusal",
        package: "npm:@sample/refusal@3.2.1",
        tools: [{ name: "run_report" }],
      },
      {
        server: "withdrawn",
        url: "https://withdrawn.example.test/mcp",
        tools: [{ name: "fetch_item" }],
      },
      {
        server: "steady",
        package: "npm:steady@7.0.0",
        tools: [{ name: "steady_tool" }],
      },
      {
        server: "pending",
        url: "https://pending.example.test/v1",
        tools: [{ name: "pending_tool" }],
      },
    ],
    [],
  );
  const before = draft(plan, [
    [0, ["add"]],
    [1, ["add"]],
    [2, ["refuse"]],
  ]);
  const after = draft(plan, [
    [0, ["refuse"]],
    [1, []],
    [2, ["refuse"]],
  ]);
  const { html } = compare(plan, before, after);

  assert.match(html, /Newly refused/);
  assert.match(html, /Withdrawn proposal/);
  assert.match(html, /Unchanged answer/);
  assert.match(html, /Unanswered/);
  assert.match(html, /npm:@sample\/refusal@3\.2\.1/);
  assert.match(html, /https:\/\/withdrawn\.example\.test\/mcp/);
  assert.match(html, /npm:steady@7\.0\.0/);
  assert.match(html, /run_report/);
  assert.match(html, /fetch_item/);
  assert.match(html, /steady_tool/);
  assert.match(html, /pending_tool/);
});

test("keeps offers sharing an address separate and follows offer identity after row reordering", () => {
  const plan = planServerOffers(
    [
      {
        server: "first-name",
        package: "npm:shared@1.0.0",
        tools: [{ name: "first_tool" }],
      },
      {
        server: "second-name",
        package: "npm:shared@1.0.0",
        tools: [{ name: "second_tool" }],
      },
    ],
    [],
  );
  const before = draft(plan, [
    [0, ["add"]],
    [1, ["add"]],
  ]);
  const reordered = { ...before, choices: [...before.choices].reverse() };
  const after = draft(plan, [
    [0, ["refuse"]],
    [1, ["add"]],
  ]);
  const { result, html } = compare(plan, reordered, after);

  assert.deepEqual(
    result.rows.map((row) => row.server),
    ["first-name", "second-name"],
  );
  assert.equal(result.rows[0].change, "newly-refused");
  assert.equal(result.rows[1].change, "unchanged-answer");
  assert.match(html, /first-name/);
  assert.match(html, /second-name/);
  assert.match(html, /first_tool/);
  assert.match(html, /second_tool/);
});

test("requires drafts from the same request and asks for a fresh review after an address change", () => {
  const firstPlan = planServerOffers(
    [
      {
        server: "reviewed",
        url: "https://one.example.test/mcp",
        tools: [{ name: "lookup" }],
      },
    ],
    [],
  );
  const changedPlan = planServerOffers(
    [
      {
        server: "reviewed",
        url: "https://two.example.test/mcp",
        tools: [{ name: "lookup" }],
      },
    ],
    [],
  );
  const first = draft(firstPlan, [[0, ["add"]]]);
  const second = draft(changedPlan, [[0, ["refuse"]]]);
  const result = serverOfferDraftDifferences(
    { plan: firstPlan, choices: first.choices },
    { plan: changedPlan, choices: second.choices },
  );

  assert.equal(result.status, "invalid");
  assert.match(result.message, /fresh review/i);
  assert.match(renderPage(result.view), /two\.example\.test/);
});

test("invalid submission keeps valid choices in its proposed comparison", () => {
  const plan = planServerOffers(
    [
      {
        server: "valid",
        package: "npm:valid@1.0.0",
        tools: [{ name: "valid_tool" }],
      },
      {
        server: "bad",
        url: "https://bad.example.test/mcp",
        tools: [{ name: "bad_tool" }],
      },
    ],
    [],
  );
  const before = draft(plan, [
    [0, ["add"]],
    [1, ["add"]],
  ]);
  const after = draft(plan, [
    [0, ["refuse"]],
    [1, ["bad-value"]],
  ]);
  const { result, html } = compare(plan, before, after);

  assert.equal(after.status, "invalid");
  assert.equal(result.rows[0].change, "newly-refused");
  assert.equal(result.rows[1].change, "withdrawn-proposal");
  assert.match(html, /valid_tool/);
  assert.match(html, /bad_tool/);
});
