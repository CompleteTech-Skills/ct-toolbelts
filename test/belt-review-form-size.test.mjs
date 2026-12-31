import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPACT_APPROVE_ACTION,
  PICKER_FORM_LIMIT_BYTES,
  REFUSE_BELT_ACTION,
  compactApprovalFormValues,
  createCompactBeltReviewAdapter,
  legacyApprovalFormValues,
  measureFormBytes,
} from "../packages/picker/src/belt-review-form-size.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeItem(id, provider, outcome = "approval-required", extra = {}) {
  return {
    id,
    kind: "skill",
    name: id,
    version: "sha256:" + "a".repeat(64),
    provider,
    trust: "Community",
    flags: [],
    decision: {
      outcome,
      reason: `${outcome} reason`,
      requiresHumanApproval:
        outcome === "approval-required" ||
        outcome === "paused" ||
        outcome === "unverified",
    },
    origin: {
      kind: "skill",
      repo: `github.com/example/${provider ?? "unknown"}`,
      path: `skills/${id}`,
    },
    ...extra,
  };
}

function makeRequest(items, requestId = "req-1", belt = "large-belt") {
  return { requestId, belt, items };
}

function makeLargeBeltRequest(count) {
  const providers = [
    "provider-alpha",
    "provider-beta",
    "provider-gamma",
    "provider-delta",
    null,
  ];
  const items = [];
  for (let i = 0; i < count; i += 1) {
    const provider = providers[i % providers.length];
    items.push(
      makeItem(
        JSON.stringify([
          "skill",
          `github.com/example-org/sample-skills-${i % 17}`,
          `skills/review-item-${String(i).padStart(4, "0")}-with-descriptive-path`,
        ]),
        provider,
        "approval-required",
        {
          name: `item-${i}`,
          version: `sha256:${String(i).padStart(64, "0")}`,
          flags: i % 3 === 0 ? ["new publisher"] : [],
        },
      ),
    );
  }
  return makeRequest(items, "req-large", "large-review-belt");
}

test("small belt stays below 64 KiB for both legacy and compact forms", () => {
  const request = makeRequest([
    makeItem("alpha", "Acme"),
    makeItem("beta", "Beta"),
  ]);
  const legacyBytes = measureFormBytes(legacyApprovalFormValues(request));
  const adapter = createCompactBeltReviewAdapter({
    randomToken: () => "tok-small-fixed-0001",
  });
  const opened = adapter.open(request);

  assert.ok(legacyBytes > 0);
  assert.ok(legacyBytes < PICKER_FORM_LIMIT_BYTES);
  assert.ok(opened.formBytes > 0);
  assert.ok(opened.formBytes < PICKER_FORM_LIMIT_BYTES);
  assert.equal(opened.legacyFormBytes, legacyBytes);
  assert.equal(opened.snapshotToken, "tok-small-fixed-0001");
});

test("large belt exceeds 64 KiB in legacy form but stays compact with all provider groups", () => {
  const request = makeLargeBeltRequest(320);
  const legacyBytes = measureFormBytes(legacyApprovalFormValues(request));
  assert.ok(
    legacyBytes > PICKER_FORM_LIMIT_BYTES,
    `expected legacy form (${legacyBytes} bytes) to exceed ${PICKER_FORM_LIMIT_BYTES}`,
  );

  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request, [
    { tag: "select", attrs: { name: "duration" }, children: [] },
  ]);

  assert.ok(opened.snapshotToken !== null);
  assert.ok(
    opened.formBytes < 1024,
    `expected compact form (${opened.formBytes} bytes) to stay under 1024 bytes`,
  );
  assert.ok(opened.formBytes < PICKER_FORM_LIMIT_BYTES);
  assert.equal(opened.legacyFormBytes, legacyBytes);

  const html = renderNodes(opened.view.body);
  assert.equal((html.match(/name="item"/g) ?? []).length, 0);
  assert.equal((html.match(/name="snapshot"/g) ?? []).length, 1);
  assert.equal(
    (html.match(new RegExp(`value="${COMPACT_APPROVE_ACTION}"`, "g")) ?? [])
      .length,
    1,
  );
  assert.equal(
    (html.match(new RegExp(`value="${REFUSE_BELT_ACTION}"`, "g")) ?? []).length,
    1,
  );
  assert.match(html, /<h3>provider-alpha<\/h3>/);
  assert.match(html, /<h3>provider-beta<\/h3>/);
  assert.match(html, /<h3>provider-gamma<\/h3>/);
  assert.match(html, /<h3>provider-delta<\/h3>/);
  assert.match(html, /<h3>Provider not known<\/h3>/);
  assert.match(html, /Approve these 320 items/);
  assert.match(html, /Do not approve/);

  const values = compactApprovalFormValues(
    request.requestId,
    opened.snapshotToken,
  );
  assert.equal(measureFormBytes(values), opened.formBytes);

  const result = adapter.read(values, request);
  assert.equal(result.ok, true);
  assert.equal(result.approved.length, 320);

  // Token is consumed after successful proposal read.
  const replay = adapter.read(values, request);
  assert.deepEqual(replay.ok, false);
  assert.equal(replay.reason, "missing");
});

