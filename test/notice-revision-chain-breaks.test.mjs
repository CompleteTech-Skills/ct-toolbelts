import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  analyzeNoticeRevisionChainBreaks,
  noticeRevisionChainBreaksSection,
} from "../packages/picker/src/notice-revision-chain-breaks.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/sample-skills";
const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};
const commit = (letter) => letter.repeat(40);

function notice(previous, current, repo = repository, name = "review") {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository: repo,
    previousCommit: commit(previous),
    currentCommit: commit(current),
  });
}

const row = (previous, current, options = {}) => ({
  notice: notice(previous, current, options.repository, options.name),
  repository: options.repository ?? repository,
  folder: options.folder ?? "skills/review",
  operation: options.operation ?? "load",
});

const hrefs = (html) =>
  [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g)].map((match) =>
    match[1].replaceAll("&amp;", "&"),
  );

test("contiguous updates and a rollback keep every supplied comparison", () => {
  const inputs = [row("a", "b"), row("b", "c"), row("c", "b")];
  const result = analyzeNoticeRevisionChainBreaks(inputs);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(
    result.entries.map((entry) => entry.hasGapBefore),
    [false, false, false],
  );
  assert.equal(result.entries[2].isRollback, true);
  assert.equal(result.entries[2].previousVersion, commit("c"));
  assert.equal(result.entries[2].currentVersion, commit("b"));

  const html = renderNodes([noticeRevisionChainBreaksSection(inputs)]);
  assert.deepEqual(
    hrefs(html),
    inputs.map((entry) => entry.notice.changesUrl),
  );
  for (const version of [commit("a"), commit("b"), commit("c")]) {
    assert.ok(html.includes(version));
  }
});

test("missing middle evidence is called out without an invented comparison", () => {
  const inputs = [row("a", "b"), row("c", "d")];
  const result = analyzeNoticeRevisionChainBreaks(inputs);
  assert.equal(result.gapCount, 1);
  assert.equal(result.entries[1].hasGapBefore, true);
  assert.equal(result.entries[1].missingFromVersion, commit("b"));
  assert.equal(result.entries[1].startsAtVersion, commit("c"));

  const html = renderNodes([noticeRevisionChainBreaksSection(inputs)]);
  assert.match(html, /missing transition/i);
  assert.match(html, new RegExp(commit("b")));
  assert.match(html, new RegExp(commit("c")));
  assert.deepEqual(
    hrefs(html),
    inputs.map((entry) => entry.notice.changesUrl),
  );
  assert.doesNotMatch(html, new RegExp(`${commit("b")}\.\.\.${commit("c")}`));
});

test("exact repository and folder isolate skills that share a commit", () => {
  const inputs = [
    row("a", "b", { folder: "skills/one" }),
    row("b", "c", { folder: "skills/two" }),
    row("c", "d", { folder: "skills/one" }),
    row("e", "f", { repository: "github.com/example-org/other" }),
    row("f", "9", { repository: "github.com/example-org/other" }),
  ];
  const result = analyzeNoticeRevisionChainBreaks(inputs);
  assert.deepEqual(
    result.entries.map((entry) => entry.hasGapBefore),
    [false, false, true, false, false],
  );
  assert.equal(result.entries[2].missingFromVersion, commit("b"));
  assert.equal(result.entries[2].startsAtVersion, commit("c"));

  const isolated = analyzeNoticeRevisionChainBreaks([
    row("a", "b", { folder: "skills/one" }),
    row("c", "d", { folder: "skills/two" }),
  ]);
  assert.equal(isolated.gapCount, 0);
});

test("repeated notices from separate operations remain visible and do not bridge", () => {
  const inputs = [
    row("a", "b", { operation: "download" }),
    row("a", "b", { operation: "load" }),
    row("c", "d", { operation: "download" }),
  ];
  const result = analyzeNoticeRevisionChainBreaks(inputs);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(
    result.entries.map((entry) => entry.operation),
    ["download", "load", "download"],
  );
  assert.equal(result.gapCount, 1);
  assert.equal(result.entries[2].missingFromVersion, commit("b"));
  const html = renderNodes([noticeRevisionChainBreaksSection(inputs)]);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.deepEqual(
    hrefs(html),
    inputs.map((entry) => entry.notice.changesUrl),
  );
});

test("a later review that supplies the missing transition closes the gap", () => {
  const interrupted = [row("a", "b"), row("c", "d")];
  assert.equal(analyzeNoticeRevisionChainBreaks(interrupted).gapCount, 1);

  const laterReview = [row("a", "b"), row("b", "c"), row("c", "d")];
  const result = analyzeNoticeRevisionChainBreaks(laterReview);
  assert.equal(result.gapCount, 0);
  assert.deepEqual(
    result.entries.map((entry) => entry.hasGapBefore),
    [false, false, false],
  );
});
