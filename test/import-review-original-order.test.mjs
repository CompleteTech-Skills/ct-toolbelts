import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { beforeEach } from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { importServerAddressInventory } from "../packages/picker/src/import-server-address-inventory.ts";

const provider = "fixture-team";
const repo = `github.com/${provider}/review-skills`;
const draft = {
  kind: "skill",
  name: "draft-review",
  repo,
  path: "drafts/review",
  commit: "0123456789abcdef".repeat(2) + "01234567",
};
const final = {
  kind: "skill",
  name: "final-review",
  repo,
  path: "published/review",
  commit: "0123456789abcdef".repeat(4),
};

function tool(name, digit) {
  return { name, fingerprint: `sha256:${"a".repeat(63)}${digit}` };
}

const archive = {
  kind: "tool",
  server: "archive",
  package: "npm:@fixture-team/archive@2.3.4",
  tools: [tool("write", 1), tool("lookup", 2)],
};
const local = {
  kind: "tool",
  server: "local-index",
  tools: [tool("lookup", 3), tool("scan", 4), tool("count", 5)],
};
const catalog = {
  kind: "tool",
  server: "catalog",
  package: "npm:@fixture-team/catalog@1.2.3",
  tools: [tool("lookup", 6), tool("list", 7)],
};

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function visibleRows(view) {
  const table = view.body.find((node) => node.tag === "table");
  const body = table.children.find((node) => node.tag === "tbody");
  return body.children.map((row) => {
    assert.equal(row.tag, "tr");
    assert.deepEqual(
      row.children.map((cell) => cell.tag),
      ["td", "td", "td"],
    );
    const [kind, name, details] = row.children;
    const list = details.children.find((node) => node.tag === "dl");
    return [text(kind), text(name), ...list.children.map(text)];
  });
}

// Walk the source groups, including the skill positions between them.
function checkRows(items, preview, view) {
  const visible = visibleRows(view);
  let index = 0;
  for (const item of items) {
    if (item.kind === "skill") {
      assert.deepEqual(preview.rows[index], { ...item, provider });
      assert.deepEqual(visible[index], [
        "skill",
        item.name,
        "Provider",
        provider,
        "Repository",
        item.repo,
        "Path",
        item.path,
        "Commit",
        item.commit,
      ]);
      index++;
      continue;
    }

    const address = item.package ?? null;
    for (const { name, fingerprint } of item.tools) {
      assert.deepEqual(preview.rows[index], {
        kind: "tool",
        tool: name,
        server: item.server,
        address,
        fingerprint,
      });
      assert.deepEqual(visible[index], [
        "tool",
        name,
        "Server",
        item.server,
        "Address",
        address ?? "Address not provided",
        "Fingerprint",
        fingerprint,
      ]);
      index++;
    }
  }
  assert.equal(preview.rows.length, index);
  assert.equal(visible.length, index);
}

function group(item, firstRow) {
  return {
    address: item.package ?? null,
    servers: [
      {
        name: item.server,
        tools: item.tools.map(({ name, fingerprint }, offset) => ({
          tool: name,
          fingerprint,
          rowIndex: firstRow + offset,
        })),
      },
    ],
  };
}

function submission(view, action) {
  const form = view.body.find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          child.attrs.name === "action" && child.attrs.value === action,
      ),
  );
  assert.ok(form, action);
  return Object.fromEntries(
    form.children
      .filter((child) => child.tag === "input")
      .map(({ attrs }) => [attrs.name, [attrs.value]]),
  );
}

beforeEach((t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("unexpected download"));
});

async function reviewFile(t, items) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "review-order-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "review.json");
  const belt = {
    format_version: 1,
    name: "review-order",
    version: "1.0.0",
    items,
  };
  const source = JSON.stringify(belt);
  await writeFile(path, source);
  const openFile = t.mock.fn(async (file) => {
    assert.equal(file, path);
    return { isFile: true, chunks: createReadStream(file) };
  });
  const preview = await previewImport(
    { kind: "file", path },
    { openFile, fetch },
  );
  assert.equal(preview.status, "preview");
  assert.equal(preview.text, source);
  assert.deepEqual(preview.belt, belt);
  const view = importReviewView(preview);
  checkRows(items, preview, view);

  async function assertReadOnly() {
    assert.equal(openFile.mock.callCount(), 1);
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(await readdir(dir), ["review.json"]);
    assert.equal(await readFile(path, "utf8"), source);
  }
  await assertReadOnly();
  return { preview, view, assertReadOnly };
}

const original = [archive, draft, local, final, catalog];

test("review follows source rows and updates server positions after reordering", async (t) => {
  const before = await reviewFile(t, original);
  const reversed = { ...local, tools: local.tools.toReversed() };
  const after = await reviewFile(t, [final, catalog, draft, archive, reversed]);

  assert.deepEqual(importServerAddressInventory(before.preview).groups, [
    group(archive, 0),
    group(local, 3),
    group(catalog, 7),
  ]);
  assert.deepEqual(importServerAddressInventory(after.preview).groups, [
    group(catalog, 1),
    group(archive, 4),
    group(reversed, 6),
  ]);

  const previous = submission(before.view, IMPORT_REVIEW_CONTINUE_ACTION);
  const stale = readImportReviewAction(previous, after.preview);
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  assert.ok(!("preview" in stale));
  const current = submission(after.view, IMPORT_REVIEW_CONTINUE_ACTION);
  const continued = readImportReviewAction(current, after.preview);
  assert.equal(continued.status, "continue");
  assert.deepEqual(continued.preview, after.preview);
  await before.assertReadOnly();
  await after.assertReadOnly();
});

test("cancelling a mixed review returns no continuation and writes nothing", async (t) => {
  const { preview, view, assertReadOnly } = await reviewFile(t, original);
  const cancelled = readImportReviewAction(
    submission(view, IMPORT_REVIEW_CANCEL_ACTION),
    preview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.ok(!("preview" in cancelled));
  assert.ok(!("previewId" in cancelled));
  const put = t.mock.fn(() => assert.fail("unexpected library write"));
  assert.deepEqual(
    await storeReviewedImport({ preview, choice: "cancel", library: { put } }),
    { status: "cancelled" },
  );
  assert.equal(put.mock.callCount(), 0);
  await assertReadOnly();
});
