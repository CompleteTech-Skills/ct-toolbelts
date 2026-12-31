import assert from "node:assert/strict";
import test from "node:test";
import {
  refreshUpdateReceiptRecoveryView,
  updateReceiptRecoveryView,
  UPDATE_RECEIPT_REFRESH_ACTION,
} from "../packages/picker/src/update-receipt-recovery-view.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { readUpdateResultLibraryReceipt } from "../packages/picker/src/update-result-library-receipt.ts";

function entry(id, name, version, text) {
  return {
    id,
    name,
    version,
    origin: "local",
    storedAt: "2026-12-30T10:00:00.000Z",
    text,
  };
}

const originalText = '{"name":"original","version":"1.2.3"}';
const writtenText = '{"name":"original","version":"1.3.0"}';
const offer = {
  entry: entry("original-id", "original", "1.2.3", originalText),
};

function updatedResult() {
  return {
    status: "updated",
    entry: entry("original-id", "original", "1.3.0", writtenText),
  };
}

function savedResult() {
  return {
    status: "saved",
    entry: entry("copy-id", "original-copy", "1.0.0", "copy text"),
  };
}

test("confirmed update feedback names the written belt and version", async () => {
  const result = updatedResult();
  const receipt = await readUpdateResultLibraryReceipt(offer, result, {
    get: async () => result.entry,
  });
  const html = renderPage(updateReceiptRecoveryView(receipt));

  assert.match(html, /Saved &quot;original&quot; version 1\.3\.0/);
  assert.doesNotMatch(html, /Refresh library status/);
});

test("fork feedback reports a concurrent original edit separately", async () => {
  const result = savedResult();
  const reader = {
    get: async (id) =>
      id === "copy-id"
        ? result.entry
        : entry("original-id", "original", "1.3.1", "concurrent edit"),
  };
  const receipt = await readUpdateResultLibraryReceipt(offer, result, reader);
  const html = renderPage(updateReceiptRecoveryView(receipt));

  assert.equal(receipt.status, "confirmed");
  assert.match(html, /Saved &quot;original-copy&quot; version 1\.0\.0/);
  assert.match(
    html,
    /Original &quot;original&quot; version 1\.2\.3 changed after review/,
  );
});

test("verified saved copy stays confirmed when its original is missing", async () => {
  const result = savedResult();
  const receipt = await readUpdateResultLibraryReceipt(offer, result, {
    get: async (id) => (id === "copy-id" ? result.entry : undefined),
  });
  const html = renderPage(updateReceiptRecoveryView(receipt));

  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.originalMissing, true);
  assert.match(html, /Saved &quot;original-copy&quot; version 1\.0\.0/);
  assert.match(
    html,
    /Original &quot;original&quot; version 1\.2\.3 is no longer in the library/,
  );
  assert.doesNotMatch(html, /Could not confirm belt write/);
  assert.doesNotMatch(html, /Refresh library status/);
});

test("missing target offers refresh and restoration confirms the existing write", async () => {
  const result = updatedResult();
  let present = false;
  let writes = 0;
  const reader = { get: async () => (present ? result.entry : undefined) };
  const missing = await readUpdateResultLibraryReceipt(offer, result, reader);

  assert.equal(missing.status, "read-failed");
  assert.match(
    renderPage(updateReceiptRecoveryView(missing)),
    /found no entry/,
  );
  assert.match(
    renderPage(updateReceiptRecoveryView(missing)),
    new RegExp(UPDATE_RECEIPT_REFRESH_ACTION),
  );

  present = true;
  for (let i = 0; i < 3; i += 1) {
    const refreshed = await refreshUpdateReceiptRecoveryView(offer, missing, {
      get: reader.get,
    });
    assert.equal(refreshed.receipt.status, "confirmed");
    assert.match(
      renderPage(refreshed.view),
      /Saved &quot;original&quot; version 1\.3\.0/,
    );
  }
  assert.equal(writes, 0);
});

test("later target changes differ from read failures and refresh never resubmits", async () => {
  const result = updatedResult();
  const later = entry("original-id", "original", "1.4.0", "later edit");
  let current = later;
  let writeCalls = 0;
  const reader = { get: async () => current };
  const changed = await readUpdateResultLibraryReceipt(offer, result, reader);

  assert.equal(changed.status, "changed-after-write");
  assert.match(renderPage(updateReceiptRecoveryView(changed)), /later change/);
  current = result.entry;
  const refreshed = await refreshUpdateReceiptRecoveryView(
    offer,
    changed,
    reader,
  );
  assert.equal(refreshed.receipt.status, "confirmed");
  assert.equal(writeCalls, 0);
});

test("unwritten outcomes are reported without reading the library", async () => {
  let reads = 0;
  const receipt = await readUpdateResultLibraryReceipt(
    offer,
    { status: "not-saved" },
    {
      get: async () => {
        reads += 1;
        return undefined;
      },
    },
  );

  assert.equal(receipt.status, "not-written");
  assert.match(
    renderPage(updateReceiptRecoveryView(receipt)),
    /No belt was written/,
  );
  assert.equal(reads, 0);
});
