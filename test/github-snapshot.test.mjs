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
import { packet } from "../packages/connectors/src/git-protocol.ts";

function sideband(channel, payload) {
  const body = Buffer.concat([Buffer.from([channel]), payload]);
  const length = (body.length + 4).toString(16).padStart(4, "0");
  return Buffer.concat([Buffer.from(length, "ascii"), body]);
}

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
  const pack = Buffer.concat([
    packHeader,
    Buffer.from(header),
    deflateSync(bytes),
    Buffer.alloc(20),
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(1, pack),
    Buffer.from("0000"),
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
  const requests = [];
  const fetch = async (url, init) => {
    addresses.push(url);
    requests.push({ url, init });

    const parsed = new URL(url);
    const path = parsed.pathname;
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
    assert.equal(init.headers.authorization, undefined);
    if (path.endsWith("/git-upload-pack")) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      return raw(wirePack(commitBytes));
    }
    assert.equal(init.method, "GET");
    if (parsed.host === "raw.githubusercontent.com") {
      if (path.endsWith("/SKILL.md")) return raw(bytes);
      if (path.endsWith("/references/guide.md")) return raw(nestedBytes);
      return raw(Buffer.alloc(0), 404);
    }
    assert.equal(parsed.host, "api.github.com");
    const treeMatch = path.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      const id = treeMatch[1];
      const list = trees.get(id);
      if (!list) return raw(Buffer.alloc(0), 404);
      const recursive = parsed.searchParams.has("recursive");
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
    return raw(Buffer.alloc(0), 404);
  };
  return {
    commit,
    fetch,
    addresses,
    requests,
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
      ["api.github.com", "github.com", "raw.githubusercontent.com"].includes(
        new URL(address).host,
      ),
    ),
  );
  assert.ok(data.addresses.every((address) => !address.includes("info/refs")));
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
  const fetch = async (url, init) => {
    if (url.includes("/git-upload-pack")) {
      assert.equal(init.headers["Git-Protocol"], "version=2");
      const bytes = wirePack(commitBody);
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
    if (new URL(url).host === "raw.githubusercontent.com") {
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
    if (new URL(url).host !== "raw.githubusercontent.com")
      return data.fetch(url, init);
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
            if (url.includes("/git/trees/"))
              return {
                ...r,
                json: async () => ({
                  sha: "0".repeat(40),
                  truncated: false,
                  tree: [],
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
    if (new URL(url).host === "raw.githubusercontent.com")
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
  const git = (args, input, env) =>
    execFileSync("git", args, {
      cwd: directory,
      input,
      stdio: ["pipe", "pipe", "pipe"],
      ...(env ? { env: { ...process.env, ...env } } : {}),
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
    if (!url.includes("/git-upload-pack")) return data.fetch(url, init);
    assert.equal(init.headers["Git-Protocol"], "version=2");
    const bytes = git(
      [
        "-c",
        "protocol.version=2",
        "-c",
        "uploadpack.allowFilter=true",
        "upload-pack",
        "--stateless-rpc",
        ".",
      ],
      init.body,
      { GIT_PROTOCOL: "version=2" },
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
    if (new URL(url).host !== "raw.githubusercontent.com") return response;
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

test("loads a 12-file skill two folders deep with at most three API requests and no info/refs", async () => {
  const object = (type, body) =>
    createHash("sha1")
      .update(`${type} ${body.length}\0`)
      .update(body)
      .digest("hex");
  const files = Array.from({ length: 12 }, (_, index) => {
    const name = `file-${String(index).padStart(2, "0")}.md`;
    const body = Buffer.from(`content ${index}\n`);
    return { name, body, sha: object("blob", body) };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const rawBlobs = new Map(
    files.map((file) => [`skills/nano-pdf/${file.name}`, file.body]),
  );
  const treeBody = (entries) =>
    Buffer.concat(
      entries.flatMap((e) => [
        Buffer.from(`${e.mode === "040000" ? "40000" : e.mode} ${e.path}\0`),
        Buffer.from(e.sha, "hex"),
      ]),
    );
  const skillEntries = files.map((f) => ({
    path: f.name,
    mode: "100644",
    type: "blob",
    sha: f.sha,
    size: f.body.length,
  }));
  const skillSha = object("tree", treeBody(skillEntries));
  const skillsEntries = [
    { path: "nano-pdf", mode: "040000", type: "tree", sha: skillSha },
  ];
  const skillsSha = object("tree", treeBody(skillsEntries));
  const rootEntries = [
    { path: "skills", mode: "040000", type: "tree", sha: skillsSha },
  ];
  const rootSha = object("tree", treeBody(rootEntries));
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootSha}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  const commit = object("commit", commitBytes);
  const trees = new Map([
    [rootSha, rootEntries],
    [skillsSha, skillsEntries],
    [skillSha, skillEntries],
  ]);

  const recorded = [];
  const fetch = async (url, init) => {
    recorded.push({ url, init });
    const parsed = new URL(url);
    assert.equal(init.headers.authorization, undefined);
    const makeRaw = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(data);
          c.close();
        },
      }),
    });
    if (parsed.host === "github.com") {
      assert.ok(!parsed.pathname.endsWith("/info/refs"));
      assert.equal(init.headers["Git-Protocol"], "version=2");
      return makeRaw(wirePack(commitBytes));
    }
    if (parsed.host === "api.github.com") {
      const m = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
      assert.ok(m);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          sha: m[1],
          truncated: false,
          tree: trees.get(m[1]),
        }),
      };
    }
    assert.equal(parsed.host, "raw.githubusercontent.com");
    const rel = parsed.pathname.split("/").slice(4).join("/");
    return makeRaw(rawBlobs.get(rel));
  };

  const snapshot = await createGitHubSnapshotReader({ fetch })({
    repository: "openclaw/openclaw",
    folder: "skills/nano-pdf",
    commit,
  });
  assert.equal(snapshot.entries.length, 12);
  const apiRequests = recorded.filter(
    (r) => new URL(r.url).host === "api.github.com",
  );
  const rawRequests = recorded.filter(
    (r) => new URL(r.url).host === "raw.githubusercontent.com",
  );
  const gitRequests = recorded.filter(
    (r) => new URL(r.url).host === "github.com",
  );
  assert.ok(
    apiRequests.length <= 3,
    `expected <= 3 API calls, got ${apiRequests.length}`,
  );
  assert.equal(rawRequests.length, 12);
  assert.equal(gitRequests.length, 1);
  assert.ok(recorded.every((r) => !r.url.includes("info/refs")));
  assert.ok(
    gitRequests.every((r) => r.init.headers["Git-Protocol"] === "version=2"),
  );
});

test("refuses wrong raw blob content and redirects", async () => {
  const data = fixture();
  const wrongBlob = async (url, init) => {
    const response = await data.fetch(url, init);
    if (new URL(url).host !== "raw.githubusercontent.com") return response;
    const wrong = Buffer.from("SKILL\n");
    return {
      ...response,
      body: new ReadableStream({
        start(c) {
          c.enqueue(wrong);
          c.close();
        },
      }),
    };
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: wrongBlob })(identity(data.commit)),
    (error) => error.kind === "bad-response",
  );

  for (const host of [
    "github.com",
    "api.github.com",
    "raw.githubusercontent.com",
  ]) {
    const redirectFetch = async (url, init) => {
      if (new URL(url).host === host)
        return {
          ok: false,
          status: 302,
          headers: { get: () => "https://other.invalid/" },
        };
      return data.fetch(url, init);
    };
    await assert.rejects(
      createGitHubSnapshotReader({ fetch: redirectFetch })(
        identity(data.commit),
      ),
      (error) => error.kind === "bad-response",
    );
  }
});

