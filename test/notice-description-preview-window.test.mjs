import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { compareToolDescriptionDetail } from "../packages/picker/src/notice-definition-value-diff.ts";

const softWarningDecision = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

const approvalRequiredDecision = Object.freeze({
  outcome: "approval-required",
  reason: "This version differs from the exact approved version.",
  requiresHumanApproval: true,
});

async function makeFixture({
  server = "alpha",
  name = "lookup",
  beforeDescription,
  afterDescription,
  changedFields = ["description"],
}) {
  const beforeDef =
    beforeDescription === undefined
      ? { name }
      : { name, description: beforeDescription };
  const afterDef =
    afterDescription === undefined
      ? { name }
      : { name, description: afterDescription };
  const previousFingerprint = await toolFingerprint(beforeDef);
  const currentFingerprint = await toolFingerprint(afterDef);
  const notice = createUpdateNotice(softWarningDecision, {
    kind: "tool",
    server,
    name,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
  assert.ok(notice, "expected a soft-warning update notice");
  return {
    notice,
    before: { server, definition: beforeDef },
    after: { server, definition: afterDef },
  };
}

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function extractPreText(view) {
  assert.ok(view, "expected a rendered view element");
  const pre = view.children.find((child) => child && child.tag === "pre");
  assert.ok(pre, "expected a <pre> element in rendered picker detail");
  return pre.children.join("");
}

function decodeHtmlBasic(html) {
  return html
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

test("one-line change after a long shared prefix shows aligned bounded excerpt and matches rendered detail", async () => {
  const prefix = "Shared introduction sentence. ".repeat(20);
  const { notice, before, after } = await makeFixture({
    beforeDescription: `${prefix}OLD_VALUE`,
    afterDescription: `${prefix}NEW_VALUE`,
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 90,
  });

  assert.equal(preview.status, "changed");
  assert.equal(preview.truncated, true);
  assert.ok(preview.plainText.includes(notice.previousVersion));
  assert.ok(preview.plainText.includes(notice.currentVersion));
  assert.match(preview.plainText, /^- \.\.\..*OLD_VALUE$/m);
  assert.match(preview.plainText, /^\+ \.\.\..*NEW_VALUE$/m);
  assert.match(
    preview.plainText,
    /Preview truncated around the first difference/,
  );
  assert.match(preview.plainText, /omitted before excerpt/);
  assert.doesNotMatch(
    preview.plainText,
    /Shared introduction sentence\. Shared introduction sentence\./,
  );

  const removedLine = preview.lines.find((line) => line.kind === "removed");
  const addedLine = preview.lines.find((line) => line.kind === "added");
  assert.ok(removedLine && addedLine);
  assert.equal(
    removedLine.text.slice(0, removedLine.text.indexOf("OLD_VALUE")),
    addedLine.text.slice(0, addedLine.text.indexOf("NEW_VALUE")),
    "old and new excerpts must align on the same leading context",
  );

  const preText = extractPreText(preview.view);
  const html = renderNodes([preview.view]);
  assert.ok(preview.plainText.endsWith(preText));
  assert.ok(html.includes(notice.previousVersion));
  assert.ok(html.includes(notice.currentVersion));
  assert.ok(decodeHtmlBasic(html).includes(preText));

  const full = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
    previewLimit: 90,
  });
  assert.equal(full.truncated, false);
  assert.equal(full.previousDescription, `${prefix}OLD_VALUE`);
  assert.equal(full.currentDescription, `${prefix}NEW_VALUE`);
  assert.match(full.plainText, new RegExp(`^- ${prefix}OLD_VALUE$`, "m"));
  assert.match(full.plainText, new RegExp(`^\\+ ${prefix}NEW_VALUE$`, "m"));
  assert.doesNotMatch(full.plainText, /Preview truncated/);
});

test("multiline changes after a long prefix align context lines and mark omissions before and after", async () => {
  const longIntro = "Intro line with shared text.\n".repeat(15);
  const longTail = "\n" + "Trailing shared line.\n".repeat(15);
  const beforeDescription = `${longIntro}Keep A\nOld B\nKeep C${longTail}`;
  const afterDescription = `${longIntro}Keep A\nNew B\nKeep C${longTail}`;
  const { notice, before, after } = await makeFixture({
    beforeDescription,
    afterDescription,
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 80,
  });

  assert.equal(preview.status, "changed");
  assert.equal(preview.truncated, true);
  assert.match(preview.plainText, /omitted before and after excerpt/);
  assert.ok(
    preview.lines.some((l) => l.kind === "removed" && l.text.includes("Old B")),
  );
  assert.ok(
    preview.lines.some((l) => l.kind === "added" && l.text.includes("New B")),
  );
  assert.ok(
    preview.lines.some((l) => l.kind === "context" && l.text.startsWith("...")),
  );
  assert.ok(preview.lines.some((l) => l.text.endsWith("...")));

  const preText = extractPreText(preview.view);
  assert.ok(preview.plainText.endsWith(preText));
});

test("distinguishes an insertion at the end from a deletion at the end", async () => {
  const base = "Base description text. ".repeat(16);
  const suffix = " added-tail-marker";

  const insertionFixture = await makeFixture({
    beforeDescription: base,
    afterDescription: `${base}${suffix}`,
  });
  const insertion = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: insertionFixture.notice,
    before: insertionFixture.before,
    after: insertionFixture.after,
    open: true,
    fullText: false,
    previewLimit: 60,
  });

  const deletionFixture = await makeFixture({
    beforeDescription: `${base}${suffix}`,
    afterDescription: base,
  });
  const deletion = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: deletionFixture.notice,
    before: deletionFixture.before,
    after: deletionFixture.after,
    open: true,
    fullText: false,
    previewLimit: 60,
  });

  assert.equal(insertion.status, "changed");
  assert.equal(deletion.status, "changed");

  const insRemoved = insertion.lines.find((l) => l.kind === "removed");
  const insAdded = insertion.lines.find((l) => l.kind === "added");
  const delRemoved = deletion.lines.find((l) => l.kind === "removed");
  const delAdded = deletion.lines.find((l) => l.kind === "added");

  assert.ok(insRemoved && insAdded && delRemoved && delAdded);
  assert.ok(!insRemoved.text.includes("added-tail-marker"));
  assert.ok(insAdded.text.includes("added-tail-marker"));
  assert.ok(delRemoved.text.includes("added-tail-marker"));
  assert.ok(!delAdded.text.includes("added-tail-marker"));
  assert.notEqual(insertion.plainText, deletion.plainText);

  // When an insertion extends beyond the window, only the longer side gets a trailing marker.
  const longInsertionFixture = await makeFixture({
    beforeDescription: base,
    afterDescription: `${base}${"Z".repeat(200)}`,
  });
  const longInsertion = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: longInsertionFixture.notice,
    before: longInsertionFixture.before,
    after: longInsertionFixture.after,
    open: true,
    fullText: false,
    previewLimit: 60,
  });
  const longInsRemoved = longInsertion.lines.find((l) => l.kind === "removed");
  const longInsAdded = longInsertion.lines.find((l) => l.kind === "added");
  assert.ok(longInsRemoved && longInsAdded);
  assert.ok(!longInsRemoved.text.endsWith("..."));
  assert.ok(longInsAdded.text.endsWith("..."));
});

