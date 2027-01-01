import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { buildNoticeCompactVersionReading } from "../packages/picker/src/notice-compact-version-reading.ts";
import { buildDistinctComparisonTargets } from "../packages/picker/src/notice-distinct-comparison-targets.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/skills";
const zeros = "0".repeat(40);

function review(identity, item, previous, current) {
  const scope = {
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId: item.itemId,
  };
  const facts = {
    ...scope,
    operation: "load",
    currentVersion: current,
    isNewItem: false,
    scan: "passed",
    evidence: {
      ...scope,
      valid: true,
      operations: ["load"],
      approvedVersion: previous,
    },
  };
  const row = {
    id: JSON.stringify(
      identity.kind === "skill"
        ? ["skill", identity.repo, identity.path]
        : ["tool", identity.server, identity.name],
    ),
    kind: identity.kind,
    name: item.name,
    version: current,
    decision: decideApproval(facts),
  };
  return { row, evidence: { identity, item, facts } };
}

function skill(previous, current, path = "skills/one") {
  return review(
    { kind: "skill", repo, path },
    {
      kind: "skill",
      itemId: `${repo}/${path}`,
      name: "site-check",
      repository: repo,
      currentCommit: current,
    },
    previous,
    current,
  );
}

function read(...items) {
  return buildNoticeCompactVersionReading(
    items.map(({ row }) => row),
    { operation: "load", evidence: items.map(({ evidence }) => evidence) },
  );
}

test("keeps the maximal shared ends and one differing middle, including zeros", () => {
  for (const [prefix, previousMiddle, currentMiddle, suffix] of [
    ["0".repeat(18), "01", "ba", "0".repeat(20)],
    ["", "0", "1", "a".repeat(39)],
    ["b".repeat(63), "2", "0", ""],
    ["", zeros, "f".repeat(40), ""],
    ["01", "a0b", "c0d", "f".repeat(35)],
  ]) {
    const previous = prefix + previousMiddle + suffix;
    const current = prefix + currentMiddle + suffix;
    const { entries, text, section } = read(skill(previous, current));
    assert.deepEqual(entries[0].parts, {
      prefix,
      previousMiddle,
      currentMiddle,
      suffix,
    });
    const change = `[${previousMiddle} → ${currentMiddle}]`;
    assert.ok(text.includes(prefix + change + suffix));
    assert.ok(
      renderNodes([section]).includes(
        `<code>${prefix}<strong>${change}</strong>${suffix}</code>`,
      ),
    );
    assert.ok(text.includes(`Previous commit: ${previous}`));
    assert.ok(text.includes(`Current commit: ${current}`));
  }
});

test("40 and 64 character IDs share each digit at most once, in either direction", () => {
  const extra = "0".repeat(24);
  for (const [prefix, previousMiddle, currentMiddle, suffix] of [
    [zeros, "", extra, ""],
    [zeros, extra, "", ""],
    ["0".repeat(10), "", "a" + extra.slice(1), "0".repeat(30)],
    ["0".repeat(23), "1", "2" + extra, "0".repeat(16)],
  ]) {
    const previous = prefix + previousMiddle + suffix;
    const current = prefix + currentMiddle + suffix;
    const { entries, text, section } = read(skill(previous, current));
    const { parts } = entries[0];
    assert.deepEqual(parts, { prefix, previousMiddle, currentMiddle, suffix });
    assert.equal(parts.prefix + parts.previousMiddle + parts.suffix, previous);
    assert.equal(parts.prefix + parts.currentMiddle + parts.suffix, current);
    const change = `[${previousMiddle || "empty"} → ${currentMiddle || "empty"}]`;
    assert.ok(text.includes(change));
    assert.ok(renderNodes([section]).includes(`<strong>${change}</strong>`));
  }
});

test("same-name folders retain review order, exact links and accessible full IDs", (t) => {
  const current = zeros.slice(0, 39) + "c";
  const first = skill(zeros, current, "one/site-check");
  const second = skill(zeros.slice(0, 39) + "1", current, "two/site-check");
  const third = skill(zeros, current, "three/site-check");
  const rows = [second.row, third.row, first.row];
  const binding = {
    operation: "load",
    evidence: [first.evidence, second.evidence, third.evidence],
  };
  const before = structuredClone({ rows, binding });
  const expected = buildDistinctComparisonTargets(rows, binding).notices;
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected fetch"),
  );
  const { entries, section, text } = buildNoticeCompactVersionReading(
    rows,
    binding,
  );
  assert.deepEqual(
    entries.map((entry) => entry.notice),
    expected,
  );
  assert.deepEqual(
    entries.map((entry) => entry.parts.previousMiddle),
    ["1", "0", "0"],
  );
  assert.deepEqual(
    accessibilityProblems({
      title: "Updates",
      body: [section],
      announcement: null,
    }),
    [],
  );
  const html = renderNodes([section]);
  const items = [...html.matchAll(/<li>(.*?)<\/li>/gs)];
  assert.equal(items.length, 3);
  const blocks = text.split("\n\n");
  assert.equal(blocks.length, 3);
  for (const [
    index,
    { name, folder, previousVersion, changesUrl },
  ] of expected.entries()) {
    const item = items[index][1];
    assert.ok(
      item.includes(`Previous commit: <code>${previousVersion}</code>`),
    );
    assert.ok(item.includes(`Current commit: <code>${current}</code>`));
    const label = item.match(/aria-label="([^"]+)"/)[1];
    for (const value of [name, repo, folder, previousVersion, current]) {
      assert.ok(label.includes(value));
      assert.ok(blocks[index].includes(value));
    }
    assert.deepEqual(
      [...item.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
      [changesUrl],
    );
    assert.ok(blocks[index].includes(changesUrl));
  }
  assert.doesNotMatch(html, /<(form|button|input)\b/);
  assert.doesNotMatch(text, /<\/?(code|strong|a)\b/);
  assert.deepEqual({ rows, binding }, before);
  assert.equal(fetch.mock.callCount(), 0);
});

