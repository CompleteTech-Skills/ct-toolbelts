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

function within(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), 1000);
    }),
  ]).finally(() => clearTimeout(timer));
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
  const initialize = await within(
    server.handle(request(`${label}-initialize`, "initialize", {})),
    `${label} initialize`,
  );
  assertReplyId(initialize, `${label}-initialize`);
  assert.equal(initialize.result.instructions, serverInstructions);
  assert.ok(initialize.result.instructions.length <= 250);

  const listing = await within(
    server.handle(request(`${label}-list`, "tools/list")),
    `${label} tools/list`,
  );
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
  const [pingReply, listReply] = await within(
    Promise.all([ping, list]),
    `${label} catalog requests while backend is blocked`,
  );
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
  const [beforeReply, afterReply] = await within(
    Promise.all([queued.before, queued.after]),
    `${label} per-handle command order`,
  );
  assert.deepEqual(queued.order, ["ping", "list"]);
  assertReplyId(beforeReply, `${label}-ordered-ping`);
  assertReplyId(afterReply, `${label}-ordered-list`);
  assert.deepEqual(afterReply.result.tools, fixedTools(false));
}

test("fixed catalog stays available during session backend contention", async (t) => {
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
        loadEntered.resolve();
        await loadGate.promise;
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
  await within(loadEntered.promise, "backend load entry");
  const loadOrder = await assertCatalogWhileBlocked(
    second,
    "during-load",
    first,
  );
  loadGate.resolve();
  const loadedReply = await within(blockedLoad, "backend load completion");
  assertReplyId(loadedReply, "load-blocked");
  assert.equal(loadedReply.result.isError, undefined);
  assert.match(loadedReply.result.content[0].text, /loaded/);
  await assertQueuedOrder(loadOrder, "during-load");
  await assertCatalog(first, "after-load-success");

  const blockedRead = call(first, "read-blocked", "read_skill", {
    name: skill.name,
  });
  await within(readEntered.promise, "backend skill read entry");
  const readOrder = await assertCatalogWhileBlocked(
    second,
    "during-read",
    first,
  );
  readGate.resolve();
  const readReply = await within(blockedRead, "backend skill read completion");
  assertReplyId(readReply, "read-blocked");
  assert.match(readReply.result.content[0].text, /Synthetic skill text/);
  await assertQueuedOrder(readOrder, "during-read");
  await assertCatalog(first, "after-skill-read");

  const blockedUnload = call(first, "unload-blocked", "unload", {
    name: "blocked-success",
  });
  await within(unloadEntered.promise, "backend unload cleanup entry");
  const unloadOrder = await assertCatalogWhileBlocked(
    second,
    "during-unload-cleanup",
    first,
  );
  unloadGate.resolve();
  const unloadReply = await within(
    blockedUnload,
    "backend unload cleanup completion",
  );
  assertReplyId(unloadReply, "unload-blocked");
  assert.equal(unloadReply.result.isError, undefined);
  await assertQueuedOrder(unloadOrder, "during-unload-cleanup");
  await assertCatalog(first, "after-unload-cleanup");

  const blockedRefusal = call(first, "load-refused", "load", {
    name: "refused-item",
  });
  await within(refusalEntered.promise, "backend refusal entry");
  const refusalOrder = await assertCatalogWhileBlocked(
    second,
    "during-refusal",
    first,
  );
  refusalGate.resolve();
  const refusal = await within(blockedRefusal, "backend refusal");
  assertReplyId(refusal, "load-refused");
  assert.match(refusal.result.content[0].text, /Synthetic refusal/);
  await assertQueuedOrder(refusalOrder, "during-refusal");
  await assertCatalog(first, "after-refusal");
});
