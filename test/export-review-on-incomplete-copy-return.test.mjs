import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { verifyExportPreflightRevision } from "../packages/picker/src/export-portability-preflight.ts";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";

const name = "site-review";
const version = "1.0.0";
const repo = "github.com/example-org/site-skills";
const repositoryVisibility = Object.freeze({ [repo]: "private" });
const links = {
  kind: "skill",
  name: "check-links",
  repo,
  path: "skills/links",
  commit: "a".repeat(40),
};
const layout = { ...links, name: "check-layout", path: "skills/layout" };
const movedLayout = { ...layout, path: "skills/mobile/layout" };
const local = {
  kind: "tool",
  server: "preview-tools",
  tools: [
    { name: "preview_page", fingerprint: `sha256:${"b".repeat(64)}` },
    { name: "list_pages", fingerprint: `sha256:${"c".repeat(64)}` },
  ],
};
const portable = { ...local, package: "npm:@example-org/preview-tools@1.0.0" };

function entry(origin, items) {
  return Object.freeze({
    id: createHash("sha256").update(`${origin}\0${name}`).digest("hex"),
    origin,
    name,
    version,
    // Hold the timestamp fixed so only content can invalidate a saved review.
    storedAt: "2026-12-30T10:00:00.000Z",
    text: JSON.stringify({ format_version: 1, name, version, items }),
  });
}

function assertMatched(review, copy) {
  const check = verifyExportPreflightRevision(review, copy);
  assert.equal(check.ok, true);
  assert.equal(check.reason, "matched");
  assert.equal(check.revision, review.entryRevision);
  assert.equal(check.exported, false);
}

function assertReplaced(previous, copy, current) {
  const check = verifyExportPreflightRevision(previous, copy);
  assert.equal(check.ok, false);
  assert.equal(check.reason, "entry_replaced");
  assert.equal(check.exported, false);
  assert.equal(check.expectedRevision, previous.entryRevision);
  assert.equal(check.currentRevision, current.entryRevision);
  assert.notEqual(check.currentRevision, check.expectedRevision);
}

async function compare(library) {
  const copies = await compareLibraryOriginCopies(library, name);
  const snapshot = structuredClone(copies);
  const result = compareCopyExportWarnings(copies, { repositoryVisibility });
  assert.deepEqual(copies, snapshot);
  assert.equal(result.name, name);
  assert.equal(result.exported, false);
  for (const origin of ["saved", "imported"]) {
    const copy = copies[origin];
    const review = result[`${origin}Review`];
    if (copy.status === "present") {
      assert.equal(review.status, "warnings");
      assert.equal(review.exported, false);
      assert.equal(review.entryOrigin, origin);
      assert.equal(review.entryName, name);
      assert.equal(review.entryVersion, version);
      assertMatched(review, copy);
    } else {
      assert.equal(review, undefined);
    }
  }
  return { copies, result };
}

function assertPrivateSkill(warning, skill) {
  assert.equal(warning.code, "private_repository_skill");
  assert.equal(warning.visibility, "private");
  assert.equal(warning.skillName, skill.name);
  assert.equal(warning.repo, skill.repo);
  assert.equal(warning.path, skill.path);
  assert.equal(warning.commit, skill.commit);
  assert.ok(warning.message.includes(skill.name));
  assert.ok(warning.message.includes(skill.path));
}

