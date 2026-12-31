import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const enc = new TextEncoder();
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_CHECK = `sha256:${"a".repeat(64)}`;
const FP_SYNC = `sha256:${"b".repeat(64)}`;
const FIXED_NOW = () => new Date("2026-12-30T12:00:00.000Z");

const COMPOSED_DESCRIPTION = "Vérifier café naïve über — 日本語 🧰";
const DECOMPOSED_DESCRIPTION = COMPOSED_DESCRIPTION.normalize("NFD");

assert.notEqual(
  COMPOSED_DESCRIPTION,
  DECOMPOSED_DESCRIPTION,
  "composed and decomposed descriptions must differ as code units",
);

const MULTILINGUAL_TASKS = [
  "vérifier un site",
  "サイトを確認する",
  "verificar un sitio",
  "فحص موقع",
];

function makeBeltYaml(name, description) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.2.3",
    `description: ${JSON.stringify(description)}`,
    "tasks:",
    ...MULTILINGUAL_TASKS.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    "    name: intl-check",
    "    repo: github.com/example-org/intl-skills",
    "    path: skills/intl-check",
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: intl-tools",
    "    package: npm:@example-org/intl-tools@1.2.3",
    "    tools:",
    "      - name: check_text",
    `        fingerprint: ${FP_CHECK}`,
    "      - name: sync_copy",
    `        fingerprint: ${FP_SYNC}`,
    "",
  ].join("\n");
}

function internalMultibyteBoundaries(bytes) {
  const boundaries = [];
  for (let i = 0; i < bytes.byteLength; i++) {
    if ((bytes[i] & 0xc0) === 0x80) {
      boundaries.push(i);
    }
  }
  return boundaries;
}

function singleByteChunks(bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.byteLength; i++) {
    chunks.push(bytes.slice(i, i + 1));
  }
  return chunks;
}

function makeFileDeps(chunks, errorAfter = -1) {
  let opens = 0;
  return {
    get opens() {
      return opens;
    },
    deps: {
      async openFile() {
        opens++;
        return {
          isFile: true,
          chunks: (async function* () {
            for (let i = 0; i < chunks.length; i++) {
              if (i === errorAfter) {
                throw new Error("simulated stream failure");
              }
              yield chunks[i];
            }
          })(),
        };
      },
      async fetch() {
        throw new Error("file import must not call fetch");
      },
    },
  };
}

function makeLinkDeps(chunks, { status = 200, errorAfter = -1 } = {}) {
  let fetches = 0;
  return {
    get fetches() {
      return fetches;
    },
    deps: {
      async openFile() {
        throw new Error("link import must not call openFile");
      },
      async fetch() {
        fetches++;
        if (status !== 200) {
          return new Response(null, { status });
        }
        const body = new ReadableStream({
          start(controller) {
            for (let i = 0; i < chunks.length; i++) {
              if (i === errorAfter) {
                controller.error(new Error("simulated response failure"));
                return;
              }
              controller.enqueue(chunks[i]);
            }
            controller.close();
          },
        });
        return new Response(body, { status: 200 });
      },
    },
  };
}

async function makeTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "import-encoding-parity-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createLibrary(root) {
  return openBeltLibrary({
    root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: FIXED_NOW,
  });
}

async function runFullPipeline(source, deps, root) {
  const preview = await previewImport(source, deps);
  assert.equal(preview.status, "preview");

  const binding = importPreviewBinding(preview);
  const view = importReviewView(preview);
  const pageHtml = renderPage(view);
  const update = renderUpdate(view);

  const action = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    preview,
  );
  assert.equal(action.status, "continue");
  if (action.status !== "continue") {
    throw new Error("expected continue action");
  }
  assert.equal(action.previewId, binding);

  const library = createLibrary(root);
  const stored = await storeReviewedImport({
    preview: action.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") {
    throw new Error("expected stored result");
  }

  const reopened = createLibrary(root);
  const reread = await reopened.get(stored.entry.id);
  assert.ok(reread, "stored belt must be rereadable");
  const rereadBelt = readBelt(reread.text, "portable");
  assert.equal(rereadBelt.ok, true);

  return {
    preview,
    binding,
    view,
    pageHtml,
    update,
    stored: stored.entry,
    reread,
    rereadBelt,
  };
}

function assertPipelineParity(actual, reference, label) {
  assert.deepEqual(actual.preview, reference.preview, `${label}: preview`);
  assert.equal(actual.binding, reference.binding, `${label}: binding`);
  assert.equal(actual.view.title, reference.view.title, `${label}: view title`);
  assert.equal(
    actual.view.announcement,
    reference.view.announcement,
    `${label}: view announcement`,
  );
  assert.equal(actual.pageHtml, reference.pageHtml, `${label}: rendered page`);
  assert.deepEqual(
    actual.update,
    reference.update,
    `${label}: rendered update`,
  );
  assert.deepEqual(actual.stored, reference.stored, `${label}: stored entry`);
  assert.deepEqual(actual.reread, reference.reread, `${label}: reread entry`);
  assert.deepEqual(
    actual.rereadBelt,
    reference.rereadBelt,
    `${label}: reread belt`,
  );
}

