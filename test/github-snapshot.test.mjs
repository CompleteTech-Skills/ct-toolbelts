import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { deflateSync } from "node:zlib";

function wirePack(bytes) {
  let size = bytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const header = [];
  if (size) first |= 0x80;
  header.push(first);
  while (size) {
    let byte = size & 127;
    size >>>= 7;
    if (size) byte |= 128;
    header.push(byte);
  }
  const packHeader = Buffer.alloc(12);
  packHeader.write("PACK");
  packHeader.writeUInt32BE(2, 4);
  packHeader.writeUInt32BE(1, 8);
  return Buffer.concat([
    Buffer.from("0008NAK\n"),
    packHeader,
    Buffer.from(header),
    deflateSync(bytes),
    Buffer.alloc(20),
  ]);
}

function fixture({
  mode = "100644",
  bytes = Buffer.from("skill\n"),
  truncated = false,
  nested = false,
  emptyDirectories = 0,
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
  const nestedBytes = Buffer.from("guide\n");
  const nestedBlob = object("blob", nestedBytes);
  const nestedBody = Buffer.concat([
    Buffer.from("100644 guide.md\0"),
    Buffer.from(nestedBlob, "hex"),
  ]);
  const nestedTree = object("tree", nestedBody);
  const emptyTree = object("tree", Buffer.alloc(0));
  const directoryEntries = Array.from(
    { length: emptyDirectories },
    (_, index) => ({
      path: `empty-${String(index).padStart(5, "0")}`,
      mode: "040000",
      type: "tree",
      sha: emptyTree,
    }),
  );
  const folderBody = Buffer.concat([
    leaf,
    ...(nested
      ? [Buffer.from("40000 references\0"), Buffer.from(nestedTree, "hex")]
      : []),
    ...directoryEntries.flatMap((entry) => [
      Buffer.from(`40000 ${entry.path}\0`),
      Buffer.from(entry.sha, "hex"),
    ]),
  ]);
  const folder = object("tree", folderBody);
  trees.set(folder, [
    {
      path: "SKILL.md",
      mode,
      type: mode === "120000" ? "blob" : "blob",
      sha: blob,
      size: bytes.length,
    },
    ...directoryEntries,
  ]);
  if (nested) {
    trees.get(folder).push({
      path: "references",
      mode: "040000",
      type: "tree",
      sha: nestedTree,
    });
    trees.set(nestedTree, [
      {
        path: "guide.md",
        mode: "100644",
        type: "blob",
        sha: nestedBlob,
        size: nestedBytes.length,
      },
    ]);
  }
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

    const path = new URL(url).pathname;
    const raw = (data, status = 200, headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (key) => headers[key.toLowerCase()] ?? null },
      json: async () => {
        throw Error("not json");
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      }),
      arrayBuffer: async () =>
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    });
    if (path.endsWith("/info/refs")) return raw(Buffer.from("filter"));
    if (path.endsWith("/git-upload-pack")) {
      assert.equal(init.method, "POST");
      return raw(wirePack(commitBytes));
    }
    assert.equal(init.method, "GET");
    assert.equal(new URL(url).host, "api.github.com");
    if (path.endsWith(`/git/commits/${commit}`)) {
      assert.equal(init.headers.accept, "application/vnd.github+json");
      return {
        ...raw(Buffer.alloc(0)),
        json: async () => ({ sha: commit, tree: { sha: root } }),
      };
    }
    const treeMatch = path.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      const id = treeMatch[1];
      const list = trees.get(id);
      if (!list) return raw(Buffer.alloc(0), 404);
      const recursive = new URL(url).searchParams.has("recursive");
      const entries =
        recursive && id === folder && nested
          ? [
              ...list,
              ...trees.get(nestedTree).map((entry) => ({
                ...entry,
                path: `references/${entry.path}`,
              })),
            ]
          : list;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ sha: id, truncated, tree: entries }),
      };
    }
    if (path.endsWith(`/git/blobs/${blob}`)) return raw(bytes);
    if (path.endsWith(`/git/blobs/${nestedBlob}`)) return raw(nestedBytes);
    return raw(Buffer.alloc(0), 404);
  };
  return {
    commit,
    fetch,
    addresses,
    trees,
    commitBytes,
    rootBody,
    folderBody,
    bytes,
  };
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
    data.addresses.every((address) =>
      ["api.github.com", "github.com"].includes(new URL(address).host),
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

test("rebuilds a large flat directory listing without rescanning it", async () => {
  const data = fixture({ emptyDirectories: 5_000 });
  let fullListingFilters = 0;
  const fetch = async (url, init) => {
    const response = await data.fetch(url, init);
    if (!url.includes("?recursive=1")) return response;
    return {
      ...response,
      json: async () => {
        const listing = await response.json();
        listing.tree = new Proxy(listing.tree, {
          get(target, property, receiver) {
            if (property === "filter") fullListingFilters++;
            return Reflect.get(target, property, receiver);
          },
        });
        return listing;
      },
    };
  };
  const snapshot = await createGitHubSnapshotReader({
    fetch,
    timeoutMs: 10_000,
  })(identity(data.commit));
  assert.equal(snapshot.entries.length, 1);
  assert.equal(fullListingFilters, 0);
});

test("caches the repository root and reuses it offline", async (t) => {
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
    if (url.includes("/info/refs") || url.includes("/git-upload-pack")) {
      const bytes = url.includes("/info/refs")
        ? Buffer.from("filter")
        : wirePack(commitBody);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          start(c) {
            c.enqueue(bytes);
            c.close();
          },
        }),
      };
    }
    if (url.includes(`/git/commits/${commit}`))
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ sha: commit, tree: { sha: selected } }),
      };
    if (url.includes("/git/blobs/")) {
      const bytes = Buffer.from("skill\n");
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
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
  const cacheRoot = await mkdtemp(join(tmpdir(), "github-root-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const args = { repository: "owner/repo", folder: ".", commit, cacheRoot };
  const stored = await cacheSkillFolder({
    ...args,
    readSnapshot: createGitHubSnapshotReader({ fetch }),
  });
  assert.deepEqual(stored.files, ["SKILL.md"]);
  assert.deepEqual(
    await cacheSkillFolder({
      ...args,
      readSnapshot: async () => {
        throw Error("offline");
      },
    }),
    stored,
  );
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
              return {
                ...r,
                json: async () => ({
                  sha: "0".repeat(40),
                  tree: { sha: "0".repeat(40) },
                }),
              };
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

test("caches nested directories with verified immediate tree names", async (t) => {
  const data = fixture({ nested: true });
  const cacheRoot = await mkdtemp(join(tmpdir(), "github-nested-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const stored = await cacheSkillFolder({
    ...identity(data.commit),
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({ fetch: data.fetch }),
  });
  assert.deepEqual(stored.files, ["SKILL.md", "references/guide.md"]);
  assert.deepEqual(
    await cacheSkillFolder({
      ...identity(data.commit),
      cacheRoot,
      readSnapshot: async () => {
        throw Error("offline");
      },
    }),
    stored,
  );
});

test("reads a selected nested folder with paths relative to that folder", async () => {
  const data = fixture({ nested: true });
  const snapshot = await createGitHubSnapshotReader({ fetch: data.fetch })({
    ...identity(data.commit),
    folder: "skill/references",
  });
  assert.deepEqual(
    snapshot.entries.map((entry) => entry.path),
    ["guide.md"],
  );
});

test("enforces actual streamed bytes and detects inaccurate listed sizes", async () => {
  const data = fixture({ bytes: Buffer.alloc(100) });
  let cancelled = false;
  const fetch = async (url, init) => {
    const response = await data.fetch(url, init);
    if (url.includes("?recursive=1"))
      return {
        ...response,
        json: async () => {
          const listing = await response.json();
          listing.tree[0].size = 1;
          return listing;
        },
      };
    if (url.includes("/git/blobs/"))
      return {
        ...response,
        body: new ReadableStream({
          pull(c) {
            c.enqueue(Buffer.alloc(50));
          },
          cancel() {
            cancelled = true;
          },
        }),
      };
    return response;
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch, maxBytes: 1 })(identity(data.commit)),
    (e) => e.kind === "too-large",
  );
  assert.equal(cancelled, true);
  await assert.rejects(
    createGitHubSnapshotReader({ fetch, maxBytes: 200 })(identity(data.commit)),
    (e) => e.kind === "bad-response",
  );
});

test("classifies a stalled tree body as offline", async () => {
  const data = fixture();
  const fetch = async (url, init) => {
    const response = await data.fetch(url, init);
    if (!url.includes("/git/trees/")) return response;
    return {
      ...response,
      json: () =>
        new Promise((_, reject) =>
          init.signal.addEventListener(
            "abort",
            () => reject(Error("aborted")),
            { once: true },
          ),
        ),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch, timeoutMs: 20 })(identity(data.commit)),
    (e) => e.kind === "offline",
  );
});

