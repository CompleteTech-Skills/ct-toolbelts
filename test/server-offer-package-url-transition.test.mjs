import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const skill = {
  kind: "skill",
  name: "catalog-review",
  repo: "github.com/example-org/skills",
  path: "skills/catalog-review",
  commit: "0123456789abcdef0123456789abcdef01234567",
};
const installed = {
  kind: "tool",
  server: "reports",
  url: "https://reports.example.test/mcp",
  tools: [{ name: "read_report", fingerprint: `sha256:${"a".repeat(64)}` }],
};
const unchanged = {
  kind: "tool",
  server: "charts",
  package: "npm:@example-org/charts@2.1.0",
  tools: [{ name: "draw_chart", fingerprint: `sha256:${"b".repeat(64)}` }],
};
const program = {
  origin: { package: "npm:@example-org/catalog-cli@3.7.2" },
  action: {
    kind: "runs-program",
    package: "@example-org/catalog-cli",
    version: "3.7.2",
    command: ["npx", "--yes", "@example-org/catalog-cli@3.7.2"],
  },
};
const remote = {
  origin: { url: "https://catalog.example.test:8443/tools/mcp" },
  action: {
    kind: "contacts-address",
    url: "https://catalog.example.test:8443/tools/mcp",
    host: "catalog.example.test:8443",
  },
};

function revision(version, origin) {
  const catalog = {
    kind: "tool",
    server: "catalog",
    ...origin,
    tools: [
      { name: "find_entry", fingerprint: `sha256:${"c".repeat(64)}` },
      { name: "read_entry", fingerprint: `sha256:${"d".repeat(64)}` },
    ],
  };
  return structuredClone({
    format_version: 1,
    name: "review-catalog",
    version,
    items: [skill, unchanged, installed, catalog],
  });
}

function review(belt, known, expected) {
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  assert.deepEqual(plan, {
    present: ["reports"],
    blocked: [],
    offers: [
      {
        server: "charts",
        tools: ["draw_chart"],
        kind: "runs-program",
        package: "@example-org/charts",
        version: "2.1.0",
        command: ["npx", "--yes", "@example-org/charts@2.1.0"],
      },
      { server: "catalog", tools: ["find_entry", "read_entry"], ...expected },
    ],
  });
  return plan;
}

// The other offer still has a command, so check the disclosure within each fieldset.
function offerFields(page, action) {
  assert.ok(
    page.includes(`name="action" value="${SERVER_OFFER_REVIEW_ACTION}"`),
  );
  const fields = page.match(/<fieldset>.*?<\/fieldset>/gs);
  assert.equal(fields?.length, 2);
  const [charts, catalog] = fields;
  assert.match(charts, /<legend>Offer 1: charts<\/legend>/);
  assert.match(charts, /<code>@example-org\/charts@2\.1\.0<\/code>/);
  assert.match(charts, /<code>draw_chart<\/code>/);
  assert.match(catalog, /<legend>Offer 2: catalog<\/legend>/);
  assert.match(catalog, /<dt>Server<\/dt><dd>catalog<\/dd>/);
  assert.doesNotMatch(catalog, /<a\b|draw_chart|@example-org\/charts/);
  for (const [index, field] of fields.entries()) {
    assert.ok(
      field.includes(`name="${serverOfferFieldName(index)}" value="refuse"`),
    );
  }

  const tools = catalog.match(/<ul>(.*?)<\/ul>/s)?.[1];
  assert.equal(
    tools,
    "<li><code>find_entry</code></li><li><code>read_entry</code></li>",
  );
  if (action.kind === "runs-program") {
    assert.match(catalog, /Runs a program on this computer/);
    assert.match(
      catalog,
      /<dt>Package<\/dt><dd><code>@example-org\/catalog-cli<\/code>/,
    );
    assert.match(catalog, /<dt>Version<\/dt><dd><code>3\.7\.2<\/code>/);
    assert.match(catalog, /Command arguments .*not executed/);
    const args = catalog.match(/<ol>(.*?)<\/ol>/s)?.[1];
    assert.equal(
      args,
      action.command.map((arg) => `<li><code>${arg}</code></li>`).join(""),
    );
    assert.doesNotMatch(catalog, /Contacts|HTTPS|Host|catalog\.example\.test/i);
  } else {
    assert.match(catalog, /Contacts an HTTPS address/);
    assert.match(catalog, /HTTPS address .*not contacted/);
    assert.match(
      catalog,
      /<dt>Host<\/dt><dd><code>catalog\.example\.test:8443<\/code>/,
    );
    assert.ok(catalog.includes(`<dd><code>${action.url}</code></dd>`));
    assert.doesNotMatch(
      catalog,
      /Runs a program|Package|Version|Command|<ol>|npx|--yes|catalog-cli|3\.7\.2/i,
    );
  }
  return { charts, catalog };
}