test("keeps supplementary Unicode characters intact at window boundaries and difference offsets", async () => {
  const prefix = "a".repeat(50) + "😀";
  const { notice, before, after } = await makeFixture({
    beforeDescription: `${prefix}🚀old${"b".repeat(40)}`,
    afterDescription: `${prefix}😁new${"b".repeat(40)}`,
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 30,
  });

  assert.equal(preview.status, "changed");
  assert.equal(preview.truncated, true);
  assert.equal(hasLoneSurrogate(preview.plainText), false);
  for (const line of preview.lines) {
    assert.equal(hasLoneSurrogate(line.text), false);
  }
  const preText = extractPreText(preview.view);
  assert.equal(hasLoneSurrogate(preText), false);
  assert.ok(preview.plainText.includes("🚀"));
  assert.ok(preview.plainText.includes("😁"));

  // Cut right inside a supplementary pair at start preview.
  const startPrefix = "a".repeat(29) + "😀";
  const startPair = await makeFixture({
    beforeDescription: `${startPrefix}OLD`,
    afterDescription: `${startPrefix}NEW`,
  });
  const startPreview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: startPair.notice,
    before: startPair.before,
    after: startPair.after,
    open: true,
    fullText: false,
    previewLimit: 30,
  });
  assert.equal(hasLoneSurrogate(startPreview.plainText), false);
  assert.ok(startPreview.plainText.includes("OLD"));
  assert.ok(startPreview.plainText.includes("NEW"));
});

