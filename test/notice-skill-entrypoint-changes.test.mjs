import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  buildNoticeSkillEntrypointChanges,
  classifyNoticeSkillEntrypointChanges,
  noticeSkillEntrypointChangesView,
  renderNoticeSkillEntrypointChangesSection,
} from "../packages/picker/src/notice-skill-entrypoint-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

const repository = "github.com/example-org/sample-skills";
const oldCommit = "a".repeat(40);
const newCommit = "b".repeat(40);

function makeSkillNotice(
  name = "helper",
  previousCommit = oldCommit,
  currentCommit = newCommit,
) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function makeComparator(diff) {
  return async ({ from, to }) => ({
    complete: true,
    identities: { from, to },
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
    ...diff,
  });
}

test("classifies root SKILL.md byte edit only and preserves notice metadata", async () => {
  const notice = makeSkillNotice("alpha-skill");
  const result = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/alpha",
    cacheRoot: "/synthetic/cache",
    compareRevisions: makeComparator({
      byteChanged: ["SKILL.md"],
    }),
  });

  assert.equal(result.scope, "entrypoint-only");
  assert.equal(result.entrypointChanged, true);
  assert.deepEqual(result.entrypointChanges, ["edited"]);
  assert.equal(result.supportingChanged, false);
  assert.equal(result.supportingFileCount, 0);
  assert.equal(result.name, "alpha-skill");
  assert.equal(result.previousVersion, oldCommit);
  assert.equal(result.currentVersion, newCommit);
  assert.equal(result.changesUrl, notice.changesUrl);
  assert.equal(result.warningText, notice.text);
  assert.match(result.explanation, /main SKILL\.md instructions only/i);
  assert.match(result.explanation, /byte edit/i);

  const html = renderNodes([noticeSkillEntrypointChangesView(result)]);
  assert.ok(html.includes("alpha-skill"));
  assert.ok(html.includes(oldCommit));
  assert.ok(html.includes(newCommit));
  assert.ok(html.includes(notice.changesUrl));
  assert.ok(html.includes(notice.text));
  assert.ok(html.includes("SKILL.md"));
  assert.ok(html.includes("byte edit"));
  assert.ok(!html.includes("<form"));
});

test("distinguishes addition, removal, executable-bit-only, and byte+mode changes on SKILL.md", async (t) => {
  const cases = [
    {
      name: "addition",
      diff: { added: ["SKILL.md"] },
      expectedKinds: ["added"],
      pattern: /added/i,
    },
    {
      name: "removal",
      diff: { removed: ["SKILL.md"] },
      expectedKinds: ["removed"],
      pattern: /removed/i,
    },
    {
      name: "executable-bit-only",
      diff: { executableOnly: ["SKILL.md"] },
      expectedKinds: ["mode-only"],
      pattern: /executable-bit-only change/i,
    },
    {
      name: "byte edit and executable-bit",
      diff: { byteChanged: ["SKILL.md"], executableChanged: ["SKILL.md"] },
      expectedKinds: ["content-and-mode"],
      pattern: /byte edit and executable-bit change/i,
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const notice = makeSkillNotice("entrypoint-case");
      const result = await buildNoticeSkillEntrypointChanges({
        notice,
        repository,
        folder: "skills/case",
        cacheRoot: "/synthetic/cache",
        compareRevisions: makeComparator(entry.diff),
      });
      assert.equal(result.scope, "entrypoint-only");
      assert.deepEqual(result.entrypointChanges, entry.expectedKinds);
      assert.match(result.explanation, entry.pattern);
      assert.equal(result.supportingFileCount, 0);
    });
  }
});

test("treats nested SKILL.md as a supporting file, not the root entrypoint", async () => {
  const notice = makeSkillNotice("nested-example");
  const result = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/nested",
    cacheRoot: "/synthetic/cache",
    compareRevisions: makeComparator({
      byteChanged: ["examples/SKILL.md"],
      added: ["templates/demo/SKILL.md"],
      executableOnly: ["scripts/run.sh"],
    }),
  });

  assert.equal(result.scope, "supporting-only");
  assert.equal(result.entrypointChanged, false);
  assert.deepEqual(result.entrypointChanges, []);
  assert.equal(result.supportingChanged, true);
  assert.equal(result.supportingFileCount, 3);
  assert.deepEqual(result.supportingFiles.edited, ["examples/SKILL.md"]);
  assert.deepEqual(result.supportingFiles.added, ["templates/demo/SKILL.md"]);
  assert.deepEqual(result.supportingFiles.modeOnly, ["scripts/run.sh"]);
  assert.match(result.explanation, /supporting files only/i);
  assert.match(result.explanation, /did not change/i);

  const html = renderNodes([noticeSkillEntrypointChangesView(result)]);
  assert.ok(html.includes("Supporting files only changed"));
  assert.ok(html.includes("examples/SKILL.md"));
  assert.ok(html.includes("templates/demo/SKILL.md"));
  assert.ok(html.includes("scripts/run.sh"));
  assert.ok(!html.includes("Root SKILL.md"));
});