async function assertFailedResultHasNoActionOrWrite(
  result,
  expectedReason,
  root,
  label,
) {
  assert.equal(result.status, "failed", `${label}: status must be failed`);
  if (result.status !== "failed") return;
  assert.equal(
    result.reason,
    expectedReason,
    `${label}: failure reason mismatch`,
  );

  const view = importReviewView(result);
  const pageHtml = renderPage(view);
  assert.ok(
    !pageHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION),
    `${label}: failed view must not render continue action`,
  );

  const continueAttempt = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["ignored"] },
    result,
  );
  assert.equal(
    continueAttempt.status,
    "refreshed",
    `${label}: continue on failed read must refresh`,
  );
  if (continueAttempt.status === "refreshed") {
    assert.equal(
      continueAttempt.reason,
      "not-previewable",
      `${label}: continue on failed read must be not-previewable`,
    );
  }

  const library = createLibrary(root);
  const storeAttempt = await storeReviewedImport({
    preview: result,
    choice: "save",
    library,
  });
  assert.equal(
    storeAttempt.status,
    "invalid-preview",
    `${label}: failed read must not store`,
  );

  const listed = await library.list();
  assert.deepEqual(listed.entries, [], `${label}: library must remain empty`);
  assert.deepEqual(listed.unreadable, [], `${label}: no unreadable files`);
  const files = await readdir(root);
  assert.deepEqual(files, [], `${label}: temp root must have no writes`);
}

for (const variant of [
  {
    label: "composed-nfc",
    name: "intl-nfc",
    description: COMPOSED_DESCRIPTION,
  },
  {
    label: "decomposed-nfd",
    name: "intl-nfd",
    description: DECOMPOSED_DESCRIPTION,
  },
]) {
  test(`splits multibyte characters across file and link streams (${variant.label})`, async (t) => {
    const yaml = makeBeltYaml(variant.name, variant.description);
    const bytes = enc.encode(yaml);
    const boundaries = internalMultibyteBoundaries(bytes);
    assert.ok(
      boundaries.length > 0,
      "fixture must contain multibyte UTF-8 sequences",
    );

    const fileSource = { kind: "file", path: `/virtual/${variant.name}.yaml` };
    const linkSource = {
      kind: "link",
      url: `https://belts.example.org/${variant.name}.yaml`,
    };

    const refRoot = await makeTempRoot(t);
    const refFile = makeFileDeps([bytes.slice()]);
    const reference = await runFullPipeline(fileSource, refFile.deps, refRoot);
    assert.equal(refFile.opens, 1);
    assert.equal(reference.preview.description, variant.description);
    assert.deepEqual(reference.preview.belt.tasks, MULTILINGUAL_TASKS);
    assert.equal(
      reference.preview.rows.some(
        (row) =>
          row.kind === "tool" &&
          row.address === "npm:@example-org/intl-tools@1.2.3",
      ),
      true,
    );
    assert.equal(reference.stored.origin, "imported");
    assert.equal(reference.reread.text, yaml);
    assert.equal(reference.rereadBelt.belt.description, variant.description);
    assert.deepEqual(reference.rereadBelt.belt.tasks, MULTILINGUAL_TASKS);

    // 1-byte chunks split every single multibyte character at every internal boundary.
    const splitFileRoot = await makeTempRoot(t);
    const splitFile = makeFileDeps(singleByteChunks(bytes));
    const fileActual = await runFullPipeline(
      fileSource,
      splitFile.deps,
      splitFileRoot,
    );
    assert.equal(splitFile.opens, 1);
    assertPipelineParity(fileActual, reference, `${variant.label} file 1-byte`);

    const splitLinkRoot = await makeTempRoot(t);
    const splitLink = makeLinkDeps(singleByteChunks(bytes));
    const linkActual = await runFullPipeline(
      linkSource,
      splitLink.deps,
      splitLinkRoot,
    );
    assert.equal(splitLink.fetches, 1);
    assertPipelineParity(linkActual, reference, `${variant.label} link 1-byte`);

    // Verify 2-chunk splits at every individual internal multibyte boundary.
    for (const boundary of boundaries) {
      const twoChunks = [bytes.slice(0, boundary), bytes.slice(boundary)];
      const fPreview = await previewImport(
        fileSource,
        makeFileDeps(twoChunks).deps,
      );
      assert.deepEqual(
        fPreview,
        reference.preview,
        `${variant.label} file split at byte ${boundary}`,
      );
      assert.equal(
        importPreviewBinding(fPreview),
        reference.binding,
        `${variant.label} file binding at byte ${boundary}`,
      );

      const lPreview = await previewImport(
        linkSource,
        makeLinkDeps(twoChunks).deps,
      );
      assert.deepEqual(
        lPreview,
        reference.preview,
        `${variant.label} link split at byte ${boundary}`,
      );
      assert.equal(
        importPreviewBinding(lPreview),
        reference.binding,
        `${variant.label} link binding at byte ${boundary}`,
      );
    }
  });
}