for (const [first, next] of [
  [program, remote],
  [remote, program],
]) {
  test(`catalog changes from ${first.action.kind} to ${next.action.kind} without changing tools`, () => {
    const known = [{ server: "reports", url: installed.url }];
    const before = revision("1.0.0", first.origin);
    const after = revision("1.1.0", next.origin);
    const original = structuredClone({ before, after, known });
    const oldPlan = review(before, known, first.action);
    const oldFields = offerFields(
      renderPage(serverOfferDetailsView(oldPlan)),
      first.action,
    );
    assert.doesNotMatch(oldFields.catalog, / checked/);

    const refuseCatalog = {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(1)]: ["refuse"],
    };
    const prior = readServerOfferChoices(
      {
        ...refuseCatalog,
        [serverOfferFieldName(0)]: ["refuse"],
      },
      oldPlan,
    );
    assert.equal(prior.status, "proposed");
    assert.equal(prior.proposedOnly, true);
    assert.deepEqual(
      prior.choices.map((c) => c.decision),
      ["refuse", "refuse"],
    );

    const plan = review(after, known, next.action);
    const fresh = offerFields(
      renderPage(serverOfferDetailsView(plan)),
      next.action,
    );
    assert.equal(fresh.charts, oldFields.charts);
    assert.doesNotMatch(fresh.catalog, / checked/);

    // Only the unchanged offer can still show its earlier refusal.
    const carried = offerFields(
      renderPage(serverOfferDetailsView(plan, { choices: prior.choices })),
      next.action,
    );
    assert.match(carried.charts, /value="refuse" checked/);
    assert.match(carried.catalog, /Current proposed choice: Unanswered/);
    assert.doesNotMatch(carried.catalog, / checked/);

    const result = readServerOfferChoices(refuseCatalog, plan);
    assert.equal(result.status, "proposed");
    assert.equal(result.proposedOnly, true);
    assert.deepEqual(
      result.choices.map((c) => [c.server, c.kind, c.decision]),
      [
        ["charts", "runs-program", "unanswered"],
        ["catalog", next.action.kind, "refuse"],
      ],
    );
    assert.equal(result.choices[0].source, prior.choices[0].source);
    assert.notEqual(result.choices[1].source, prior.choices[1].source);

    const preview = serverOfferRemainderPreview({
      belt: after,
      known,
      values: refuseCatalog,
    });
    assert.equal(preview.status, "proposed");
    assert.equal(preview.proposedOnly, true);
    assert.deepEqual(preview.choices, result.choices);
    const page = renderPage(preview.view);
    const proposed = offerFields(page, next.action);
    assert.match(proposed.catalog, /value="refuse" checked/);
    assert.doesNotMatch(proposed.charts, / checked/);
    assert.deepEqual(preview.needsSetup, []);
    assert.deepEqual(
      preview.pending.map((p) => [p.status, p.offer]),
      [["unanswered", plan.offers[0]]],
    );
    assert.deepEqual(
      preview.excluded.map((e) => [e.server, e.reason, e.tools]),
      [["catalog", "refused", ["find_entry", "read_entry"]]],
    );
    assert.deepEqual(preview.remainder.items, [skill, installed]);
    assert.deepEqual(
      preview.skills.map((s) => s.name),
      ["catalog-review"],
    );
    assert.deepEqual(preview.available, [
      { itemIndex: 2, server: "reports", tool: "read_report" },
    ]);

    const skills = page.match(
      /<h2>Skills remaining<\/h2>(.*?)<\/section>/s,
    )?.[1];
    const tools = page.match(/<h2>Available tools<\/h2>(.*?)<\/section>/s)?.[1];
    assert.match(skills, /<strong>catalog-review<\/strong>/);
    assert.match(tools, /<strong>reports<\/strong>: <code>read_report<\/code>/);
    assert.doesNotMatch(tools, /find_entry|read_entry|draw_chart/);
    assert.deepEqual({ before, after, known }, original);
  });
}