test("tool fingerprints and field names stay literal and separate from commit changes", () => {
  const previous = "sha256:" + "0".repeat(64);
  const current = previous.slice(0, -1) + "a";
  const identity = { kind: "tool", name: "site-check", server: "site-tools" };
  const tool = review(
    identity,
    {
      ...identity,
      itemId: "site-tools/site-check",
      currentFingerprint: current,
      changedFields: ["description", "input <type> & value"],
    },
    previous,
    current,
  );
  const { entries, section, text } = read(tool);
  assert.equal(entries[0].parts, null);
  const html = renderNodes([section]);
  for (const output of [html, text]) {
    for (const value of [
      "site-check",
      "site-tools",
      "Previous fingerprint",
      previous,
      "Current fingerprint",
      current,
      "Changed fields",
    ]) {
      assert.ok(output.includes(value));
    }
    assert.doesNotMatch(output, /→|href=|https:|commit/i);
  }
  assert.ok(text.includes("description, input <type> & value"));
  assert.ok(html.includes("description, input &lt;type&gt; &amp; value"));
  tool.evidence.item.changedFields = [];
  assert.match(read(tool).text, /comparison unavailable/i);
});

test("missing, stale or ambiguous evidence cannot supply a difference or link", () => {
  const { row, evidence } = skill(zeros, "b".repeat(40));
  const stale = { ...row, version: row.version.slice(0, 39) + "a" };
  const binding = { operation: "load", evidence: [evidence] };
  for (const [rows, source] of [
    [[row], null],
    [[stale], binding],
    [[row], { ...binding, operation: "download" }],
    [[row], { ...binding, evidence: [evidence, evidence] }],
    [[row, row], binding],
  ]) {
    const { entries, section, text } = buildNoticeCompactVersionReading(
      rows,
      source,
    );
    assert.equal(entries.length, rows.length);
    assert.ok(entries.every((entry) => entry.parts === null));
    for (const output of [text, renderNodes([section])]) {
      assert.match(output, /comparison unavailable/i);
      assert.ok(output.includes(rows[0].version));
      assert.ok(!output.includes(zeros));
      assert.doesNotMatch(output, /→|href=|https:|skills\/one/);
    }
  }
});

test("a missing sibling cannot borrow the observed version of a bound folder", () => {
  const current = zeros.slice(0, 39) + "a";
  const missing = skill(zeros, current, "skills/missing");
  const { row, evidence } = skill("1".repeat(40), current);
  const { facts } = evidence;
  facts.setting = facts.evidence.setting = "never-ask";
  facts.evidence.observedVersions = [{ itemId: facts.itemId, version: zeros }];
  row.decision = decideApproval(facts);
  const { text, entries, section } = buildNoticeCompactVersionReading(
    [missing.row, row],
    { operation: "load", evidence: [evidence] },
  );
  assert.equal(entries[0].parts, null);
  assert.equal(entries[1].notice.previousVersion, zeros);
  const [first, second] = text.split("\n\n");
  assert.match(first, /comparison unavailable/i);
  assert.ok(!first.includes(zeros));
  assert.ok(second.includes("skills/one"));
  assert.ok(second.includes(zeros.slice(0, 39) + "[0 → a]"));
  assert.equal(renderNodes([section]).match(/href=/g).length, 1);
});

test("non-warning rows contribute nothing, even beside a valid warning", () => {
  const unchanged = skill(zeros, zeros);
  const paused = skill(zeros, "f".repeat(40), "skills/paused");
  paused.evidence.facts.scan = "failed";
  paused.row.decision = decideApproval(paused.evidence.facts);
  const warning = skill(zeros, "a".repeat(40), "skills/updated");
  assert.deepEqual(read(unchanged, paused, warning), read(warning));
  for (const result of [read(), read(unchanged, paused)]) {
    assert.deepEqual(result.entries, []);
    assert.equal(result.section, null);
    assert.equal(result.text, "");
  }
});
