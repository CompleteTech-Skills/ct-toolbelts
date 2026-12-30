import test from "node:test";
import assert from "node:assert/strict";
import {
  packet,
  readPackets,
  commitRequest,
  packFromResponse,
  createHeadReader,
} from "../packages/connectors/src/git-protocol.ts";

const COMMIT = "a".repeat(40);

function streamResponse(bytes, status = 200, headers = {}, extra = {}) {
  const data = Buffer.from(bytes);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (key) => headers[key.toLowerCase()] ?? null },
    json: async () => {
      throw new Error("not json");
    },
    arrayBuffer: async () =>
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(data);
        controller.close();
      },
    }),
    ...extra,
  };
}

function sideband(channel, payload) {
  const body = Buffer.concat([Buffer.from([channel]), Buffer.from(payload)]);
  const length = (body.length + 4).toString(16).padStart(4, "0");
  return Buffer.concat([Buffer.from(length, "ascii"), body]);
}

test("packet encodes UTF-8 byte length including the 4-byte header", () => {
  assert.equal(
    Buffer.from(packet("command=fetch\n")).toString("utf8"),
    "0012command=fetch\n",
  );
  assert.equal(Buffer.from(packet("")).toString("utf8"), "0004");
  const multi = packet("héllo\n");
  assert.equal(
    Buffer.from(multi).toString("ascii", 0, 4),
    (Buffer.byteLength("héllo\n") + 4).toString(16).padStart(4, "0"),
  );
  assert.throws(() => packet("x".repeat(0x10000)), RangeError);
});

test("readPackets decodes data and control packets", () => {
  const input = Buffer.concat([
    packet("hello\n"),
    Buffer.from("0001"),
    packet("world\n"),
    Buffer.from("0002"),
    Buffer.from("0000"),
  ]);
  const parsed = readPackets(input);
  assert.equal(parsed.length, 5);
  assert.equal(parsed[0].kind, "data");
  assert.equal(Buffer.from(parsed[0].data).toString("utf8"), "hello\n");
  assert.deepEqual(parsed[1], { kind: "delimiter" });
  assert.equal(parsed[2].kind, "data");
  assert.equal(Buffer.from(parsed[2].data).toString("utf8"), "world\n");
  assert.deepEqual(parsed[3], { kind: "response-end" });
  assert.deepEqual(parsed[4], { kind: "flush" });
});

test("readPackets rejects truncated and malformed packets", () => {
  for (const bad of [
    Buffer.from("00"),
    Buffer.from("zzzz"),
    Buffer.from("0003"),
    Buffer.from("000aabc"),
    Buffer.concat([packet("ok\n"), Buffer.from("00")]),
  ]) {
    assert.throws(
      () => readPackets(bad),
      (error) => error.kind === "bad-response",
    );
  }
});

test("commitRequest builds a Git protocol v2 fetch request", () => {
  const req = commitRequest(COMMIT.toUpperCase());
  const parsed = readPackets(req);
  const items = parsed.map((p) =>
    p.kind === "data" ? Buffer.from(p.data).toString("utf8") : p.kind,
  );
  assert.deepEqual(items, [
    "command=fetch\n",
    "object-format=sha1\n",
    "delimiter",
    "no-progress\n",
    `want ${COMMIT}\n`,
    "deepen 1\n",
    "filter tree:0\n",
    "done\n",
    "flush",
  ]);
  assert.throws(
    () => commitRequest("not-a-commit"),
    (error) => error.kind === "bad-response",
  );
});