test("keeps display escapes intact and never leaks raw control characters", async () => {
  const prefix = "x".repeat(80);
  const { notice, before, after } = await makeFixture({
    beforeDescription: `${prefix}\u2028\\literal-old`,
    afterDescription: `${prefix}\u0007\\literal-new`,
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 24,
  });

  assert.equal(preview.status, "changed");
  assert.equal(preview.truncated, true);
  assert.doesNotMatch(preview.plainText, /\u2028|\u0007/);
  assert.ok(preview.plainText.includes("\\u2028"));
  assert.ok(preview.plainText.includes("\\u0007"));
  assert.ok(preview.plainText.includes("\\\\"));

  const preText = extractPreText(preview.view);
  assert.doesNotMatch(preText, /\u2028|\u0007/);
  assert.ok(preview.plainText.endsWith(preText));
});

test("tiny previewLimit still reveals the differing token cleanly without breaking Unicode or escapes", async () => {
  const emojiFixture = await makeFixture({
    beforeDescription: `${"a".repeat(30)}😀`,
    afterDescription: `${"a".repeat(30)}😁`,
  });
  const emojiPreview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: emojiFixture.notice,
    before: emojiFixture.before,
    after: emojiFixture.after,
    open: true,
    fullText: false,
    previewLimit: 1,
  });
  assert.equal(emojiPreview.status, "changed");
  assert.equal(emojiPreview.truncated, true);
  assert.equal(hasLoneSurrogate(emojiPreview.plainText), false);
  assert.ok(emojiPreview.plainText.includes("...😀"));
  assert.ok(emojiPreview.plainText.includes("...😁"));

  const escapeFixture = await makeFixture({
    beforeDescription: `${"a".repeat(30)}\u0007`,
    afterDescription: `${"a".repeat(30)}z`,
  });
  const escapePreview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: escapeFixture.notice,
    before: escapeFixture.before,
    after: escapeFixture.after,
    open: true,
    fullText: false,
    previewLimit: 3,
  });
  assert.equal(escapePreview.status, "changed");
  assert.equal(escapePreview.truncated, true);
  assert.doesNotMatch(escapePreview.plainText, /\u0007/);
  assert.ok(escapePreview.plainText.includes("\\u0007"));
  assert.ok(escapePreview.plainText.includes("z"));
});

test("trailing whitespace change after a long prefix preserves whitespace-only explanation and shows the difference", async () => {
  const prefix = "Shared guidance line. ".repeat(15);
  const { notice, before, after } = await makeFixture({
    beforeDescription: `${prefix}end`,
    afterDescription: `${prefix}end   \n`,
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 60,
  });

  assert.equal(preview.status, "whitespace-only");
  assert.equal(preview.truncated, true);
  assert.match(preview.summary, /whitespace-only/i);
  assert.match(preview.plainText, /Whitespace-only change detected\./);
  assert.match(preview.plainText, /Previous \(escaped\): "\.\.\..*end"/);
  assert.match(preview.plainText, /Current \(escaped\): "\.\.\..*end   \\n"/);

  const preText = extractPreText(preview.view);
  assert.ok(preview.plainText.endsWith(preText));
  const html = renderNodes([preview.view]);
  assert.ok(html.includes("Whitespace-only change detected."));
  assert.ok(decodeHtmlBasic(html).includes(preText));

  const full = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
    previewLimit: 60,
  });
  assert.equal(full.status, "whitespace-only");
  assert.equal(full.truncated, false);
  assert.equal(full.previousDescription, `${prefix}end`);
  assert.equal(full.currentDescription, `${prefix}end   \n`);
  assert.doesNotMatch(full.plainText, /Preview truncated/);
});

test("preserves ordinary short previews and refuses unauthorized or closed requests", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDescription: "Read local records.",
    afterDescription: "Write local records.",
  });

  const shortPreview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 100,
  });
  assert.equal(shortPreview.status, "changed");
  assert.equal(shortPreview.truncated, false);
  assert.doesNotMatch(shortPreview.plainText, /\.\.\./);
  assert.match(shortPreview.plainText, /^- Read local records\.$/m);
  assert.match(shortPreview.plainText, /^\+ Write local records\.$/m);

  const closed = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: false,
  });
  assert.equal(closed.status, "closed");
  assert.equal(closed.plainText, "");
  assert.equal(closed.view, null);

  const denied = await compareToolDescriptionDetail({
    decision: approvalRequiredDecision,
    notice,
    before,
    after,
    open: true,
  });
  assert.equal(denied.status, "not-soft-warning");
  assert.equal(denied.plainText, "");
  assert.equal(denied.view, null);
});