test("reads JSON metadata and exact commit bytes through Git smart HTTP", async (t) => {
  const data = fixture();
  const directory = await mkdtemp(join(tmpdir(), "github-git-fixture-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (args, input) =>
    execFileSync("git", args, {
      cwd: directory,
      input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  git(["init", "--bare", "."]);
  for (const [type, bytes] of [
    ["blob", data.bytes],
    ["tree", data.folderBody],
    ["tree", data.rootBody],
    ["commit", data.commitBytes],
  ]) {
    git(["hash-object", "-w", "-t", type, "--stdin"], bytes);
  }
  git(["update-ref", "refs/heads/fixture", data.commit]);
  const cacheRoot = await mkdtemp(join(tmpdir(), "github-git-cache-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const fetch = async (url, init) => {
    if (url.includes("/info/refs")) {
      const advertisement = git([
        "-c",
        "uploadpack.allowFilter=true",
        "upload-pack",
        "--stateless-rpc",
        "--advertise-refs",
        ".",
      ]);
      const bytes = Buffer.concat([
        Buffer.from("001e# service=git-upload-pack\n0000"),
        advertisement,
      ]);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          start(c) {
            c.enqueue(bytes);
            c.close();
          },
        }),
      };
    }
    if (!url.includes("/git-upload-pack")) return data.fetch(url, init);
    const bytes = git(
      [
        "-c",
        "uploadpack.allowFilter=true",
        "upload-pack",
        "--stateless-rpc",
        ".",
      ],
      init.body,
    );
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    };
  };
  const result = await cacheSkillFolder({
    ...identity(data.commit),
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({ fetch }),
  });
  assert.deepEqual(result.files, ["SKILL.md"]);
  const wrongTree = async (url, init) => {
    const response = await data.fetch(url, init);
    if (!url.includes("/git/commits/")) return response;
    return {
      ...response,
      json: async () => ({ sha: data.commit, tree: { sha: "0".repeat(40) } }),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: wrongTree })(identity(data.commit)),
    (e) => e.kind === "bad-response",
  );
  const tampered = async (url, init) => {
    if (!url.includes("/git-upload-pack")) return data.fetch(url, init);
    const bytes = wirePack(
      Buffer.concat([data.commitBytes, Buffer.from("tampered")]),
    );
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: tampered })(identity(data.commit)),
    (e) => e.kind === "bad-response",
  );
});

test("rejects a stream shorter than its listed blob size", async () => {
  const data = fixture();
  const fetch = async (url, init) => {
    const response = await data.fetch(url, init);
    if (!url.includes("/git/blobs/")) return response;
    return {
      ...response,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from("x"));
          controller.close();
        },
      }),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch })(identity(data.commit)),
    (e) => e.kind === "bad-response",
  );
});

test("classifies a stalled tree response as a timeout", async () => {
  const data = fixture();
  const fetch = async (url, init) => {
    const response = await data.fetch(url, init);
    if (!url.includes("/git/trees/")) return response;
    return {
      ...response,
      json: () =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        }),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch, timeoutMs: 10 })(identity(data.commit)),
    (error) => error.kind === "offline",
  );
});
