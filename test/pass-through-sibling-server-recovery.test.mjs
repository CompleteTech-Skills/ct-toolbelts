import test from "node:test";
import assert from "node:assert/strict";
import { createPassThrough } from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const tool = (name, description = "Do work") => ({
  name,
  description,
  inputSchema: { type: "object", properties: { value: { type: "string" } } },
});

test("a failed server refresh leaves its sibling usable through recovery and unload", async () => {
  const stalled = deferred();
  const listingStarted = deferred();
  const siblingApprovalStarted = deferred();
  const siblingApproval = deferred();
  let alphaTools = [tool("shared"), tool("retired"), tool("unrequested")];
  let alphaChanged;
  let alphaLists = 0;
  let failAlphaListing = false;
  const reviews = [];
  const calls = [];
  const alphaError = new Error("alpha list unavailable");
  const siblingError = {
    isError: true,
    content: [{ type: "text", text: "beta tool detail" }],
  };
  const alpha = {
    async listTools() {
      alphaLists += 1;
      if (alphaLists === 3 && failAlphaListing) {
        listingStarted.resolve();
        await stalled.promise;
        throw alphaError;
      }
      return alphaTools;
    },
    async callTool(name, args) {
      calls.push(["alpha", name, args]);
      return { content: [{ type: "text", text: "alpha result" }] };
    },
    onToolsChanged(callback) {
      alphaChanged = callback;
    },
  };
  const beta = {
    async listTools() {
      return [tool("shared")];
    },
    async callTool(name, args) {
      calls.push(["beta", name, args]);
      if (args.wait) {
        siblingApprovalStarted.resolve();
        await siblingApproval.promise;
      }
      return siblingError;
    },
    onToolsChanged() {},
  };
  const pass = createPassThrough({
    connect: async (server) => (server === "alpha" ? alpha : beta),
    review: async (server, definition, expected) => {
      reviews.push([server, definition.name, definition.description, expected]);
      return definition.name === "new-reviewed" ? "hold" : "load";
    },
    approve: async (_server, _definition, args) => {
      if (args.wait) {
        siblingApprovalStarted.resolve();
        await siblingApproval.promise;
      }
      return true;
    },
  });

  const alphaFingerprint = await toolFingerprint(alphaTools[0]);
  const retiredFingerprint = await toolFingerprint(alphaTools[1]);
  const betaFingerprint = await toolFingerprint(tool("shared"));
  await pass.load("alpha", [
    { name: "shared", fingerprint: alphaFingerprint },
    { name: "retired", fingerprint: retiredFingerprint },
  ]);
  await pass.load("beta", [{ name: "shared", fingerprint: betaFingerprint }]);

  const originalBetaResult = await pass.run("beta/shared", { value: "before" });
  assert.equal(originalBetaResult, siblingError);
  const originalAlphaResult = await pass.run("alpha/shared", {
    value: "before",
  });
  assert.deepEqual(originalAlphaResult, {
    content: [{ type: "text", text: "alpha result" }],
  });

  alphaTools = [
    tool("shared", "Updated work"),
    tool("new-reviewed"),
    tool("unrequested"),
  ];
  failAlphaListing = true;
  alphaChanged();
  const failedRefresh = pass.run("alpha/shared", { value: "during" });
  await listingStarted.promise;

  const betaDuringRefresh = await pass.run("beta/shared", { value: "during" });
  assert.equal(betaDuringRefresh, siblingError);
  stalled.reject(alphaError);
  await assert.rejects(failedRefresh, (error) => error === alphaError);

  failAlphaListing = false;
  const alphaRecovered = await pass.load("alpha", [
    { name: "shared", fingerprint: alphaFingerprint },
    { name: "new-reviewed", fingerprint: "review-new" },
  ]);
  assert.deepEqual(
    alphaRecovered.items.map(({ name }) => name),
    ["alpha/shared"],
  );
  assert.deepEqual(alphaRecovered.held, ["new-reviewed"]);
  assert.deepEqual(alphaRecovered.missing, []);
  assert.equal(
    reviews.some(([, name]) => name === "unrequested"),
    false,
  );
  assert.equal(reviews.filter(([, name]) => name === "retired").length, 1);
  assert.deepEqual(await pass.run("alpha/shared", { value: "after" }), {
    content: [{ type: "text", text: "alpha result" }],
  });
  assert.equal(await pass.run("beta/shared", { value: "after" }), siblingError);

  const busySibling = pass.run("beta/shared", { wait: true });
  await siblingApprovalStarted.promise;
  pass.unload("alpha/shared");
  await assert.rejects(pass.run("alpha/shared", {}), /not loaded/);
  siblingApproval.resolve();
  assert.equal(await busySibling, siblingError);
  assert.equal(calls.filter(([server]) => server === "beta").length, 4);
});
