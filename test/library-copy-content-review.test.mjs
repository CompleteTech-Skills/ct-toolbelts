import test from "node:test";
import assert from "node:assert/strict";
import { libraryCopyContentReview } from "../packages/picker/src/library-copy-content-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;

function belt(items, version = "1.0.0", description = "One belt") {
  return { format_version: 1, name: "shared", version, description, items };
}
function skill(name, commit, found_on = ["site-a"]) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: "tools/check",
    commit,
    found_on,
  };
}
function server(serverName, names, fingerprint = fpA) {
  return {
    kind: "tool",
    server: serverName,
    package: "npm:@example/tools@1.0.0",
    tools: names.map((name) => ({ name, fingerprint })),
  };
}
function entry(id, origin, value, eol = "\n") {
  return {
    id,
    origin,
    name: "shared",
    version: value.version,
    text: `${JSON.stringify(value, null, 2).replace(/\n/g, eol)}${eol}`,
  };
}
function render(saved, imported) {
  const calls = [];
  const library = {
    async get(id) {
      calls.push(id);
      return id === "saved" ? saved : imported;
    },
  };
  return libraryCopyContentReview(library, "saved", "imported").then(
    (view) => ({ html: renderNodes([view]), calls }),
  );
}

test("equivalent YAML formatting and reordered items render the same contents", async () => {
  const a = belt([
    skill("checker", commitA),
    server("tools", ["alpha", "beta"]),
  ]);
  const b = belt([
    server("tools", ["beta", "alpha"]),
    skill("checker", commitA),
  ]);
  const { html, calls } = await render(
    entry("s", "saved", a, "\r\n"),
    entry("i", "imported", b),
  );
  assert.deepEqual(calls, ["saved", "imported"]);
  assert.match(html, /saved belt, version/);
  assert.match(html, /imported belt, version/);
  assert.match(html, /The belt contents are the same\./);
  assert.doesNotMatch(html, /Added:|Removed:|Pinned version changes/);
});

test("compares belt description, license, tasks, and category", async () => {
  const a = {
    ...belt([skill("checker", commitA)]),
    description: "First description",
    license: "MIT",
    tasks: ["check one"],
    category: "testing-and-quality",
  };
  const b = {
    ...belt([skill("checker", commitA)]),
    description: "Second description",
    license: "Apache-2.0",
    tasks: ["check two"],
    category: "documentation",
  };
  const { html } = await render(
    entry("s", "saved", a),
    entry("i", "imported", b),
  );
  assert.match(
    html,
    /Belt — Description: First description → Second description/,
  );
  assert.match(html, /Belt — License: MIT → Apache-2\.0/);
  assert.match(
    html,
    /Belt — Tasks: \[&quot;check one&quot;\] → \[&quot;check two&quot;\]/,
  );
  assert.match(html, /Belt — Category: testing-and-quality → documentation/);
  assert.doesNotMatch(html, /The belt contents are the same/);
});

test("separates pinned changes, membership changes, and descriptive field changes", async () => {
  const a = belt([
    skill("old-label", commitA),
    server("tools", ["keep", "gone"]),
  ]);
  const b = belt(
    [server("tools", ["keep", "new"], fpB), skill("new-label", commitB)],
    "1.0.0",
  );
  const { html } = await render(
    entry("s", "saved", a),
    entry("i", "imported", b),
  );
  assert.match(html, /Saved copy:/);
  assert.match(html, /saved belt, version/);
  assert.match(html, /Imported copy:/);
  assert.match(html, /imported belt, version/);
  assert.match(html, /Pinned version changes/);
  assert.match(html, /github\.com\/example\/skills\/tools\/check/);
  assert.match(html, /Removed/);
  assert.match(html, /Added/);
  assert.match(html, /Descriptive field changes/);
  assert.match(html, /Name: old-label → new-label/);
  assert.match(html, /tools \/ keep:.*→/);
});

test("an unreadable copy is identified and never described as empty", async () => {
  const good = entry("s", "saved", belt([skill("checker", commitA)]));
  const { html } = await render(good, undefined);
  assert.match(html, /Could not read this library entry/);
  assert.match(
    html,
    /Contents cannot be compared until both library entries can be read/,
  );
  assert.doesNotMatch(
    html,
    /Imported copy: imported belt|Added:|Removed:|same\./,
  );
});

test("a library read failure stays visible and does not prevent showing the other side", async () => {
  const good = entry("s", "saved", belt([skill("checker", commitA)]));
  const library = {
    async get(id) {
      if (id === "saved") return good;
      throw new Error("read failed");
    },
  };
  const html = renderNodes([
    await libraryCopyContentReview(library, "saved", "imported"),
  ]);
  assert.match(html, /saved belt, version/);
  assert.match(html, /Could not read this library entry/);
  assert.match(html, /Contents cannot be compared/);
});
