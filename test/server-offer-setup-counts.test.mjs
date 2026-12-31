import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { serverSetupCounts } from "../packages/picker/src/server-setup-counts.ts";

const files = {
  server: "files",
  package: "npm:@example/files@1.2.3",
  tools: [{ name: "find" }, { name: "read" }, { name: "list" }],
};
const docs = {
  server: "docs",
  url: "https://docs.example.test/mcp",
  tools: [{ name: "find" }],
};
const local = { server: "local", tools: [{ name: "preview" }] };

test("previews unanswered offers separately from present and blocked entries", () => {
  const plan = planServerOffers(
    [files, local, docs, { ...local, server: "offline" }],
    [{ server: "local" }],
  );
  const before = structuredClone(plan);
  const { counts, offers, view } = serverSetupCounts(plan);
  assert.deepEqual(plan, before);
  assert.deepEqual(counts, {
    offers: 2,
    programs: 1,
    addresses: 1,
    present: 1,
    blocked: 1,
    tools: 4,
  });
  assert.deepEqual(offers, [
    { server: "files", kind: "runs-program", toolCount: 3 },
    { server: "docs", kind: "contacts-address", toolCount: 1 },
  ]);

  const html = renderNodes(view.body);
  assert.match(html, /2 server offers for 4 named tools/);
  assert.match(html, /Each server needs your approval/);
  assert.match(html, /1 server would run a program on this computer/);
  assert.match(html, /1 server would contact an HTTPS address/);
  assert.match(html, /1 server already present\. 1 blocked entry\./);
  assert.match(html, /files.*3 named tools.*docs.*1 named tool\b/);
  assert.doesNotMatch(html, /<form|<input|<button|<a\b|npx|https:|approved/i);
  assert.match(view.announcement, /Each server needs your approval/);
  assert.ok(html.includes(view.announcement));
});

test("counts each server once even when packages, addresses or tool names repeat", () => {
  const plan = planServerOffers(
    [
      files,
      { ...files, server: "archive" },
      {
        server: "images",
        package: "oci:registry.example.test/tools/images@1.0.0",
        tools: [{ name: "resize" }, { name: "crop" }],
      },
      docs,
      { ...docs, server: "manual" },
    ],
    [],
  );
  const { counts, offers, view } = serverSetupCounts(plan);
  assert.deepEqual(counts, {
    offers: 5,
    programs: 3,
    addresses: 2,
    present: 0,
    blocked: 0,
    tools: 10,
  });
  assert.deepEqual(
    offers.map((offer) => offer.toolCount),
    [3, 3, 2, 1, 1],
  );
  const html = renderNodes(view.body);
  assert.match(html, /3 servers would each run a program on this computer/);
  assert.match(html, /2 servers would each contact an HTTPS address/);
  assert.match(html, /0 servers already present\. 0 blocked entries\./);
});

test("zero offers still shows present and blocked counts without prompting for approval", () => {
  const plan = planServerOffers(
    [files, docs, local, { ...local, server: "offline" }],
    [
      { server: files.server, package: files.package },
      { server: docs.server, url: docs.url },
    ],
  );
  const { counts, offers, view } = serverSetupCounts(plan);
  assert.deepEqual(counts, {
    offers: 0,
    programs: 0,
    addresses: 0,
    present: 2,
    blocked: 2,
    tools: 0,
  });
  assert.deepEqual(offers, []);
  const html = renderNodes(view.body);
  assert.match(html, /No server offers to review\./);
  assert.match(html, /2 servers already present\. 2 blocked entries\./);
  assert.doesNotMatch(html, /approval|<li>|would/);
});

test("recomputes the preview when the local inventory changes", () => {
  const requested = [files, docs, local];
  const initial = serverSetupCounts(planServerOffers(requested, []));
  const refreshed = serverSetupCounts(
    planServerOffers(requested, [
      { server: files.server, package: files.package },
      { server: local.server },
    ]),
  );
  assert.deepEqual(refreshed.counts, {
    offers: 1,
    programs: 0,
    addresses: 1,
    present: 2,
    blocked: 0,
    tools: 1,
  });
  assert.deepEqual(refreshed.offers, [
    { server: "docs", kind: "contacts-address", toolCount: 1 },
  ]);
  assert.match(
    renderNodes(refreshed.view.body),
    /1 server offer for 1 named tool\./,
  );
  assert.doesNotMatch(renderNodes(refreshed.view.body), /files/);
  assert.deepEqual(initial.counts, {
    offers: 2,
    programs: 1,
    addresses: 1,
    present: 0,
    blocked: 1,
    tools: 4,
  });
});