test("packFromResponse joins channel 1 data and ignores channel 2 progress", () => {
  const response = Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${COMMIT}\n`),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(2, "Counting objects: 1\n"),
    sideband(1, Buffer.from("PACK")),
    sideband(1, Buffer.from("DATA")),
    Buffer.from("0000"),
  ]);
  const pack = packFromResponse(response);
  assert.equal(Buffer.from(pack).toString("ascii"), "PACKDATA");
});

test("packFromResponse handles channel 3 and ERR packets", () => {
  const ch3NotFound = Buffer.concat([
    packet("packfile\n"),
    sideband(3, "upload-pack: not our ref " + COMMIT),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(ch3NotFound),
    (error) => error.kind === "not-found",
  );

  const ch3Other = Buffer.concat([
    packet("packfile\n"),
    sideband(3, "internal server error"),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(ch3Other),
    (error) => error.kind === "bad-response",
  );

  const errNotFound = Buffer.concat([
    packet(`ERR upload-pack: not our ref ${COMMIT}\n`),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(errNotFound),
    (error) => error.kind === "not-found",
  );

  const errOther = Buffer.concat([
    packet("ERR bad filter\n"),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(errOther),
    (error) => error.kind === "bad-response",
  );

  const errInsidePack = Buffer.concat([
    packet("packfile\n"),
    packet(`ERR upload-pack: not our ref ${COMMIT}\n`),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(errInsidePack),
    (error) => error.kind === "not-found",
  );

  const badChannel = Buffer.concat([
    packet("packfile\n"),
    sideband(9, "weird"),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(badChannel),
    (error) => error.kind === "bad-response",
  );

  const noPackfile = Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0000"),
  ]);
  assert.throws(
    () => packFromResponse(noPackfile),
    (error) => error.kind === "bad-response",
  );
});

test("createHeadReader caches, expires, shares in-flight requests, and does not cache errors", async () => {
  let time = 1_000;
  let calls = 0;
  let shouldFail = false;
  let releasePending;
  const requests = [];
  const headReader = createHeadReader({
    now: () => time,
    keepMs: 5 * 60 * 1000,
    fetch: async (url, init) => {
      calls++;
      requests.push({ url, init });
      if (releasePending) {
        await new Promise((resolve) => {
          releasePending = resolve;
        });
      }
      if (shouldFail) return streamResponse(Buffer.alloc(0), 500);
      const body = Buffer.concat([
        packet(`${COMMIT} HEAD symref-target:refs/heads/main\n`),
        Buffer.from("0000"),
      ]);
      return streamResponse(body);
    },
  });

  // First fetch sends protocol v2 ls-refs with no sign-in header.
  const first = await headReader("Owner/Repo");
  assert.deepEqual(first, { commit: COMMIT, branch: "main" });
  assert.equal(calls, 1);
  assert.equal(
    requests[0].url,
    "https://github.com/Owner/Repo.git/git-upload-pack",
  );
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers["Git-Protocol"], "version=2");
  assert.equal(requests[0].init.headers.authorization, undefined);
  assert.equal(requests[0].init.headers["x-github-api-version"], undefined);
  assert.deepEqual(
    readPackets(requests[0].init.body).map((p) =>
      p.kind === "data" ? Buffer.from(p.data).toString("utf8") : p.kind,
    ),
    [
      "command=ls-refs\n",
      "object-format=sha1\n",
      "delimiter",
      "symrefs\n",
      "ref-prefix HEAD\n",
      "flush",
    ],
  );

  // Kept before expiry (including case/prefix normalization).
  time += 5 * 60 * 1000 - 1;
  const cached = await headReader("github.com/owner/repo");
  assert.deepEqual(cached, first);
  assert.equal(calls, 1);

  // Expired at keepMs boundary.
  time += 1;
  let resolveGate;
  releasePending = () => {};
  const gate = new Promise((resolve) => {
    resolveGate = resolve;
  });
  const sharedReader = createHeadReader({
    now: () => time,
    fetch: async () => {
      calls++;
      await gate;
      return streamResponse(
        Buffer.concat([packet(`${COMMIT} HEAD\n`), Buffer.from("0000")]),
      );
    },
  });
  const p1 = sharedReader("owner/repo");
  const p2 = sharedReader("owner/repo");
  resolveGate();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { commit: COMMIT, branch: null });
  assert.deepEqual(r2, { commit: COMMIT, branch: null });
  assert.equal(calls, 2);

  // Errors are never cached.
  shouldFail = true;
  releasePending = null;
  await assert.rejects(
    () => headReader("owner/repo"),
    (error) => error.kind === "bad-response",
  );
  assert.equal(calls, 3);
  shouldFail = false;
  const recovered = await headReader("owner/repo");
  assert.deepEqual(recovered, { commit: COMMIT, branch: "main" });
  assert.equal(calls, 4);
});

test("createHeadReader refuses redirects and invalid inputs", async () => {
  const redirectReader = createHeadReader({
    now: () => 0,
    fetch: async () => streamResponse(Buffer.alloc(0), 302),
  });
  await assert.rejects(
    () => redirectReader("owner/repo"),
    (error) => error.kind === "bad-response",
  );
  const followedReader = createHeadReader({
    now: () => 0,
    fetch: async () =>
      streamResponse(Buffer.alloc(0), 200, {}, { redirected: true }),
  });
  await assert.rejects(
    () => followedReader("owner/repo"),
    (error) => error.kind === "bad-response",
  );
  await assert.rejects(
    () => redirectReader("../bad"),
    (error) => error.kind === "bad-response",
  );
  assert.throws(
    () =>
      createHeadReader({ now: () => 0, fetch: async () => null, keepMs: -1 }),
    TypeError,
  );
});
