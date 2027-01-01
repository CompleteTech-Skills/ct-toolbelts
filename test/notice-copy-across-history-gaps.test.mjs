import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { formatNoticeVersionCopyList } from "../packages/picker/src/notice-version-copy.ts";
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

function row(folder, previous, current, link) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name: "review",
    repository,
    previousCommit: commit(previous),
    currentCommit: commit(current),
  });
  return {
    folder,
    notice: { ...notice, changesUrl: link },
    repository,
    operation: "load",
  };
}

function parseCopyBlocks(text) {
  return text.split("\n\n").map((block) => {
    const lines = block.split("\n");
    return new Map(
      lines.slice(1).map((line) => {
        const separator = line.indexOf(": ");
        assert.ok(separator > 0, `expected labeled line, got ${line}`);
        return [line.slice(0, separator), line.slice(separator + 2)];
      }),
    );
  });
}

test("interleaved same-named notices retain comparisons across a folder history gap", () => {
  const inputs = [
    row(
      "skills/continuous",
      "a",
      "b",
      "https://example.invalid/continuous/a-b",
    ),
    row("skills/gapped", "a", "b", "https://example.invalid/gapped/a-b"),
    row(
      "skills/continuous",
      "b",
      "c",
      "https://example.invalid/continuous/b-c",
    ),
    row("skills/gapped", "c", "d", "https://example.invalid/gapped/c-d"),
    row(
      "skills/continuous",
      "c",
      "d",
      "https://example.invalid/continuous/c-d",
    ),
    row("skills/gapped", "d", "c", "https://example.invalid/gapped/d-c"),
  ];
  const notices = inputs.map((input) => input.notice);

  const analysis = analyzeNoticeRevisionChainBreaks(inputs);
  assert.equal(analysis.gapCount, 1);
  assert.deepEqual(
    analysis.entries.map(
      ({
        folder,
        previousVersion,
        currentVersion,
        hasGapBefore,
        isRollback,
      }) => ({
        folder,
        previousVersion,
        currentVersion,
        hasGapBefore,
        isRollback,
      }),
    ),
    [
      {
        folder: "skills/continuous",
        previousVersion: commit("a"),
        currentVersion: commit("b"),
        hasGapBefore: false,
        isRollback: false,
      },
      {
        folder: "skills/gapped",
        previousVersion: commit("a"),
        currentVersion: commit("b"),
        hasGapBefore: false,
        isRollback: false,
      },
      {
        folder: "skills/continuous",
        previousVersion: commit("b"),
        currentVersion: commit("c"),
        hasGapBefore: false,
        isRollback: false,
      },
      {
        folder: "skills/gapped",
        previousVersion: commit("c"),
        currentVersion: commit("d"),
        hasGapBefore: true,
        isRollback: false,
      },
      {
        folder: "skills/continuous",
        previousVersion: commit("c"),
        currentVersion: commit("d"),
        hasGapBefore: false,
        isRollback: false,
      },
      {
        folder: "skills/gapped",
        previousVersion: commit("d"),
        currentVersion: commit("c"),
        hasGapBefore: false,
        isRollback: true,
      },
    ],
  );

  const historyHtml = renderNodes([noticeRevisionChainBreaksSection(inputs)]);
  const historyRows = [...historyHtml.matchAll(/<li>(.*?)<\/li>/g)].map(
    (match) => match[1],
  );
  assert.equal(historyRows.length, inputs.length);
  for (const [index, input] of inputs.entries()) {
    const historyRow = historyRows[index];
    assert.ok(historyRow.includes(input.folder));
    assert.ok(
      historyRow.includes(
        `Full versions: <code>${input.notice.previousVersion}</code> to <code>${input.notice.currentVersion}</code>.`,
      ),
    );
    assert.ok(historyRow.includes(`href="${input.notice.changesUrl}"`));
  }
  const renderedLinks = [
    ...historyHtml.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g),
  ].map((match) => match[1]);
  assert.deepEqual(
    renderedLinks,
    notices.map((notice) => notice.changesUrl),
  );
  assert.match(historyHtml, /Missing transition evidence/);
  assert.ok(
    historyRows[3].includes(
      `the earlier notice ended at <code>${commit("b")}</code> and this notice starts at <code>${commit("c")}</code>.`,
    ),
  );
  assert.doesNotMatch(
    historyHtml,
    new RegExp(`href="[^"]*${commit("b")}\.\.\.${commit("c")}`),
  );

  const blocks = parseCopyBlocks(formatNoticeVersionCopyList(notices));
  assert.equal(blocks.length, inputs.length);
  for (const [index, input] of inputs.entries()) {
    const block = blocks[index];
    assert.equal(block.get("Item"), "review (skill)");
    assert.equal(block.get("Previous version"), input.notice.previousVersion);
    assert.equal(block.get("Current version"), input.notice.currentVersion);
    assert.equal(block.get("Comparison link"), input.notice.changesUrl);
    assert.equal(analysis.entries[index].changesUrl, input.notice.changesUrl);
  }

  // The disconnected gapped history does not remove links from the other folder.
  assert.equal(blocks[4].get("Comparison link"), inputs[4].notice.changesUrl);
  assert.equal(blocks[5].get("Comparison link"), inputs[5].notice.changesUrl);
});