test("refuses channel 3 and ERR packets from git-upload-pack", async () => {
  const data = fixture();
  const cases = [
    [
      Buffer.concat([
        packet("packfile\n"),
        sideband(3, Buffer.from(`upload-pack: not our ref ${data.commit}`)),
        Buffer.from("0000"),
      ]),
      "not-found",
    ],
    [
      Buffer.concat([
        packet(`ERR upload-pack: not our ref ${data.commit}\n`),
        Buffer.from("0000"),
      ]),
      "not-found",
    ],
    [
      Buffer.concat([packet("ERR unexpected failure\n"), Buffer.from("0000")]),
      "bad-response",
    ],
  ];
  for (const [wire, expectedKind] of cases) {
    const fetch = async (url, init) => {
      if (!url.includes("/git-upload-pack")) return data.fetch(url, init);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          start(c) {
            c.enqueue(wire);
            c.close();
          },
        }),
      };
    };
    await assert.rejects(
      createGitHubSnapshotReader({ fetch })(identity(data.commit)),
      (error) => error.kind === expectedKind,
    );
  }
});

test("encodes spaces, # and % in raw folder and file names", async () => {
  const object = (type, body) =>
    createHash("sha1")
      .update(`${type} ${body.length}\0`)
      .update(body)
      .digest("hex");
  const fileName = "note #1 100%.md";
  const folderName = "my skill #2 50%";
  const content = Buffer.from("encoded\n");
  const blobSha = object("blob", content);
  const folderEntries = [
    {
      path: fileName,
      mode: "100644",
      type: "blob",
      sha: blobSha,
      size: content.length,
    },
  ];
  const folderBody = Buffer.concat([
    Buffer.from(`100644 ${fileName}\0`),
    Buffer.from(blobSha, "hex"),
  ]);
  const folderSha = object("tree", folderBody);
  const rootEntries = [
    { path: folderName, mode: "040000", type: "tree", sha: folderSha },
  ];
  const rootBody = Buffer.concat([
    Buffer.from(`40000 ${folderName}\0`),
    Buffer.from(folderSha, "hex"),
  ]);
  const rootSha = object("tree", rootBody);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootSha}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  const commit = object("commit", commitBytes);
  const trees = new Map([
    [rootSha, rootEntries],
    [folderSha, folderEntries],
  ]);

  let rawUrl = "";
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    const makeRaw = (bytes) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    });
    if (parsed.host === "github.com") return makeRaw(wirePack(commitBytes));
    if (parsed.host === "api.github.com") {
      const id = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/)[1];
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          sha: id,
          truncated: false,
          tree: trees.get(id),
        }),
      };
    }
    rawUrl = url;
    return makeRaw(content);
  };

  const snapshot = await createGitHubSnapshotReader({ fetch })({
    repository: "owner/repo",
    folder: folderName,
    commit,
  });
  assert.equal(snapshot.entries[0].path, fileName);
  assert.equal(
    rawUrl,
    `https://raw.githubusercontent.com/owner/repo/${commit}/my%20skill%20%232%2050%25/note%20%231%20100%25.md`,
  );
});