test("classifies changes to both root SKILL.md and supporting files", async () => {
  const notice = makeSkillNotice("both-changed");
  const result = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/both",
    cacheRoot: "/synthetic/cache",
    compareRevisions: makeComparator({
      byteChanged: ["SKILL.md", "notes.md", "run.sh"],
      executableChanged: ["run.sh"],
      added: ["examples/SKILL.md"],
      removed: ["old.txt"],
      executableOnly: ["check.sh"],
    }),
  });

  assert.equal(result.scope, "both");
  assert.equal(result.entrypointChanged, true);
  assert.deepEqual(result.entrypointChanges, ["edited"]);
  assert.equal(result.supportingChanged, true);
  assert.equal(result.supportingFileCount, 5);
  assert.deepEqual(result.supportingFiles.added, ["examples/SKILL.md"]);
  assert.deepEqual(result.supportingFiles.removed, ["old.txt"]);
  assert.deepEqual(result.supportingFiles.edited, ["notes.md", "run.sh"]);
  assert.deepEqual(result.supportingFiles.modeOnly, ["check.sh"]);
  assert.deepEqual(result.supportingFiles.contentAndMode, ["run.sh"]);
  assert.match(result.explanation, /both the main SKILL\.md instructions/i);

  const html = renderNodes([noticeSkillEntrypointChangesView(result)]);
  assert.ok(
    html.includes("Main SKILL.md instructions and supporting files changed"),
  );
  assert.ok(html.includes("byte edit and executable-bit change"));
  assert.ok(html.includes("Supporting executable-bit-only files"));
  assert.ok(html.includes(notice.changesUrl));
});

test("classifies unchanged cached folder comparisons", async () => {
  const notice = makeSkillNotice("unchanged-skill");
  const result = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/unchanged",
    cacheRoot: "/synthetic/cache",
    compareRevisions: makeComparator({}),
  });

  assert.equal(result.scope, "unchanged");
  assert.equal(result.entrypointChanged, false);
  assert.deepEqual(result.entrypointChanges, []);
  assert.equal(result.supportingChanged, false);
  assert.equal(result.supportingFileCount, 0);
  assert.match(result.explanation, /neither/i);

  const html = renderNodes([noticeSkillEntrypointChangesView(result)]);
  assert.ok(html.includes("No changes in cached comparison"));
  assert.ok(html.includes(notice.changesUrl));
  assert.ok(html.includes(notice.text));
});

test("reports unknown instruction change when a pin is missing or comparison fails", async () => {
  const notice = makeSkillNotice("missing-pin-skill");
  const missingResult = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/missing",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => ({
      complete: false,
      identities: { from, to },
      missing: [to],
    }),
  });

  assert.equal(missingResult.scope, "unknown");
  assert.equal(missingResult.entrypointChanged, null);
  assert.equal(missingResult.supportingChanged, null);
  assert.equal(missingResult.unavailableReason, "missing-pins");
  assert.deepEqual(missingResult.missing, [
    { repository, folder: "skills/missing", commit: newCommit },
  ]);
  assert.match(missingResult.explanation, /unknown/i);
  assert.equal(missingResult.changesUrl, notice.changesUrl);

  const missingHtml = renderNodes([
    noticeSkillEntrypointChangesView(missingResult),
  ]);
  assert.ok(missingHtml.includes("Instruction change is unknown"));
  assert.ok(missingHtml.includes("Missing cached pins (1)"));
  assert.ok(missingHtml.includes(newCommit));
  assert.ok(missingHtml.includes(notice.changesUrl));

  const errorResult = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/error",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async () => {
      throw new Error("synthetic read failure");
    },
  });
  assert.equal(errorResult.scope, "unknown");
  assert.equal(errorResult.entrypointChanged, null);
  assert.equal(errorResult.unavailableReason, "comparison-error");
  assert.match(errorResult.explanation, /unknown/i);

  const mismatchResult = await buildNoticeSkillEntrypointChanges({
    notice,
    repository,
    folder: "skills/mismatch",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => ({
      complete: true,
      identities: {
        from: { ...from, folder: "skills/other" },
        to: { ...to, folder: "skills/other" },
      },
      added: ["SKILL.md"],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    }),
  });
  assert.equal(mismatchResult.scope, "unknown");
  assert.equal(mismatchResult.entrypointChanged, null);
  assert.equal(mismatchResult.unavailableReason, "identity-mismatch");
  assert.match(mismatchResult.explanation, /unknown/i);
});

