import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import {
  beltUpdateDiscoveryView,
  previewBeltUpdateDiscovery,
} from "../packages/picker/src/belt-update-discovery-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T12:00:00.000Z";
const curated = {
  tasks: ["review releases", "check links"],
  category: "testing-and-quality",
};
const proposedName = "release-copy";

function entry(origin, fields = {}) {
  const belt = {
    format_version: 1,
    name: "release",
    version: "2.9.5-beta.1",
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/skills",
        path: "review",
        commit: "a".repeat(40),
      },
    ],
    ...fields,
  };
  return {
    id: createHash("sha256").update(`${origin}\0${belt.name}`).digest("hex"),
    origin,
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
    storedAt: time,
  };
}

async function sessionOffer(base, localOnly = false) {
  const ref = { kind: "tool", id: "charts/draw_chart" };
  const item = {
    kind: "tool",
    server: "charts",
    ...(localOnly ? {} : { package: "npm:@example-org/charts@1.0.0" }),
    tools: [{ name: "draw_chart", fingerprint: `sha256:${"b".repeat(64)}` }],
  };
  const result = await offerUpdateFromSession({
    library: {
      async get(id) {
        return id === base.id ? base : undefined;
      },
    },
    loaded: { id: base.id, version: base.version },
    beltItems: [{ kind: "skill", id: "review" }],
    events: [
      { type: "load", item: ref, cause: "user", time, round: 1 },
      { type: "round-end", time, round: 1 },
    ],
    candidates: [{ ref, item }],
  });
  assert.equal(result.status, "offered");
  assert.deepEqual(result.offer.gained, [ref.id]);
  return result.offer;
}

async function preview(offer, entries, name = proposedName) {
  const input = { offer, entries, proposedName: name };
  const before = structuredClone(input);
  const impact = await previewBeltUpdateDiscovery(input);
  assert.deepEqual(input, before);
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.doesNotMatch(
    html,
    /<(?:form|input|button|select|a)\b|sha256:|github\.com/,
  );
  return { ...impact, html };
}

test("an imported update replaces one version while a saved copy keeps both discoverable", async () => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [base]);
  const original = {
    name: base.name,
    version: base.version,
    origin: "imported",
    ...curated,
    taskFilters: curated.tasks,
    categoryFilter: curated.category,
  };
  assert.equal(update.status, "updated");
  assert.equal(update.original, null);
  assert.deepEqual(update.result, { ...original, version: "2.10.0" });
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.original, original);
  assert.deepEqual(saveAsNew.result, {
    ...original,
    origin: "saved",
    name: proposedName,
    version: "1.0.0",
  });
  assert.match(html, /Update[\s\S]*release[\s\S]*2\.10\.0[\s\S]*replaces/i);
  assert.match(
    html,
    /Save as new[\s\S]*release-copy[\s\S]*1\.0\.0[\s\S]*2\.9\.5-beta\.1/i,
  );
  for (const label of [...curated.tasks, curated.category]) {
    assert.ok(html.includes(label));
  }
  assert.match(html, /adding tools does not automatically add stated tasks/i);
});

test("a saved belt without metadata gains no declared tasks or filters", async () => {
  const base = entry("saved");
  const { update, saveAsNew, html } = await preview(await sessionOffer(base), [
    base,
  ]);
  for (const belt of [update.result, saveAsNew.result, saveAsNew.original]) {
    assert.equal(belt.origin, "saved");
    assert.deepEqual(belt.tasks, []);
    assert.deepEqual(belt.taskFilters, []);
    assert.equal(belt.category, null);
    assert.equal(belt.categoryFilter, null);
  }
  assert.match(html, /No stated tasks/);
  assert.match(html, /No stated category/);
});

test("only a saved name conflicts, and a refused copy leaves the update independent", async () => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const taken = entry("saved", { name: proposedName });
  const twin = entry("imported", { name: proposedName });
  const [conflict, available, same] = await Promise.all([
    preview(offer, [base, taken]),
    preview(offer, [base, twin]),
    preview(offer, [base], base.name),
  ]);
  assert.equal(conflict.update.status, "updated");
  assert.equal(conflict.saveAsNew.status, "name-taken");
  assert.equal(conflict.saveAsNew.result, null);
  assert.equal(conflict.saveAsNew.original.version, base.version);
  assert.match(conflict.html, /release-copy.*already taken/);
  assert.doesNotMatch(conflict.html, /1\.0\.0/);
  assert.equal(available.saveAsNew.status, "saved");
  assert.equal(same.saveAsNew.status, "invalid");
  assert.equal(same.saveAsNew.result, null);
  assert.match(same.html, /name must differ from the original/i);
});

test("same-version edits block replacement and the copy uses only the reviewed metadata", async () => {
  const base = entry("saved", curated);
  const current = entry("saved", { tasks: ["edit reports"] });
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [current]);
  assert.equal(update.status, "changed");
  assert.equal(update.result, null);
  assert.deepEqual(update.original.tasks, ["edit reports"]);
  assert.deepEqual(saveAsNew.original, update.original);
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.result.tasks, curated.tasks);
  assert.match(html, /changed.*fresh offer/i);
  assert.match(html, /reviewed version/i);
  assert.doesNotMatch(html, /2\.10\.0/);
  const missing = await preview(offer, []);
  assert.equal(missing.update.status, "changed");
  assert.equal(missing.saveAsNew.original, null);
  assert.match(missing.html, /original.*unavailable/i);
});

test("a local-only gain fails portable validation but can be saved locally", async () => {
  const base = entry("imported", {
    tasks: ["QA", "check A & B"],
    category: "custom",
  });
  const { update, saveAsNew, html } = await preview(
    await sessionOffer(base, true),
    [base],
  );
  assert.equal(update.status, "invalid");
  assert.equal(update.result, null);
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.result.tasks, ["QA", "check A & B"]);
  assert.deepEqual(saveAsNew.result.taskFilters, ["check A & B"]);
  assert.equal(saveAsNew.result.category, "custom");
  assert.equal(saveAsNew.result.categoryFilter, null);
  assert.match(html, /check A &amp; B/);
  assert.match(html, /custom/);
  assert.match(html, /No category filter/);
  assert.match(html, /Portable tool servers require an origin/);
});

test("an offer at the version limit explains why only a copy can be saved", async () => {
  const base = entry("saved", { version: `1.${"9".repeat(60)}.0` });
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [base]);
  assert.equal(update.status, "invalid");
  assert.equal(update.result, null);
  assert.equal(saveAsNew.status, "saved");
  assert.ok(html.includes(offer.updateUnavailableReason));
  assert.ok(!html.includes(offer.nextVersion));
});