test("excludes covered, soft-warning, paused, and unverified rows from proposed list", () => {
  const request = makeRequest([
    makeItem("ask-1", "Acme", "approval-required"),
    makeItem("allowed-1", "Acme", "allowed"),
    makeItem("warn-1", "Acme", "soft-warning"),
    makeItem("paused-1", "Beta", "paused"),
    makeItem("unverified-1", "Beta", "unverified"),
    makeItem("ask-2", null, "approval-required"),
  ]);
  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request);
  assert.ok(opened.snapshotToken !== null);

  const html = renderNodes(opened.view.body);
  assert.match(html, /<h2>Covered items: 2<\/h2>/);
  assert.match(html, /<h2>Blocked items: 2<\/h2>/);
  assert.match(html, /Approve these 2 items/);

  const result = adapter.read(
    compactApprovalFormValues(request.requestId, opened.snapshotToken),
    request,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.approved.map((row) => row.id),
    ["ask-1", "ask-2"],
  );
});

test("invalidates review on changed version or any other material change", async (t) => {
  const mutations = [
    [
      "changed version",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0 ? { ...item, version: "sha256:" + "b".repeat(64) } : item,
        ),
      }),
    ],
    [
      "changed provider",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0 ? { ...item, provider: "Other" } : item,
        ),
      }),
    ],
    [
      "changed trust",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0 ? { ...item, trust: "Untrusted" } : item,
        ),
      }),
    ],
    [
      "changed flags",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0 ? { ...item, flags: ["new-flag"] } : item,
        ),
      }),
    ],
    [
      "changed decision outcome",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0
            ? {
                ...item,
                decision: {
                  ...item.decision,
                  outcome: "paused",
                  requiresHumanApproval: true,
                },
              }
            : item,
        ),
      }),
    ],
    [
      "changed origin",
      (req) => ({
        ...req,
        items: req.items.map((item, i) =>
          i === 0
            ? {
                ...item,
                origin: {
                  kind: "skill",
                  repo: "github.com/other/repo",
                  path: "skills/a",
                },
              }
            : item,
        ),
      }),
    ],
    [
      "reordered items",
      (req) => ({
        ...req,
        items: [req.items[1], req.items[0]],
      }),
    ],
    [
      "added item",
      (req) => ({
        ...req,
        items: [...req.items, makeItem("c", "Acme")],
      }),
    ],
    [
      "changed belt name",
      (req) => ({
        ...req,
        belt: "renamed-belt",
      }),
    ],
  ];

  for (const [label, mutate] of mutations) {
    await t.test(label, () => {
      const request = makeRequest([
        makeItem("a", "Acme"),
        makeItem("b", "Beta"),
      ]);
      const adapter = createCompactBeltReviewAdapter();
      const opened = adapter.open(request);
      assert.ok(opened.snapshotToken !== null);
      const values = compactApprovalFormValues(
        request.requestId,
        opened.snapshotToken,
      );

      const changed = mutate(request);
      const refused = adapter.read(values, changed);
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, "changed");
      assert.equal(adapter.activeCount(), 0);

      // Even retrying with the original request fails after invalidation.
      const retry = adapter.read(values, request);
      assert.equal(retry.ok, false);
      assert.equal(retry.reason, "missing");
    });
  }
});

test("rejects in-place mutation of original request after open", () => {
  const request = makeRequest([makeItem("a", "Acme")]);
  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request);
  assert.ok(opened.snapshotToken !== null);

  request.items[0].flags.push("tampered");
  const result = adapter.read(
    compactApprovalFormValues(request.requestId, opened.snapshotToken),
    request,
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, "changed");
});

test("rejects duplicate IDs in ask or non-ask rows", () => {
  const duplicateAsk = makeRequest([
    makeItem("dup", "Acme", "approval-required"),
    makeItem("dup", "Beta", "approval-required"),
  ]);
  const adapter1 = createCompactBeltReviewAdapter();
  const opened1 = adapter1.open(duplicateAsk);
  const res1 = adapter1.read(
    compactApprovalFormValues(duplicateAsk.requestId, opened1.snapshotToken),
    duplicateAsk,
  );
  assert.equal(res1.ok, false);
  assert.equal(res1.reason, "duplicate-id");
  assert.equal(adapter1.activeCount(), 0);

  const duplicateCovered = makeRequest([
    makeItem("ask-only", "Acme", "approval-required"),
    makeItem("same-id", "Acme", "allowed"),
    makeItem("same-id", "Acme", "paused"),
  ]);
  const adapter2 = createCompactBeltReviewAdapter();
  const opened2 = adapter2.open(duplicateCovered);
  const res2 = adapter2.read(
    compactApprovalFormValues(
      duplicateCovered.requestId,
      opened2.snapshotToken,
    ),
    duplicateCovered,
  );
  assert.equal(res2.ok, false);
  assert.equal(res2.reason, "duplicate-id");
  assert.equal(adapter2.activeCount(), 0);
});

