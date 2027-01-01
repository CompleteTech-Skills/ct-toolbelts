import assert from "node:assert/strict";
import test from "node:test";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  recipientImportRowStatusView,
  buildRecipientImportRowStatus,
} from "../packages/picker/src/recipient-import-row-status.ts";
import {
  groupRecipientMixedRevisionAccess,
  recipientMixedRevisionAccessView,
} from "../packages/picker/src/recipient-mixed-revision-access.ts";

const repo = "github.com/example/guides";
const otherRepo = "github.com/example/manuals";
const prefixA = "a".repeat(39) + "1";
const prefixB = "a".repeat(39) + "2";
const fingerprint = "sha256:" + "1".repeat(64);

function skill(name, path, commit, repository = repo) {
  return { kind: "skill", name, path, repo: repository, commit };
}

function preview(items) {
  const belt = { format_version: 1, name: "sample", version: "1.0.0", items };
  return {
    status: "preview",
    belt,
    rows: projectImportRows(belt),
    text: JSON.stringify(belt),
    description: null,
  };
}

function formChoices(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map(
      (form) =>
        form.children.find(
          (node) => node.tag === "input" && node.attrs.name === "choice",
        )?.attrs.value,
    );
}

test("unavailable folders group by repository and full revision with original repeated row positions", () => {
  const input = preview([
    skill("guide", "docs/guide", prefixA),
    {
      kind: "tool",
      server: "missing-local",
      tools: [{ name: "inspect", fingerprint }],
    },
    skill("guide", "docs/guide", prefixA),
    skill("setup", "docs/setup", prefixA),
    skill("other-repo", "manual/start", prefixA, otherRepo),
    skill("different-full-commit", "docs/next", prefixB),
    skill("unknown-one", "docs/unknown-one", prefixA, otherRepo),
    skill("unknown-two", "docs/unknown-two", prefixA, otherRepo),
    skill("available", "docs/available", prefixB, "github.com/example/public"),
  ]);
  const calls = { repo: 0, server: 0 };
  const review = buildRecipientImportRowStatus(input, {
    repoAccess(repository) {
      calls.repo += 1;
      if (repository === "github.com/example/public") return "readable";
      if (repository === otherRepo && calls.repo >= 6) return "unknown";
      return "no-access";
    },
    serverPresent() {
      calls.server += 1;
      return false;
    },
  });
  const callsAfterAvailability = { ...calls };

  const grouped = groupRecipientMixedRevisionAccess(review);
  assert.deepEqual(grouped, [
    {
      reason: "repo-no-access",
      repositories: [
        {
          repo,
          revisions: [
            {
              commit: prefixA,
              folders: [
                { rowPosition: 1, name: "guide", path: "docs/guide" },
                { rowPosition: 3, name: "guide", path: "docs/guide" },
                { rowPosition: 4, name: "setup", path: "docs/setup" },
              ],
            },
            {
              commit: prefixB,
              folders: [
                {
                  rowPosition: 6,
                  name: "different-full-commit",
                  path: "docs/next",
                },
              ],
            },
          ],
        },
        {
          repo: otherRepo,
          revisions: [
            {
              commit: prefixA,
              folders: [
                { rowPosition: 5, name: "other-repo", path: "manual/start" },
              ],
            },
          ],
        },
      ],
    },
    {
      reason: "repo-not-checked",
      repositories: [
        {
          repo: otherRepo,
          revisions: [
            {
              commit: prefixA,
              folders: [
                {
                  rowPosition: 7,
                  name: "unknown-one",
                  path: "docs/unknown-one",
                },
                {
                  rowPosition: 8,
                  name: "unknown-two",
                  path: "docs/unknown-two",
                },
              ],
            },
          ],
        },
      ],
    },
  ]);

  const base = recipientImportRowStatusView(review);
  const view = recipientMixedRevisionAccessView(review);
  const detail = view.body.find(
    (node) => node.attrs?.["aria-label"] === "Unavailable repository revisions",
  );
  assert.ok(detail);
  assert.deepEqual(
    view.body.filter((node) => node !== detail),
    base.body,
  );
  assert.deepEqual(formChoices(view), ["load-rest", "cancel"]);
  assert.equal(review.counts.remainingBeltEntries, 1);
  assert.equal(calls.repo, callsAfterAvailability.repo);
  assert.equal(calls.server, callsAfterAvailability.server);

  const html = renderNodes([detail]);
  assert.match(html, /Repository access unavailable/);
  assert.match(html, /Repository access unknown \(could not be checked\)/);
  assert.match(html, new RegExp(`${prefixA}.*Row 1.*Row 3.*Row 4`));
  assert.match(html, new RegExp(`${prefixB}.*different-full-commit`));
  assert.doesNotMatch(html, /missing-local|inspect/);
  assert.match(html, /unknown-one/);
  assert.match(html, /unknown-two/);
  assert.doesNotMatch(html, /<strong>available<\/strong>/);
});
