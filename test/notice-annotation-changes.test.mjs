import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { toolAnnotationChangesSection } from "../packages/picker/src/notice-annotation-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function tool(annotations) {
  return { name: "lookup", inputSchema: { type: "object" }, annotations };
}

async function warning(before, after, server = "alpha") {
  return createUpdateNotice(
    { outcome: "soft-warning" },
    {
      kind: "tool",
      server,
      name: before.name,
      previousFingerprint: await toolFingerprint(before),
      currentFingerprint: await toolFingerprint(after),
      changedFields: ["annotations"],
    },
  );
}

async function render(...args) {
  return renderNodes([await toolAnnotationChangesSection(...args)]);
}

function checkWarning(html, notice) {
  assert.ok(html.includes(notice.text));
  assert.ok(
    html.includes(`Previous version: <code>${notice.previousVersion}</code>`),
  );
  assert.ok(
    html.includes(`Current version: <code>${notice.currentVersion}</code>`),
  );
  assert.equal((html.match(/<a /g) ?? []).length, notice.changesUrl ? 1 : 0);
  if (notice.changesUrl)
    assert.ok(html.includes(`href="${notice.changesUrl}"`));
}

test("an annotation-only update distinguishes absent keys, false, zero and null in both directions", async () => {
  const before = tool({
    readOnlyHint: false,
    count: 0,
    title: "0",
    keep: true,
  });
  const after = tool({
    keep: true,
    title: "",
    count: null,
    openWorldHint: false,
  });
  const notice = await warning(before, after);
  const html = await render(notice, before, after);
  checkWarning(html, notice);
  assert.match(html, /<h4>Annotation changes<\/h4>/);
  assert.match(html, /Changed &quot;count&quot; from 0 to null/);
  assert.match(html, /Added &quot;openWorldHint&quot; with value false/);
  assert.match(html, /Removed &quot;readOnlyHint&quot; with value false/);
  assert.match(
    html,
    /Changed &quot;title&quot; from &quot;0&quot; to &quot;&quot;/,
  );
  assert.doesNotMatch(html, /keep|<form|<button/);

  const reverse = await render(await warning(after, before), after, before);
  assert.match(reverse, /Changed &quot;count&quot; from null to 0/);
  assert.match(reverse, /Removed &quot;openWorldHint&quot; with value false/);
  assert.match(reverse, /Added &quot;readOnlyHint&quot; with value false/);
});

test("key order at any depth is immaterial, array order matters and nested contents stay summarized", async () => {
  const before = tool({
    keep: [{ a: 1, b: 2 }],
    items: ["first", "second"],
    options: { detail: "old" },
    label: "long".repeat(100),
  });
  const after = tool({
    options: { detail: "new" },
    items: ["second", "first"],
    keep: [{ b: 2, a: 1 }],
    label: false,
  });
  const notice = await warning(before, after);
  const html = await render(notice, before, after);
  assert.match(html, /Changed &quot;items&quot; \(array contents omitted\)/);
  assert.match(html, /Changed &quot;options&quot; \(object contents omitted\)/);
  assert.match(html, /Changed &quot;label&quot; from .*string.* to false/);
  assert.doesNotMatch(html, /keep|first|second|detail|longlong/);
  const reordered = tool(
    Object.fromEntries(Object.entries(before.annotations).reverse()),
  );
  assert.equal(await render(notice, reordered, after), html);

  const other = { ...reordered, description: "Different description" };
  const otherNotice = await warning(before, other);
  assert.equal(
    await render(otherNotice, before, other),
    await render(otherNotice),
  );
});

test("same-name tools stay on their own servers even when their fingerprints coincide", async () => {
  const before = tool({});
  const after = tool({ hint: true });
  const alpha = await warning(before, after);
  const beta = await warning(before, after, "beta");
  const [one, two] = await Promise.all(
    [alpha, beta].map((notice) =>
      render(
        notice,
        { ...before, server: notice.server },
        { ...after, server: notice.server },
      ),
    ),
  );
  assert.match(one, /on server alpha.*Added/);
  assert.match(two, /on server beta.*Added/);
  assert.equal(
    await render(alpha, { ...before, server: "beta" }, after),
    await render(alpha),
  );
  assert.equal(
    await render(beta, before, { ...after, server: "alpha" }),
    await render(beta),
  );
});

test("both complete definitions must match the notice in order, or the warning and link stand alone", async () => {
  const before = tool({ title: "earlier" });
  const after = tool({ title: "later" });
  const notice = {
    ...(await warning(before, after)),
    changesUrl: "https://example.org/compare/1/2",
    text: "Original warning for lookup on server alpha.",
  };
  const html = await render(notice, before, after);
  checkWarning(html, notice);
  assert.match(html, /earlier.*later/);

  const fallback = await render(notice);
  checkWarning(fallback, notice);
  assert.doesNotMatch(fallback, /Annotation changes|earlier|later/);
  for (const [oldTool, newTool] of [
    [null, after],
    [before, undefined],
    [after, before],
    [{ ...before, description: "other" }, after],
    [before, { ...after, inputSchema: {} }],
    [tool({ title: Infinity }), after],
    [before, tool({ title: undefined })],
  ]) {
    assert.equal(await render(notice, oldTool, newTool), fallback);
  }
  for (const change of [
    { name: "another" },
    { changedFields: ["description"] },
  ]) {
    const other = { ...notice, ...change };
    assert.equal(await render(other, before, after), await render(other));
  }
  assert.equal(
    await toolAnnotationChangesSection(
      { ...notice, kind: "skill" },
      before,
      after,
    ),
    null,
  );
});

