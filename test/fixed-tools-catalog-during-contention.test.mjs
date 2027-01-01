import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const request = (id, method, params) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});
const call = (server, id, name, args) =>
  server.handle(request(id, "tools/call", { name, arguments: args }));

function assertReplyId(reply, id) {
  assert.equal(reply.id, id);
  assert.equal(reply.error, undefined);
}

async function assertCatalog(server, label, expected = fixedTools(false)) {
  const initialize = await server.handle(
    request(`${label}-initialize`, "initialize", {}),
  );
  assertReplyId(initialize, `${label}-initialize`);
  assert.equal(initialize.result.instructions, serverInstructions);
  assert.ok(initialize.result.instructions.length <= 250);

  const listing = await server.handle(request(`${label}-list`, "tools/list"));
  assertReplyId(listing, `${label}-list`);
  assert.deepEqual(listing.result.tools, expected);
  assert.deepEqual(
    listing.result.tools.map(({ name }) => name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  return listing.result.tools;
}

async function assertCatalogWhileBlocked(server, label, blockedHandle) {
  const ping = server.handle(request(`${label}-ping`, "ping"));
  const list = server.handle(request(`${label}-list`, "tools/list"));
  const [pingReply, listReply] = await Promise.all([ping, list]);
  assertReplyId(pingReply, `${label}-ping`);
  assert.deepEqual(pingReply.result, {});
  assertReplyId(listReply, `${label}-list`);
  assert.deepEqual(listReply.result.tools, fixedTools(false));

  // Commands on the busy handle must stay behind its backend call.
  const order = [];
  const before = blockedHandle
    .handle(request(`${label}-ordered-ping`, "ping"))
    .then((reply) => {
      order.push("ping");
      return reply;
    });
  const after = blockedHandle
    .handle(request(`${label}-ordered-list`, "tools/list"))
    .then((reply) => {
      order.push("list");
      return reply;
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, [], `${label} commands wait behind the backend call`);
  return { before, after, order };
}

async function assertQueuedOrder(queued, label) {
  const [beforeReply, afterReply] = await Promise.all([
    queued.before,
    queued.after,
  ]);
  assert.deepEqual(queued.order, ["ping", "list"]);
  assertReplyId(beforeReply, `${label}-ordered-ping`);
  assertReplyId(afterReply, `${label}-ordered-list`);
  assert.deepEqual(afterReply.result.tools, fixedTools(false));
}

async function checkCatalogDuringContention(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-catalog-contention-")),
  );
  const loadEntered = deferred();
  const loadGate = deferred();
  const readEntered = deferred();
  const readGate = deferred();
  const unloadEntered = deferred();
  const unloadGate = deferred();
  const refusalEntered = deferred();
  const refusalGate = deferred();
  t.after(async () => {
    loadGate.resolve();
    readGate.resolve();
    unloadGate.resolve();
    refusalGate.resolve();
    await rm(root, { recursive: true, force: true });
  });

  const skill = {
    kind: "skill",
    name: "contention-guide",
    shown: "skill contention-guide: Synthetic instructions",
  };
  const backend = {
    async search() {
      return "synthetic results";
    },
    async load(name) {
      if (name === "blocked-success") {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        loadEntered.resolve();
        await loadGate.promise;
        // Model a slow completion without sleeping or delaying real file I/O.
        t.mock.timers.tick(1_500);
        t.mock.timers.reset();
        return { status: "loaded", items: [skill] };
      }
      if (name === "refused-item") {
        refusalEntered.resolve();
        await refusalGate.promise;
      }
      return { status: "refused", message: "Synthetic refusal." };
    },
    async unload() {
      unloadEntered.resolve();
      await unloadGate.promise;
    },
    async runTool() {
      return { content: [{ type: "text", text: "synthetic" }] };
    },
    async readSkill() {
      readEntered.resolve();
      await readGate.promise;
      return "Synthetic skill text.";
    },
    async status() {
      return "Synthetic status.";
    },
  };
  const first = await createServer({
    backend,
    root,
    sessionId: "catalog-contention",
  });
  const second = await createServer({
    backend,
    root,
    sessionId: "catalog-contention",
  });

  const expected = fixedTools(false);
  const originalCatalog = await assertCatalog(first, "before");
  assert.deepEqual(originalCatalog, expected);
  originalCatalog[0].description = "local mutation";
  originalCatalog[0].inputSchema.properties.query.description = "mutated";
  assert.deepEqual(await assertCatalog(second, "independent"), expected);

  const blockedLoad = call(first, "load-blocked", "load", {
    name: "blocked-success",
  });
  await loadEntered.promise;
  const loadOrder = await assertCatalogWhileBlocked(
    second,
    "during-load",
    first,
  );
  loadGate.resolve();
  const loadedReply = await blockedLoad;
  assertReplyId(loadedReply, "load-blocked");
  assert.equal(loadedReply.result.isError, undefined);
  assert.match(loadedReply.result.content[0].text, /loaded/);
  await assertQueuedOrder(loadOrder, "during-load");
  await assertCatalog(first, "after-load-success");

  const blockedRead = call(first, "read-blocked", "read_skill", {
    name: skill.name,
  });
  await readEntered.promise;
  const readOrder = await assertCatalogWhileBlocked(
    second,
    "during-read",
    first,
  );
  readGate.resolve();
  const readReply = await blockedRead;
  assertReplyId(readReply, "read-blocked");
  assert.match(readReply.result.content[0].text, /Synthetic skill text/);
  await assertQueuedOrder(readOrder, "during-read");
  await assertCatalog(first, "after-skill-read");

  const blockedUnload = call(first, "unload-blocked", "unload", {
    name: "blocked-success",
  });
  await unloadEntered.promise;
  const unloadOrder = await assertCatalogWhileBlocked(
    second,
    "during-unload-cleanup",
    first,
  );
  unloadGate.resolve();
  const unloadReply = await blockedUnload;
  assertReplyId(unloadReply, "unload-blocked");
  assert.equal(unloadReply.result.isError, undefined);
  await assertQueuedOrder(unloadOrder, "during-unload-cleanup");
  await assertCatalog(first, "after-unload-cleanup");

  const blockedRefusal = call(first, "load-refused", "load", {
    name: "refused-item",
  });
  await refusalEntered.promise;
  const refusalOrder = await assertCatalogWhileBlocked(
    second,
    "during-refusal",
    first,
  );
  refusalGate.resolve();
  const refusal = await blockedRefusal;
  assertReplyId(refusal, "load-refused");
  assert.match(refusal.result.content[0].text, /Synthetic refusal/);
  await assertQueuedOrder(refusalOrder, "during-refusal");
  await assertCatalog(first, "after-refusal");
}

// The gates establish ordering. Bound deadlocks across the test as a whole
// so individual session writes and lock cleanup can take longer on slow disks.
test(
  "fixed catalog stays available during session backend contention",
  { timeout: 30_000 },
  checkCatalogDuringContention,
);
