import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { toolDescriptionTextChangesSection } from "../packages/picker/src/notice-description-text-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function tool(description, server = "alpha") {
  return { name: "lookup", server, description };
}

async function warning(before, after, server = "alpha") {
  return {
    kind: "tool",
    name: "lookup",
    server,
    previousVersion: await toolFingerprint(before),
    currentVersion: await toolFingerprint(after),
    changesUrl: null,
    changedFields: ["description"],
    text: "lookup changed.",
  };
}

async function render(notice, before, after) {
  return renderNodes([
    await toolDescriptionTextChangesSection(notice, before, after),
  ]);
}

test("shows only the changed passages with labels and full version references", async () => {
  const before = tool("opening repeated repeated old ending");
  const after = tool("opening repeated repeated new ending");
  const notice = await warning(before, after);
  const html = await render(notice, before, after);
  assert.ok(
    html.includes(`Previous version: <code>${notice.previousVersion}</code>`),
  );
  assert.ok(
    html.includes(`Current version: <code>${notice.currentVersion}</code>`),
  );
  assert.match(html, /Old description: .*old ending/);
  assert.match(html, /New description: .*new ending/);
});

test("preserves whitespace and finds a change near the end", async () => {
  const spacedBefore = tool("A  line\nold");
  const spacedAfter = tool("A  line\nnew");
  const spaced = await render(
    await warning(spacedBefore, spacedAfter),
    spacedBefore,
    spacedAfter,
  );
  assert.match(spaced, /A  line\\n/);

  const before = tool("A  line\n" + "x".repeat(300) + " old");
  const after = tool("A  line\n" + "x".repeat(300) + " new");
  const notice = await warning(before, after);
  const html = await render(notice, before, after);
  assert.match(html, /old&quot;/);
  assert.match(html, /new&quot;/);
  assert.doesNotMatch(html, /A  line/);
  assert.ok((html.match(/x/g) ?? []).length <= 480);
});

test("handles a removed description and distinguishes absent comparison evidence", async () => {
  const before = tool("A description");
  const after = tool(undefined);
  const notice = await warning(before, after);
  const removed = await render(notice, before, after);
  assert.match(removed, /Old description: &quot;A description&quot;/);
  assert.match(removed, /New description: \(missing\)/);
  assert.match(await render(notice), /Description comparison unavailable/);
  assert.match(
    await render({ ...notice, changedFields: ["inputSchema"] }, before, after),
    /Description comparison unavailable/,
  );
});

test("does not compare identical names across different servers", async () => {
  const before = tool("Before", "alpha");
  const after = tool("After", "alpha");
  const notice = await warning(before, after, "alpha");
  assert.match(await render(notice, before, after), /Old description/);
  assert.match(
    await render(notice, { ...before, server: "beta" }, after),
    /Description comparison unavailable/,
  );
  assert.match(
    await render(notice, before, { ...after, server: "beta" }),
    /Description comparison unavailable/,
  );
});

test("stale fingerprints do not display unverified description text", async () => {
  const before = tool("Before");
  const after = tool("After");
  const notice = await warning(before, after);
  const stale = { ...after, description: "Unverified" };
  const html = await render(notice, before, stale);
  assert.match(html, /Description comparison unavailable/);
  assert.doesNotMatch(html, /Before|After|Unverified/);
});

test("bounds excerpts by Unicode code points", async () => {
  const before = tool("a".repeat(500) + " 🧭 old " + "z".repeat(500));
  const after = tool("a".repeat(500) + " 🧭 new " + "z".repeat(500));
  const notice = await warning(before, after);
  const html = await render(notice, before, after);
  assert.match(html, /🧭/);
  assert.match(html, /old z/);
  assert.match(html, /new z/);
  assert.ok([...html].length < 900);
  assert.doesNotMatch(html, /\uFFFD/);
});