test("missing and non-object annotations keep the original warning", async () => {
  const after = tool({ count: 0 });
  for (const value of [undefined, null, [], true, "text"]) {
    const before = tool(value);
    const notice = await warning(before, after);
    assert.equal(await render(notice, before, after), await render(notice));
  }
});

test("unusual own keys and short strings are displayed as quoted text", async () => {
  const before = tool(Object.create(null));
  const after = tool({
    constructor: false,
    ["__proto__"]: null,
    "a\nb": "<text>\u202e",
  });
  const html = await render(await warning(before, after), before, after);
  assert.match(html, /Added &quot;constructor&quot; with value false/);
  assert.match(html, /Added &quot;__proto__&quot; with value null/);
  assert.ok(html.includes("a\\nb"));
  assert.ok(html.includes("&lt;text&gt;\\u202e"));
  assert.doesNotMatch(html, /<text>|\u202e/);
});

test("a description getter cannot substitute a different title during verification", async () => {
  const before = tool({ title: "A B" });
  const after = { ...tool({ title: "A  B" }), description: "D" };
  const notice = await warning(before, after);
  const supplied = {
    ...tool({ title: "draft" }),
    get description() {
      this.annotations.title = "A  B";
      return "D";
    },
  };
  assert.equal(await render(notice, before, supplied), await render(notice));
  assert.equal(supplied.annotations.title, "draft");
});

test("server and nested definition getters are rejected without reading them", async () => {
  const before = {
    ...tool({ hints: [{ enabled: true }] }),
    outputSchema: { type: "string" },
    server: "alpha",
  };
  const after = tool({});
  const notice = await warning(before, after);
  const fallback = await render(notice);
  for (const path of [
    ["name"],
    ["server"],
    ["inputSchema", "type"],
    ["outputSchema", "type"],
    ["annotations"],
    ["annotations", "hints"],
    ["annotations", "hints", 0],
    ["annotations", "hints", 0, "enabled"],
  ]) {
    const supplied = structuredClone(before);
    const parent = path.slice(0, -1).reduce((obj, key) => obj[key], supplied);
    const key = path.at(-1);
    const value = parent[key];
    let reads = 0;
    Object.defineProperty(parent, key, {
      get() {
        reads++;
        return value;
      },
    });
    assert.equal(
      await render(notice, supplied, after),
      fallback,
      path.join("."),
    );
    assert.equal(reads, 0, path.join("."));
  }
});

test("only plain data in fingerprint fields counts as evidence", async () => {
  const before = tool({});
  const after = tool({ items: [] });
  const notice = await warning(before, after);
  const fallback = await render(notice);
  const cyclic = {};
  cyclic.self = cyclic;
  for (const supplied of [
    { ...after, set description(value) {} },
    {
      ...after,
      inputSchema: Object.assign(Object.create({}), after.inputSchema),
    },
    { ...after, inputSchema: { ...after.inputSchema, [Symbol()]: true } },
    { ...after, outputSchema: cyclic },
    tool({ items: Object.assign([], { extra: true }) }),
    tool({ items: Array(1) }),
  ]) {
    assert.equal(await render(notice, before, supplied), fallback);
  }

  const withMetadata = {
    ...after,
    description: undefined,
    get unrelated() {
      throw new Error("Unrelated metadata must be ignored");
    },
  };
  assert.match(
    await render(notice, before, withMetadata),
    /Added &quot;items&quot;/,
  );
});

test("spaces in changed values and added or removed keys survive HTML layout", async () => {
  const before = tool({ title: "A B", "old  key": true });
  const after = tool({ title: "A  B", "new  key": true });
  const html = await render(await warning(before, after), before, after);
  for (const row of [
    "Changed &quot;title&quot; from &quot;A B&quot; to &quot;A  B&quot;",
    "Removed &quot;old  key&quot; with value true",
    "Added &quot;new  key&quot; with value true",
  ]) {
    assert.ok(html.includes(`<li><pre>${row}</pre></li>`), row);
  }
});

test("edits while fingerprints are pending cannot introduce unverified values", async () => {
  const before = tool({ title: "original" });
  const after = tool({ title: "updated" });
  const notice = await warning(before, after);
  const pending = render(notice, before, after);
  before.annotations.title = "unverified";
  after.annotations.title = "unverified";
  assert.match(await pending, /original.*updated/);
});

test("a mixed update keeps other changed fields and summarizes large values", async () => {
  const before = tool({ title: "a".repeat(81), metadata: { key: "nested" } });
  const after = {
    ...tool({ title: "b".repeat(81), entries: ["nested"] }),
    description: "Updated",
  };
  const notice = {
    ...(await warning(before, after)),
    changedFields: ["description", "annotations"],
    text: "Lookup changed. Changed fields: description, annotations.",
  };
  const html = await render(notice, before, after);
  checkWarning(html, notice);
  assert.match(html, /Changed &quot;title&quot; \(long string omitted\)/);
  assert.match(html, /Removed &quot;metadata&quot;.*object/);
  assert.match(html, /Added &quot;entries&quot;.*array/);
  assert.doesNotMatch(html, /nested|a{81}|b{81}/);
});

test("an unreadable definition or unsupported comparison link cannot hide the warning", async () => {
  const before = tool({});
  const after = tool({ title: "Later" });
  const notice = await warning(before, after);
  const unreadable = {
    ...after,
    get annotations() {
      throw new Error("Unavailable");
    },
  };
  assert.equal(await render(notice, before, unreadable), await render(notice));
  const html = await render(
    { ...notice, changesUrl: "unavailable" },
    before,
    after,
  );
  checkWarning(html, notice);
  assert.match(html, /Added &quot;title&quot;/);
});