test("export warnings follow the saved copy through a read failure and same-version replacement", async () => {
  const saved = entry("saved", [links, layout, local]);
  const imported = entry("imported", [links, layout, portable]);
  let currentSaved = saved;
  const library = {
    async get(id) {
      if (id === imported.id) return imported;
      if (id !== saved.id) return undefined;
      if (!currentSaved) throw new Error("Saved copy temporarily unreadable");
      return currentSaved;
    },
  };

  const { copies: before, result: initial } = await compare(library);
  assert.equal(before.status, "different");
  assert.equal(before.sameVersion, true);
  assert.equal(initial.status, "complete");
  assert.deepEqual(initial.incomplete, {});
  assert.equal(initial.savedReview.warnings.length, 3);
  const [linksWarning, layoutWarning, serverWarning] =
    initial.savedReview.warnings;
  assertPrivateSkill(linksWarning, links);
  assertPrivateSkill(layoutWarning, layout);
  assert.equal(serverWarning.code, "non_portable_server_origin");
  assert.equal(serverWarning.server, local.server);
  assert.equal(serverWarning.originKind, "missing");
  assert.deepEqual(serverWarning.affectedTools, ["preview_page", "list_pages"]);
  assert.ok(serverWarning.message.includes(local.server));
  for (const tool of local.tools) {
    assert.ok(serverWarning.message.includes(tool.name));
  }
  assert.deepEqual(initial.importedReview.warnings, [
    linksWarning,
    layoutWarning,
  ]);
  assert.deepEqual(initial.common, [
    { origin: "both", warning: linksWarning },
    { origin: "both", warning: layoutWarning },
  ]);
  assert.deepEqual(initial.savedOnly, [
    { origin: "saved", warning: serverWarning },
  ]);
  assert.deepEqual(initial.importedOnly, []);

  currentSaved = undefined;
  const { copies: during, result: gap } = await compare(library);
  assert.equal(during.status, "incomplete");
  assert.equal(during.imported.status, "present");
  assert.equal(during.saved.status, "unreadable");
  assert.equal(during.saved.reason, "read-failed");
  assert.equal(gap.status, "incomplete");
  assert.deepEqual(gap.incomplete, { saved: "unreadable" });
  assert.match(gap.summary, /incomplete/i);
  assert.match(gap.summary, /saved is unreadable/i);
  assert.match(gap.summary, /cannot be treated as portable/i);
  assert.equal(gap.savedReview, undefined);
  assert.deepEqual(gap.common, []);
  assert.deepEqual(gap.savedOnly, []);
  assert.deepEqual(gap.importedOnly, [
    { origin: "imported", warning: linksWarning },
    { origin: "imported", warning: layoutWarning },
  ]);
  assert.deepEqual(gap.importedReview, initial.importedReview);
  assertMatched(initial.importedReview, during.imported);
  assertReplaced(initial.savedReview, during.imported, gap.importedReview);

  currentSaved = entry("saved", [links, movedLayout, portable]);
  const { copies: after, result: recovered } = await compare(library);
  assert.equal(after.status, "different");
  assert.equal(after.sameVersion, true);
  assert.equal(after.saved.id, before.saved.id);
  assert.equal(after.saved.storedAt, before.saved.storedAt);
  assert.equal(recovered.status, "complete");
  assert.deepEqual(recovered.incomplete, {});
  assert.deepEqual(recovered.importedReview, initial.importedReview);
  assertMatched(initial.importedReview, after.imported);
  assertReplaced(initial.savedReview, after.saved, recovered.savedReview);

  const movedWarning = recovered.savedReview.warnings[1];
  assertPrivateSkill(movedWarning, movedLayout);
  assert.deepEqual(recovered.savedReview.warnings, [
    linksWarning,
    movedWarning,
  ]);
  assert.deepEqual(recovered.savedReview.nonPortableServers, []);
  assert.deepEqual(recovered.savedReview.servers, [
    {
      server: local.server,
      originKind: "package",
      portableOrigin: true,
      affectedTools: ["preview_page", "list_pages"],
    },
  ]);
  assert.deepEqual(recovered.common, [
    { origin: "both", warning: linksWarning },
  ]);
  assert.deepEqual(recovered.savedOnly, [
    { origin: "saved", warning: movedWarning },
  ]);
  assert.deepEqual(recovered.importedOnly, [
    { origin: "imported", warning: layoutWarning },
  ]);
});