test("expires reviews at or after ttlMs", () => {
  let clock = 1000;
  const request = makeRequest([makeItem("a", "Acme")]);
  const adapter = createCompactBeltReviewAdapter({
    ttlMs: 5000,
    now: () => clock,
  });

  const openedValid = adapter.open(request);
  clock = 5999;
  const validResult = adapter.read(
    compactApprovalFormValues(request.requestId, openedValid.snapshotToken),
    request,
  );
  assert.equal(validResult.ok, true);

  const openedExpired = adapter.open(request);
  clock = 10999;
  const expiredResult = adapter.read(
    compactApprovalFormValues(request.requestId, openedExpired.snapshotToken),
    request,
  );
  assert.equal(expiredResult.ok, false);
  assert.equal(expiredResult.reason, "expired");
  assert.equal(adapter.activeCount(), 0);
});

test("prunes abandoned expired reviews on open and activeCount", () => {
  let clock = 0;
  const request = makeRequest([makeItem("a", "Acme")]);
  const adapter = createCompactBeltReviewAdapter({
    ttlMs: 1000,
    now: () => clock,
    randomToken: () => "reused-token",
  });

  const first = adapter.open(request);
  clock = 1000;
  const second = adapter.open(request);
  assert.equal(first.snapshotToken, "reused-token");
  assert.equal(second.snapshotToken, "reused-token");
  assert.equal(adapter.activeCount(), 1);
  clock += 1000;
  assert.equal(adapter.activeCount(), 0);
});

test("preserves refusal and invalidates active snapshot for the refused request", () => {
  const request = makeRequest([makeItem("a", "Acme")]);
  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request);
  assert.ok(opened.snapshotToken !== null);
  assert.equal(adapter.activeCount(), 1);

  const badRefusal = adapter.refuse(
    { action: [REFUSE_BELT_ACTION], request: ["other-request"] },
    request,
  );
  assert.equal(badRefusal.ok, false);
  assert.equal(adapter.activeCount(), 1);

  const okRefusal = adapter.refuse(
    { action: [REFUSE_BELT_ACTION], request: [request.requestId] },
    request,
  );
  assert.deepEqual(okRefusal, {
    ok: true,
    refused: true,
    requestId: request.requestId,
  });
  assert.equal(adapter.activeCount(), 0);

  const afterRefusal = adapter.read(
    compactApprovalFormValues(request.requestId, opened.snapshotToken),
    request,
  );
  assert.equal(afterRefusal.ok, false);
  assert.equal(afterRefusal.reason, "missing");
});

test("rejects mixed legacy item field, unknown token, and oversize submission", () => {
  const request = makeRequest([makeItem("a", "Acme")]);
  const adapter = createCompactBeltReviewAdapter();

  const missing = adapter.read(
    compactApprovalFormValues(request.requestId, "unknown-token"),
    request,
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "missing");

  const openedMixed = adapter.open(request);
  const mixed = adapter.read(
    {
      ...compactApprovalFormValues(
        request.requestId,
        openedMixed.snapshotToken,
      ),
      item: [JSON.stringify(["a", request.items[0].version])],
    },
    request,
  );
  assert.equal(mixed.ok, false);
  assert.equal(mixed.reason, "changed");
  assert.equal(adapter.activeCount(), 0);

  const openedOversize = adapter.open(request);
  const oversize = adapter.read(
    {
      ...compactApprovalFormValues(
        request.requestId,
        openedOversize.snapshotToken,
      ),
      extra: ["x".repeat(PICKER_FORM_LIMIT_BYTES)],
    },
    request,
  );
  assert.equal(oversize.ok, false);
  assert.equal(oversize.reason, "oversize");
  assert.equal(adapter.activeCount(), 0);
});

test("renders no approve form when no items need approval", () => {
  const request = makeRequest([
    makeItem("allowed-1", "Acme", "allowed"),
    makeItem("paused-1", "Beta", "paused"),
  ]);
  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request);
  assert.equal(opened.snapshotToken, null);
  assert.equal(opened.formBytes, 0);
  assert.equal(adapter.activeCount(), 0);

  const html = renderNodes(opened.view.body);
  assert.doesNotMatch(html, /value="approve-belt"/);
  assert.match(html, /value="refuse-belt"/);
});