test("preserves NFC vs NFD distinction in reviewed text, binding, and stored copy", async (t) => {
  const nfcYaml = makeBeltYaml("intl-same", COMPOSED_DESCRIPTION);
  const nfdYaml = makeBeltYaml("intl-same", DECOMPOSED_DESCRIPTION);

  const nfcRoot = await makeTempRoot(t);
  const nfdRoot = await makeTempRoot(t);
  const nfc = await runFullPipeline(
    { kind: "file", path: "/virtual/intl-nfc.yaml" },
    makeFileDeps(singleByteChunks(enc.encode(nfcYaml))).deps,
    nfcRoot,
  );
  const nfd = await runFullPipeline(
    { kind: "file", path: "/virtual/intl-nfd.yaml" },
    makeFileDeps(singleByteChunks(enc.encode(nfdYaml))).deps,
    nfdRoot,
  );

  assert.notEqual(nfc.binding, nfd.binding);
  assert.notEqual(nfc.stored.text, nfd.stored.text);
  assert.notEqual(nfc.reread.text, nfd.reread.text);
  assert.equal(nfc.preview.description, COMPOSED_DESCRIPTION);
  assert.equal(nfd.preview.description, DECOMPOSED_DESCRIPTION);
  assert.equal(nfc.rereadBelt.belt.description, COMPOSED_DESCRIPTION);
  assert.equal(nfd.rereadBelt.belt.description, DECOMPOSED_DESCRIPTION);
});

test("rejects incomplete final multibyte character without actionable preview or writes", async (t) => {
  const baseYaml = makeBeltYaml("intl-truncated", COMPOSED_DESCRIPTION);
  const cases = [
    { label: "2-byte tail dropped 1", suffix: "# é", drop: 1 },
    { label: "3-byte tail dropped 1", suffix: "# 日", drop: 1 },
    { label: "4-byte tail dropped 1", suffix: "# 🧰", drop: 1 },
    { label: "4-byte tail dropped 2", suffix: "# 🧰", drop: 2 },
    { label: "4-byte tail dropped 3", suffix: "# 🧰", drop: 3 },
  ];

  for (const item of cases) {
    await t.test(item.label, async (st) => {
      const fullBytes = enc.encode(`${baseYaml}${item.suffix}`);
      const truncated = fullBytes.slice(0, fullBytes.byteLength - item.drop);

      const fileRoot = await makeTempRoot(st);
      const fileResult = await previewImport(
        { kind: "file", path: "/virtual/truncated.yaml" },
        makeFileDeps(singleByteChunks(truncated)).deps,
      );
      await assertFailedResultHasNoActionOrWrite(
        fileResult,
        "not-text",
        fileRoot,
        `file ${item.label}`,
      );

      const linkRoot = await makeTempRoot(st);
      const linkResult = await previewImport(
        { kind: "link", url: "https://belts.example.org/truncated.yaml" },
        makeLinkDeps(singleByteChunks(truncated)).deps,
      );
      await assertFailedResultHasNoActionOrWrite(
        linkResult,
        "not-text",
        linkRoot,
        `link ${item.label}`,
      );
    });
  }
});

test("failed read retry followed by complete split stream matches unsplit reference", async (t) => {
  const yaml = makeBeltYaml("intl-retry", COMPOSED_DESCRIPTION);
  const bytes = enc.encode(yaml);
  const boundaries = internalMultibyteBoundaries(bytes);
  const midBoundary = boundaries[Math.floor(boundaries.length / 2)];
  const chunks = singleByteChunks(bytes);

  const refRoot = await makeTempRoot(t);
  const reference = await runFullPipeline(
    { kind: "file", path: "/virtual/intl-retry.yaml" },
    makeFileDeps([bytes.slice()]).deps,
    refRoot,
  );

  await t.test("file stream failure then complete retry", async (st) => {
    const root = await makeTempRoot(st);
    const source = { kind: "file", path: "/virtual/intl-retry.yaml" };

    const first = await previewImport(
      source,
      makeFileDeps(chunks, midBoundary).deps,
    );
    await assertFailedResultHasNoActionOrWrite(
      first,
      "unreachable",
      root,
      "file first attempt",
    );

    const retry = await runFullPipeline(
      source,
      makeFileDeps(chunks).deps,
      root,
    );
    assertPipelineParity(retry, reference, "file retry");
  });

  await t.test("link stream failure then complete retry", async (st) => {
    const root = await makeTempRoot(st);
    const source = {
      kind: "link",
      url: "https://belts.example.org/intl-retry.yaml",
    };

    const first = await previewImport(
      source,
      makeLinkDeps(chunks, { errorAfter: midBoundary }).deps,
    );
    await assertFailedResultHasNoActionOrWrite(
      first,
      "unreachable",
      root,
      "link first attempt",
    );

    const retry = await runFullPipeline(
      source,
      makeLinkDeps(chunks).deps,
      root,
    );
    assertPipelineParity(retry, reference, "link retry");
  });
});
