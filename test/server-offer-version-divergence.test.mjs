import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { reviewServerOfferVersionDivergence } from "../packages/picker/src/server-offer-version-divergence.ts";

const packageRow = (server, spec, ...tools) => ({
  server,
  package: spec,
  tools: tools.map((name) => ({ name })),
});
const httpsRow = (server, url, ...tools) => ({
  server,
  url,
  tools: tools.map((name) => ({ name })),
});

function choices(plan, fields) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, decision] of fields) {
    values[serverOfferFieldName(index)] =
      decision === undefined ? [] : [decision];
  }
  return readServerOfferChoices(values, plan).choices;
}

function run(proposals, reviewed, decisions) {
  const plan = planServerOffers(proposals, []);
  const result = reviewServerOfferVersionDivergence({
    plan,
    choices: choices(plan, decisions),
    reviewedRows: reviewed,
  });
  assert.equal(result.status, "proposed");
  return { result, html: renderPage(result.view) };
}

test("shows shared exact versions separately from proposals that add a second version", () => {
  const { result, html } = run(
    [
      packageRow("shared-alias", "npm:@scope/kit@1.2.3", "shared_tool"),
      packageRow("new-version", "npm:@scope/kit@2.0.0", "new_tool"),
      packageRow("same-version", "npm:@scope/kit@1.2.3", "another_tool"),
    ],
    [packageRow("installed", "npm:@scope/kit@1.2.3", "local_tool")],
    [
      [0, "add"],
      [1, "add"],
      [2, "add"],
    ],
  );
  assert.deepEqual(
    result.groups.map(({ packageName, existingVersions, additions }) => [
      packageName,
      existingVersions.map(({ version }) => version),
      additions.map(({ server, version }) => [server, version]),
    ]),
    [["@scope/kit", ["1.2.3"], [["new-version", "2.0.0"]]]],
  );
  assert.match(html, /already represented at these exact versions.*1\.2\.3/i);
  assert.match(
    html,
    /proposed addition introduces a second or additional exact version.*2\.0\.0/i,
  );
  assert.match(html, /installed/);
  assert.match(html, /new_tool/);
});

test("keeps choices independent for aliases, with unanswered and refused offers outside additions", () => {
  const { result, html } = run(
    [
      packageRow("alias-a", "npm:shared@1.0.0", "a_tool"),
      packageRow("alias-b", "npm:shared@2.0.0", "b_tool"),
      packageRow("pending", "npm:shared@3.0.0", "pending_tool"),
      packageRow("declined", "npm:shared@4.0.0", "declined_tool"),
    ],
    [packageRow("local", "npm:shared@1.0.0", "local_tool")],
    [
      [0, "add"],
      [1, "refuse"],
      [2, undefined],
      [3, "refuse"],
    ],
  );
  assert.deepEqual(
    result.groups[0].representedOffers.map(({ server }) => server),
    ["alias-a"],
  );
  assert.deepEqual(result.groups[0].additions, []);
  assert.deepEqual(
    result.unanswered.map(({ server }) => server),
    ["pending"],
  );
  assert.deepEqual(
    result.refused.map(({ server }) => server),
    ["alias-b", "declined"],
  );
  assert.match(html, /alias-a/);
  assert.match(html, /alias-b/);
  assert.match(html, /pending/);
  assert.match(html, /declined/);
  assert.match(html, /refused/i);
});

test("uses exact package identities and separates similar HTTPS server names", () => {
  const { result, html } = run(
    [
      packageRow("scoped", "npm:@north/maps@2.0.0", "route"),
      packageRow("unscoped", "npm:maps@2.0.0", "draw"),
      httpsRow("maps-server", "https://maps.example.test/mcp", "lookup"),
    ],
    [packageRow("north-local", "npm:@north/maps@1.0.0", "read")],
    [
      [0, "add"],
      [1, "add"],
      [2, "add"],
    ],
  );
  assert.deepEqual(
    result.groups.map(({ packageName }) => packageName),
    ["@north/maps", "maps"],
  );
  assert.deepEqual(
    result.https.map(({ server, url }) => [server, url]),
    [["maps-server", "https://maps.example.test/mcp"]],
  );
  assert.match(html, /@north\/maps/);
  assert.match(html, /maps-server/);
  assert.match(html, /https:\/\/maps\.example\.test\/mcp/);
  assert.match(
    html,
    /HTTPS proposals \(separate from package versions\).*maps-server/s,
  );
});

test("recomputes against refreshed reviewed rows and rejects mismatched draft choices", () => {
  const plan = planServerOffers(
    [packageRow("candidate", "npm:refreshable@2.0.0", "refresh_tool")],
    [],
  );
  const selected = choices(plan, [[0, "add"]]);
  const inspect = (reviewedRows) =>
    reviewServerOfferVersionDivergence({
      plan,
      choices: selected,
      reviewedRows,
    });
  const before = inspect([
    packageRow("old", "npm:refreshable@1.0.0", "old_tool"),
  ]);
  const after = inspect([
    packageRow("current", "npm:refreshable@2.0.0", "current_tool"),
  ]);
  assert.equal(before.groups[0].additions[0].server, "candidate");
  assert.equal(after.groups[0].additions.length, 0);
  assert.equal(after.present[0].server, "candidate");
  const invalid = reviewServerOfferVersionDivergence({
    plan,
    choices: [],
    reviewedRows: [],
  });
  assert.equal(invalid.status, "invalid");
  assert.match(invalid.message, /choices do not match/i);
});
