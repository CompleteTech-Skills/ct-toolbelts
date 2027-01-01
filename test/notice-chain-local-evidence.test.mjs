import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { renderNoticeChainLocalEvidenceSection } from "../packages/picker/src/notice-chain-local-evidence.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/sample-skills";
const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};
const commit = (letter) => letter.repeat(40);

function row(
  previous,
  current,
  folder = "skills/check",
  { name = "check", operation = "load" } = {},
) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit: commit(previous),
    currentCommit: commit(current),
  });
  return { notice, repository, folder, operation };
}

function cachedDiff({ from, to }) {
  return {
    complete: true,
    identities: { from, to },
    added: from.commit === commit("a") ? ["new.txt"] : [],
    removed: from.commit === commit("b") ? ["new.txt"] : [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
    missing: [],
  };
}

const hrefs = (html) =>
  [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g)].map((match) =>
    match[1].replaceAll("&amp;", "&"),
  );

test("A to B to A shows contiguous steps, rollback, and cached intermediate folder changes", async () => {
  const inputs = [row("a", "b"), row("b", "a")];
  const html = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot: "/cache",
      compareRevisions: cachedDiff,
    }),
  ]);
  assert.match(html, /Step 1/);
  assert.match(html, /Step 2/);
  assert.match(html, /returns to an earlier version/i);
  assert.match(html, /new\.txt/);
  assert.match(html, /conceal intervening edits/i);
  assert.deepEqual(
    hrefs(html),
    inputs.map(({ notice }) => notice.changesUrl),
  );
  assert.doesNotMatch(html, /<button|<form/i);
});

test("missing intermediate snapshot and disconnected notice are disclosed", async () => {
  const inputs = [row("a", "b"), row("b", "a"), row("c", "d")];
  let comparison = 0;
  const html = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot: "/cache",
      compareRevisions: async ({ from, to }) => {
        comparison += 1;
        if (comparison === 2) {
          return {
            complete: false,
            identities: { from, to },
            added: [],
            removed: [],
            byteChanged: [],
            executableOnly: [],
            executableChanged: [],
            missing: [from],
          };
        }
        return cachedDiff({ from, to });
      },
    }),
  ]);
  assert.match(html, /missing transition evidence/i);
  assert.match(html, /not cached/i);
  assert.match(html, new RegExp(commit("b")));
  assert.deepEqual(
    hrefs(html),
    inputs.map(({ notice }) => notice.changesUrl),
  );
});

test("same repository sibling folder does not bridge the selected skill chain", async () => {
  const inputs = [row("a", "b", "skills/check"), row("c", "d", "skills/other")];
  const seenFolders = [];
  const html = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot: "/cache",
      compareRevisions: async ({ from, to }) => {
        seenFolders.push(from.folder);
        return cachedDiff({ from, to });
      },
    }),
  ]);
  assert.deepEqual(seenFolders, ["skills/check", "skills/other"]);
  assert.doesNotMatch(html, /missing transition evidence/i);
  assert.match(html, /skills\/check/);
  assert.match(html, /skills\/other/);
});

test("interleaved operations and renamed notices use the displayed chain scope", async () => {
  const inputs = [
    row("a", "b", "skills/check", { name: "old-name", operation: "load" }),
    row("b", "c", "skills/check", { name: "scan-name", operation: "scan" }),
    row("b", "a", "skills/check", { name: "new-name", operation: "load" }),
  ];
  const html = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot: "/cache",
      compareRevisions: cachedDiff,
    }),
  ]);
  assert.match(html, /Step 1: old-name/);
  assert.match(html, /Step 1: scan-name/);
  assert.match(html, /Step 2: new-name/);
  assert.equal((html.match(/returns to an earlier version/gi) ?? []).length, 1);
  assert.match(html, /Step 2: new-name[\s\S]*returns to an earlier version/i);
});

test("a return in a different operation starts that operation at step one", async () => {
  const inputs = [
    row("a", "b", "skills/check", { operation: "load" }),
    row("b", "a", "skills/check", { operation: "scan" }),
  ];
  const html = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot: "/cache",
      compareRevisions: cachedDiff,
    }),
  ]);
  assert.match(html, /Step 1: check[\s\S]*Step 1: check/);
  assert.doesNotMatch(html, /returns to an earlier version/i);
});