test("handles reversed comparisons by flipping addition and removal while keeping reversed link", async () => {
  const forwardNotice = makeSkillNotice("reversible", oldCommit, newCommit);
  const reverseNotice = makeSkillNotice("reversible", newCommit, oldCommit);

  const forward = await buildNoticeSkillEntrypointChanges({
    notice: forwardNotice,
    repository,
    folder: "skills/rev",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => {
      const reversed = from.commit === newCommit && to.commit === oldCommit;
      return {
        complete: true,
        identities: { from, to },
        added: reversed ? [] : ["SKILL.md"],
        removed: reversed ? ["SKILL.md"] : [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
      };
    },
  });

  const reverse = await buildNoticeSkillEntrypointChanges({
    notice: reverseNotice,
    repository,
    folder: "skills/rev",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => {
      const reversed = from.commit === newCommit && to.commit === oldCommit;
      return {
        complete: true,
        identities: { from, to },
        added: reversed ? [] : ["SKILL.md"],
        removed: reversed ? ["SKILL.md"] : [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
      };
    },
  });

  assert.equal(forward.scope, "entrypoint-only");
  assert.deepEqual(forward.entrypointChanges, ["added"]);
  assert.equal(forward.changesUrl, forwardNotice.changesUrl);

  assert.equal(reverse.scope, "entrypoint-only");
  assert.deepEqual(reverse.entrypointChanges, ["removed"]);
  assert.equal(reverse.previousVersion, newCommit);
  assert.equal(reverse.currentVersion, oldCommit);
  assert.equal(reverse.changesUrl, reverseNotice.changesUrl);
});

test("keeps identical filenames in separate folders isolated", async () => {
  const notice = makeSkillNotice("shared-name");
  const compareRevisions = async ({ from, to }) => {
    if (from.folder === "skills/alpha/shared-name") {
      return {
        complete: true,
        identities: { from, to },
        added: [],
        removed: [],
        byteChanged: ["SKILL.md"],
        executableOnly: [],
        executableChanged: [],
      };
    }
    return {
      complete: true,
      identities: { from, to },
      added: ["examples/SKILL.md"],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    };
  };

  const [alphaView, betaView] = await Promise.all([
    renderNoticeSkillEntrypointChangesSection({
      notice,
      repository,
      folder: "skills/alpha/shared-name",
      cacheRoot: "/synthetic/cache",
      compareRevisions,
    }),
    renderNoticeSkillEntrypointChangesSection({
      notice,
      repository,
      folder: "skills/beta/shared-name",
      cacheRoot: "/synthetic/cache",
      compareRevisions,
    }),
  ]);

  const alphaHtml = renderNodes([alphaView]);
  const betaHtml = renderNodes([betaView]);

  assert.ok(alphaHtml.includes("skills/alpha/shared-name"));
  assert.ok(alphaHtml.includes("Main SKILL.md instructions changed"));
  assert.ok(!alphaHtml.includes("examples/SKILL.md"));
  assert.ok(!alphaHtml.includes("skills/beta/shared-name"));

  assert.ok(betaHtml.includes("skills/beta/shared-name"));
  assert.ok(betaHtml.includes("Supporting files only changed"));
  assert.ok(betaHtml.includes("examples/SKILL.md"));
  assert.ok(!betaHtml.includes("Main SKILL.md instructions changed"));
  assert.ok(!betaHtml.includes("skills/alpha/shared-name"));
});

test("rejects non-skill notices in classifyNoticeSkillEntrypointChanges", () => {
  const toolNotice = createUpdateNotice(decision, {
    kind: "tool",
    name: "check",
    server: "srv",
    previousFingerprint: `sha256:${"1".repeat(64)}`,
    currentFingerprint: `sha256:${"2".repeat(64)}`,
  });
  assert.throws(
    () =>
      classifyNoticeSkillEntrypointChanges({
        status: "unchanged",
        name: "check",
        repository,
        folder: "tools/check",
        previousVersion: toolNotice.previousVersion,
        currentVersion: toolNotice.currentVersion,
        warningText: toolNotice.text,
        changesUrl: null,
        notice: toolNotice,
        added: [],
        removed: [],
        edited: [],
        modeOnly: [],
        contentAndMode: [],
        missing: [],
        unavailableReason: null,
        counts: {
          added: 0,
          removed: 0,
          edited: 0,
          modeOnly: 0,
          contentAndMode: 0,
        },
        summaryText: "",
      }),
    TypeError,
  );
});
