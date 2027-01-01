import test from "node:test";
import assert from "node:assert/strict";
import { markOrganization } from "../packages/core/src/own-organization.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("an in-flight review uses the original rows, states, and list contents", async () => {
  const list = [
    { login: "target-org", membership: "unchecked" },
    { login: "other-org", membership: "confirmed" },
  ];
  const check = deferred();
  const pending = markOrganization(
    list,
    "target-org",
    () => check.promise,
    true,
  );

  list[0].membership = "confirmed";
  list[1].login = "replacement-org";
  list.splice(0, list.length, { login: "new-org", membership: "confirmed" });
  check.resolve("unavailable");

  const result = await pending;
  assert.equal(result.status, "marked");
  if (result.status !== "marked") return;
  assert.deepEqual(result.organizations, [
    { login: "other-org", membership: "confirmed" },
    { login: "target-org", membership: "unchecked" },
  ]);
  assert.equal(
    result.warning,
    "GitHub membership could not be checked. This organization is marked without confirmed membership.",
  );
});

test("independent checks keep their own starting snapshots when they resolve out of order", async () => {
  const list = [
    { login: "first-org", membership: "unchecked" },
    { login: "second-org", membership: "unchecked" },
  ];
  const firstCheck = deferred();
  const secondCheck = deferred();
  const first = markOrganization(
    list,
    "first-org",
    () => firstCheck.promise,
    true,
  );
  const second = markOrganization(
    list,
    "second-org",
    () => secondCheck.promise,
    true,
  );

  list.splice(0, list.length, {
    login: "replacement-org",
    membership: "confirmed",
  });
  secondCheck.resolve("member");
  const secondResult = await second;
  firstCheck.resolve("member");
  const firstResult = await first;

  assert.equal(secondResult.status, "marked");
  assert.equal(firstResult.status, "marked");
  if (secondResult.status !== "marked" || firstResult.status !== "marked")
    return;
  assert.deepEqual(secondResult.organizations, [
    { login: "first-org", membership: "unchecked" },
    { login: "second-org", membership: "confirmed" },
  ]);
  assert.deepEqual(firstResult.organizations, [
    { login: "second-org", membership: "unchecked" },
    { login: "first-org", membership: "confirmed" },
  ]);
  assert.deepEqual(list, [
    { login: "replacement-org", membership: "confirmed" },
  ]);
});

test("confirmed, unavailable, thrown, and negative responses preserve review behavior", async () => {
  const empty = [];
  const emptyPending = await markOrganization(
    empty,
    "first-org",
    async () => "unavailable",
    false,
  );
  assert.equal(emptyPending.status, "needs-confirmation");
  assert.deepEqual(empty, []);

  const original = [{ login: "target-org", membership: "unchecked" }];

  const confirmed = await markOrganization(
    original,
    "target-org",
    async () => "member",
    false,
  );
  assert.equal(confirmed.status, "marked");
  if (confirmed.status === "marked") {
    assert.deepEqual(confirmed.organizations, [
      { login: "target-org", membership: "confirmed" },
    ]);
    assert.equal(confirmed.warning, null);
  }

  for (const check of [
    async () => "unavailable",
    async () => {
      throw new Error("offline");
    },
  ]) {
    const pending = await markOrganization(original, "new-org", check, false);
    assert.equal(pending.status, "needs-confirmation");
    if (pending.status === "needs-confirmation")
      assert.match(pending.warning, /Confirm/);
    const accepted = await markOrganization(original, "new-org", check, true);
    assert.equal(accepted.status, "marked");
    if (accepted.status === "marked") {
      assert.deepEqual(accepted.organizations, [
        { login: "target-org", membership: "unchecked" },
        { login: "new-org", membership: "unchecked" },
      ]);
      assert.match(accepted.warning, /without confirmed membership/);
    }
  }

  const negative = await markOrganization(
    original,
    "new-org",
    async () => "not-member",
    true,
  );
  assert.equal(negative.status, "refused");
  assert.deepEqual(original, [
    { login: "target-org", membership: "unchecked" },
  ]);
});
