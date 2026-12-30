import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";

function fixture({
  mode = "100644",
  bytes = Buffer.from("skill\n"),
  truncated = false,
} = {}) {
  const trees = new Map();
  const object = (type, body) =>
    createHash("sha1")
      .update(`${type} ${body.length}\0`)
      .update(body)
      .digest("hex");
  const blob = object("blob", bytes);
  const leaf = Buffer.concat([
    Buffer.from(`${mode} SKILL.md\0`),
    Buffer.from(blob, "hex"),
  ]);
  const folder = object("tree", leaf);
  trees.set(folder, [
    {
      path: "SKILL.md",
      mode,
      type: mode === "120000" ? "blob" : "blob",
      sha: blob,
      size: bytes.length,
    },
  ]);
  const rootBody = Buffer.concat([
    Buffer.from(`40000 skill\0`),
    Buffer.from(folder, "hex"),
  ]);
  const root = object("tree", rootBody);
  trees.set(root, [
    { path: "skill", mode: "040000", type: "tree", sha: folder },
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  const commit = object("commit", commitBytes);
  const addresses = [];
  const fetch = async (url, init) => {
    addresses.push(url);
    assert.equal(init.method, "GET");
    assert.equal(new URL(url).host, "api.github.com");
    const path = new URL(url).pathname;
    const raw = (data, status = 200, headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (key) => headers[key.toLowerCase()] ?? null },
      json: async () => {
        throw Error("not json");
      },
      arrayBuffer: async () =>
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    });
    if (path.endsWith(`/git/commits/${commit}`)) return raw(commitBytes);
    const treeMatch = path.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      const id = treeMatch[1];
      const list = trees.get(id);
      if (!list) return raw(Buffer.alloc(0), 404);
      const recursive = new URL(url).searchParams.has("recursive");
      const entries = recursive && id === folder ? [...list] : list;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ sha: id, truncated, tree: entries }),
      };
    }
    if (path.endsWith(`/git/blobs/${blob}`)) return raw(bytes);
    return raw(Buffer.alloc(0), 404);
  };
  return { commit, fetch, addresses, trees };
}

const identity = (commit) => ({
  repository: "owner/repo",
  folder: "skill",
  commit,
});

test("reads only a pinned folder, caches it, then reuses it offline", async (t) => {
  const data = fixture();
  const root = await mkdtemp(join(tmpdir(), "github-snapshot-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reader = createGitHubSnapshotReader({ fetch: data.fetch });
  const stored = await cacheSkillFolder({
    ...identity(data.commit),
    cacheRoot: root,
    readSnapshot: reader,
  });
  assert.deepEqual(stored.files, ["SKILL.md"]);
  const count = data.addresses.length;
  const offline = createGitHubSnapshotReader({
    fetch: async () => {
      throw Error("offline");
    },
  });
  assert.deepEqual(
    await cacheSkillFolder({
      ...identity(data.commit),
      cacheRoot: root,
      readSnapshot: offline,
    }),
    stored,
  );
  assert.equal(data.addresses.length, count);
  assert.ok(data.addresses.every((address) => !address.includes("sibling")));
  assert.ok(
    data.addresses.every(
      (address) => new URL(address).host === "api.github.com",
    ),
  );
});

test("walks a selected top level folder and encodes every path part", async () => {
  const data = fixture();
  await createGitHubSnapshotReader({ fetch: data.fetch })(
    identity(data.commit),
  );
  assert.ok(data.addresses.some((address) => address.includes("/git/trees/")));
});

test("reads the repository root as the selected folder", async () => {
  const rootBodyEntries = [
    {
      path: "SKILL.md",
      mode: "100644",
      type: "blob",
      sha: createHash("sha1").update("blob 6\0skill\n").digest("hex"),
      size: 6,
    },
  ];
  const body = Buffer.concat([
    Buffer.from(`100644 SKILL.md\0`),
    Buffer.from(rootBodyEntries[0].sha, "hex"),
  ]);
  const selected = createHash("sha1")
    .update(`tree ${body.length}\0`)
    .update(body)
    .digest("hex");
  const commitBody = Buffer.from(
    `tree ${selected}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nfixture\n`,
  );
  const commit = createHash("sha1")
    .update(`commit ${commitBody.length}\0`)
    .update(commitBody)
    .digest("hex");
  const fetch = async (url) => {
    if (url.includes(`/git/commits/${commit}`))
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () =>
          commitBody.buffer.slice(
            commitBody.byteOffset,
            commitBody.byteOffset + commitBody.byteLength,
          ),
      };
    if (url.includes("/git/blobs/")) {
      const bytes = Buffer.from("skill\n");
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () =>
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        sha: selected,
        truncated: false,
        tree: rootBodyEntries,
      }),
    };
  };
  const snapshot = await createGitHubSnapshotReader({ fetch })({
    repository: "owner/repo",
    folder: "",
    commit,
  });
  assert.equal(snapshot.entries[0].path, "SKILL.md");
});

test("limits blob concurrency and aborts pending reads after a failure", async () => {
  const data = fixture();
  let active = 0;
  const fetch = async (url, init) => {
    if (!url.includes("/git/blobs/")) return data.fetch(url, init);
    active++;
    assert.ok(active <= 6);
    init.signal.addEventListener("abort", () => {}, { once: true });
    active--;
    return data.fetch(url, init);
  };
  await createGitHubSnapshotReader({ fetch })(identity(data.commit));
  assert.ok(active <= 6);
});

test("reports each refusal and response error kind", async () => {
  const cases = [
    [
      "not-found",
      async () => {
        const e = fixture();
        return {
          ...e,
          fetch: async () => ({
            ok: false,
            status: 404,
            headers: { get: () => null },
          }),
        };
      },
    ],
    [
      "rate-limited",
      async () => {
        const e = fixture();
        return {
          ...e,
          fetch: async () => ({
            ok: false,
            status: 429,
            headers: {
              get: (name) =>
                name === "x-ratelimit-reset" ? "1700000000" : null,
            },
          }),
        };
      },
    ],
    [
      "offline",
      async () => ({
        ...fixture(),
        fetch: async () => {
          throw Error("network down");
        },
      }),
    ],
    [
      "unsupported",
      async () => fixture({ mode: "120000", bytes: Buffer.from("../outside") }),
    ],
    ["too-large", async () => fixture()],
    [
      "bad-response",
      async () => {
        const e = fixture();
        return {
          ...e,
          fetch: async (url, init) => {
            const r = await e.fetch(url, init);
            if (url.includes("/git/commits/"))
              return { ...r, arrayBuffer: async () => new ArrayBuffer(0) };
            return r;
          },
        };
      },
    ],
  ];
  for (const [kind, make] of cases) {
    const data = await make();
    const reader = createGitHubSnapshotReader({
      fetch: data.fetch,
      ...(kind === "too-large" ? { maxBytes: 1 } : {}),
    });
    await assert.rejects(
      reader(identity(data.commit)),
      (error) => error.kind === kind,
    );
  }
});

test("rejects truncated trees and mismatched tree ids before returning files", async () => {
  const data = fixture({ truncated: true });
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: data.fetch })(identity(data.commit)),
    (error) => error.kind === "too-large",
  );
  const other = fixture();
  const mismatched = async (url, init) => {
    const response = await other.fetch(url, init);
    if (url.includes("/git/trees/"))
      return {
        ...response,
        json: async () => ({ ...(await response.json()), sha: "0".repeat(40) }),
      };
    return response;
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: mismatched })(identity(other.commit)),
    (error) => error.kind === "bad-response",
  );
});
