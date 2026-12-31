import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importReviewPinSharingSection,
  importReviewPinSharingView,
} from "../packages/picker/src/import-review-pin-sharing.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example/skills";
const other = "github.com/example/other";
const shared = "a".repeat(39) + "f";
const distinct = "a".repeat(39) + "0";

function skill(name, path, commit, repository = repo) {
  return { kind: "skill", name, repo: repository, path, commit };
}

const server = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [
    { name: "check_links", fingerprint: "sha256:" + "1".repeat(64) },
    { name: "check_headers", fingerprint: "sha256:" + "2".repeat(64) },
  ],
};

function filePreview(items, extra = {}) {
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      format_version: 1,
      name: "site-review",
      version: "1.0.0",
      items,
      ...extra,
    }),
  );
  async function* chunks() {
    for (let i = 0; i < bytes.length; i += 37) yield bytes.subarray(i, i + 37);
  }
  return previewImport(
    { kind: "file", path: "site-review.json" },
    {
      async openFile() {
        return { isFile: true, chunks: chunks() };
      },
      fetch: () => assert.fail("Unexpected network request"),
    },
  );
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

test("groups skills by repository and full commit while counting every tool row", async () => {
  const preview = await filePreview([
    skill("inspect", "skills/html", shared),
    server,
    skill("publish", "skills/release", distinct),
    skill("inspect", "skills/html", shared, other),
    skill("check", "skills/css", shared),
  ]);
  assert.equal(preview.status, "preview");
  const before = structuredClone(preview);
  const section = importReviewPinSharingSection(preview);
  const groups = section.children.filter((node) => node.tag === "section");
  assert.deepEqual(
    groups.map((group) =>
      group.children.map((node) =>
        node.tag === "ul" ? node.children.map(text) : text(node),
      ),
    ),
    [
      [
        repo,
        "These skills are pinned to 2 different commits.",
        "Commit " + shared,
        [
          "Preview row 1 — inspect in skills/html",
          "Preview row 6 — check in skills/css",
        ],
        "Commit " + distinct,
        ["Preview row 4 — publish in skills/release"],
      ],
      [
        other,
        "1 pinned commit.",
        "Commit " + shared,
        ["Preview row 5 — inspect in skills/html"],
      ],
    ],
  );
  assert.match(text(section), /preview order/i);
  assert.doesNotMatch(text(section), /newer|older|latest|upgrade|downgrade/i);
  assert.doesNotMatch(
    renderNodes([section]),
    /<(?:a|form|input|button)\b|site-tools|check_links|check_headers/,
  );
  assert.deepEqual(preview, before);
});

test("adds only the pin section to the complete review with its original controls", async () => {
  const preview = await filePreview([
    skill("first", ".", shared),
    server,
    skill("second", "lib", distinct),
  ]);
  assert.equal(preview.status, "preview");
  const options = { notice: "Review all rows", previewId: "sample-preview" };
  const base = importReviewView(preview, options);
  const view = importReviewPinSharingView(preview, options);
  const section = importReviewPinSharingSection(preview);
  const html = renderNodes(view.body);
  const addition = renderNodes([section]);
  assert.ok(html.includes(addition));
  assert.equal(html.replace(addition, ""), renderNodes(base.body));
  assert.equal(view.title, base.title);
  assert.equal(view.announcement, base.announcement);
  for (const value of [
    server.server,
    server.package,
    ...server.tools.map((t) => t.name),
  ]) {
    assert.ok(html.includes(value));
  }
});

test("a shared 64-digit pin does not suggest different commits", async () => {
  const commit = "b".repeat(64);
  const preview = await filePreview([
    skill("audit", ".", commit),
    skill("audit", "checks", commit),
  ]);
  assert.equal(preview.status, "preview");
  const section = importReviewPinSharingSection(preview);
  assert.equal(text(section).split(commit).length, 2);
  assert.doesNotMatch(text(section), /different commits/i);
  assert.match(text(section), /Preview row 1 — audit in \./);
  assert.match(text(section), /Preview row 2 — audit in checks/);
});

test("tool-only, invalid and failed imports keep the original review without pin groups", async () => {
  const tools = await filePreview([server]);
  const invalid = await filePreview([skill("bad", ".", "abc")]);
  const claimedTrust = await filePreview([skill("valid", ".", shared)], {
    trusted: true,
  });
  const failed = await previewImport(
    { kind: "file", path: "missing.json" },
    {
      async openFile() {
        throw new Error("Unavailable");
      },
      fetch: () => assert.fail("Unexpected network request"),
    },
  );
  assert.equal(tools.status, "preview");
  assert.equal(invalid.status, "invalid");
  assert.equal(claimedTrust.status, "invalid");
  assert.equal(failed.status, "failed");
  for (const result of [tools, invalid, claimedTrust, failed]) {
    assert.equal(importReviewPinSharingSection(result), null);
    assert.deepEqual(
      importReviewPinSharingView(result),
      importReviewView(result),
    );
  }
});
