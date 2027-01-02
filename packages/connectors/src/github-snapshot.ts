import { inflateSync } from "node:zlib";
import {
  commitRequest,
  packFromResponse,
  readBoundedBody,
} from "./git-protocol.ts";
import type {
  SkillFolderEntry,
  SkillFolderIdentity,
  SkillFolderSnapshot,
} from "../../core/src/skill-folder-cache.ts";

export type FetchResponseLike = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  body?: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
  } | null;
};

export type FetchLike = (
  input: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    signal: AbortSignal;
    body?: Uint8Array;
  },
) => Promise<FetchResponseLike>;

export type GitHubSnapshotErrorKind =
  | "not-found"
  | "rate-limited"
  | "offline"
  | "too-large"
  | "unsupported"
  | "bad-response";

export class GitHubSnapshotError extends Error {
  readonly kind: GitHubSnapshotErrorKind;
  readonly resetTime?: string;
  constructor(
    kind: GitHubSnapshotErrorKind,
    message: string,
    resetTime?: string,
  ) {
    super(message);
    this.kind = kind;
    this.resetTime = resetTime;
    this.name = "GitHubSnapshotError";
  }
}

type TreeEntry = {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
};
type TreeResponse = { sha: string; truncated: boolean; tree: TreeEntry[] };

const fail = (kind: GitHubSnapshotErrorKind, message: string): never => {
  throw new GitHubSnapshotError(kind, message);
};

export function createGitHubSnapshotReader(options: {
  fetch: FetchLike;
  maxFiles?: number;
  maxBytes?: number;
  timeoutMs?: number;
}): (identity: SkillFolderIdentity) => Promise<SkillFolderSnapshot> {
  const maxFiles = options.maxFiles ?? 500;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (
    ![maxFiles, maxBytes, timeoutMs].every(Number.isSafeInteger) ||
    maxFiles < 0 ||
    maxBytes < 0 ||
    timeoutMs <= 0
  )
    throw new TypeError("Invalid GitHub snapshot limits");

  // Kept only by this reader. Values are private copies of verified, nonrecursive
  // trees; the key binds them to the repository and pinned commit as well as ID.
  const ancestorTrees = new Map<
    string,
    { entries: TreeEntry[]; body: Uint8Array }
  >();
  const ancestorTreeLimit = 128;

  return async (identity) => {
    const repositoryName = identity.repository;
    const folder = identity.folder;
    const commit = identity.commit;
    const match =
      /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*)\/([a-z0-9_.-]+)$/i.exec(
        repositoryName,
      );
    if (!match) return fail("bad-response", "Invalid GitHub snapshot identity");
    if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(commit))
      return fail("bad-response", "Invalid GitHub snapshot identity");
    const commitLower = commit.toLowerCase();
    const [, owner, repository] = match;
    const parts = folder === "." ? [] : folder.split("/");
    if (
      parts.some(
        (p) =>
          !p || p === "." || p === ".." || p.includes("\\") || p.includes("\0"),
      )
    )
      fail("bad-response", "Invalid GitHub folder path");
    const base = `https://api.github.com/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const trees: Record<string, string> = {};
    const request = async (
      url: string,
      headers: Record<string, string>,
      body?: Uint8Array,
    ) => {
      let response: FetchResponseLike;
      try {
        response = await options.fetch(url, {
          method: body ? "POST" : "GET",
          headers,
          signal: controller.signal,
          ...(body ? { body } : {}),
        });
      } catch {
        fail("offline", "GitHub request failed");
      }
      if (
        (response!.status >= 300 && response!.status < 400) ||
        (response! as { redirected?: boolean }).redirected === true
      )
        fail("bad-response", "GitHub returned a redirect");
      if (response!.status === 404)
        fail("not-found", "GitHub object not found");
      if (response!.status === 403 || response!.status === 429) {
        const reset = response!.headers.get("x-ratelimit-reset");
        let resetTime: string | undefined;
        if (reset && /^\d+$/.test(reset)) {
          const date = new Date(Number(reset) * 1000);
          if (!Number.isNaN(date.getTime())) resetTime = date.toISOString();
        }
        throw new GitHubSnapshotError(
          "rate-limited",
          "GitHub rate limit reached",
          resetTime,
        );
      }
      if (!response!.ok)
        fail("bad-response", "GitHub returned an unsuccessful response");
      return response!;
    };
    const getTree = async (
      sha: string,
      recursive = false,
    ): Promise<TreeResponse> => {
      const response = await request(
        `${base}/git/trees/${encodeURIComponent(sha)}${recursive ? "?recursive=1" : ""}`,
        {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      );
      let value: unknown;
      try {
        value = await response.json();
      } catch {
        return fail(
          controller.signal.aborted ? "offline" : "bad-response",
          "Invalid GitHub tree response",
        );
      }
      if (!value || typeof value !== "object")
        return fail("bad-response", "Invalid GitHub tree response");
      const tree = value as TreeResponse;
      if (
        tree.sha !== sha ||
        typeof tree.truncated !== "boolean" ||
        !Array.isArray(tree.tree)
      )
        fail("bad-response", "GitHub tree identity does not match");
      if (tree.truncated) fail("too-large", "GitHub tree is truncated");
      for (const entry of tree.tree) {
        if (
          !entry ||
          typeof entry.path !== "string" ||
          typeof entry.mode !== "string" ||
          typeof entry.type !== "string" ||
          !/^[a-f\d]{40,64}$/i.test(entry.sha)
        )
          fail("bad-response", "Invalid GitHub tree entry");
      }
      return tree;
    };
    try {
      // Git protocol v2 fetches only the pinned commit, without its trees or blobs.
      const gitBase = `https://github.com/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}.git`;
      const packResponse = await request(
        `${gitBase}/git-upload-pack`,
        {
          accept: "application/x-git-upload-pack-result",
          "content-type": "application/x-git-upload-pack-request",
          "Git-Protocol": "version=2",
        },
        commitRequest(commit),
      );
      const rawResponse = await readBoundedBody(packResponse, 2 * 1024 * 1024);
      const packBytes = packFromResponse(rawResponse);
      const responseBytes = Buffer.from(
        packBytes.buffer,
        packBytes.byteOffset,
        packBytes.byteLength,
      );
      let offset = 0;
      if (
        responseBytes.toString("ascii", offset, offset + 4) !== "PACK" ||
        offset + 13 > responseBytes.length ||
        ![2, 3].includes(responseBytes.readUInt32BE(offset + 4)) ||
        responseBytes.readUInt32BE(offset + 8) !== 1
      )
        return fail("bad-response", "Invalid Git commit pack");
      offset += 12;
      let byte = responseBytes[offset++]!;
      if (((byte >> 4) & 7) !== 1)
        return fail("bad-response", "Git pack does not contain a commit");
      let size = byte & 15;
      let shift = 4;
      while (byte & 128) {
        if (offset >= responseBytes.length || shift > 25)
          return fail("bad-response", "Invalid Git pack object size");
        byte = responseBytes[offset++]!;
        size += (byte & 127) * 2 ** shift;
        shift += 7;
      }
      if (size > 1024 * 1024)
        return fail("too-large", "Git commit object exceeds limit");
      let commitBytes: Uint8Array;
      try {
        commitBytes = inflateSync(responseBytes.subarray(offset), {
          maxOutputLength: 1024 * 1024,
        });
      } catch {
        return fail("bad-response", "Invalid compressed Git commit");
      }
      if (commitBytes.length !== size)
        return fail("bad-response", "Git commit size does not match pack");
      const commitHeader = new TextDecoder()
        .decode(commitBytes.subarray(0, 80))
        .match(/^tree ([a-f\d]+)\n/i);
      if (!commitHeader || commitHeader[1]!.length !== commit.length)
        return fail("bad-response", "Invalid GitHub commit object");
      const rootId = commitHeader[1]!.toLowerCase();
      const hash = await import("node:crypto");
      const algorithm = commit.length === 40 ? "sha1" : "sha256";
      const objectId = (type: string, bytes: Uint8Array) =>
        hash
          .createHash(algorithm)
          .update(`${type} ${bytes.length}\0`)
          .update(bytes)
          .digest("hex");
      if (objectId("commit", commitBytes) !== commitLower)
        fail("bad-response", "GitHub commit does not match requested pin");
      const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
      const treeBytes = (entries: TreeEntry[]) =>
        Buffer.concat(
          entries
            .map((e) => [
              Buffer.from(
                `${e.mode === "040000" ? "40000" : e.mode} ${e.path}\0`,
              ),
              Buffer.from(e.sha, "hex"),
            ])
            .flat(),
        );
      const ancestorKey = (sha: string) =>
        JSON.stringify([
          `${owner}/${repository}`.toLowerCase(),
          identity.commit.toLowerCase(),
          sha.toLowerCase(),
        ]);
      const getAncestorTree = async (sha: string) => {
        const key = ancestorKey(sha);
        const cached = ancestorTrees.get(key);
        if (cached) {
          ancestorTrees.delete(key);
          ancestorTrees.set(key, cached);
          return {
            tree: {
              sha,
              truncated: false,
              tree: cached.entries.map((entry) => ({ ...entry })),
            },
            body: Uint8Array.from(cached.body),
          };
        }
        const tree = await getTree(sha);
        const body = treeBytes(tree.tree);
        if (objectId("tree", body) !== sha)
          fail("bad-response", "GitHub tree does not match requested id");
        ancestorTrees.set(key, {
          entries: tree.tree.map((entry) => ({ ...entry })),
          body: Uint8Array.from(body),
        });
        if (ancestorTrees.size > ancestorTreeLimit)
          ancestorTrees.delete(ancestorTrees.keys().next().value!);
        return { tree, body };
      };
      let selected = rootId;
      for (const part of parts) {
        const { tree, body } = await getAncestorTree(selected);
        trees[selected] = b64(body);
        const child = tree.tree.find((entry) => entry.path === part);
        if (!child) return fail("not-found", "GitHub folder not found");
        if (
          child.type === "commit" ||
          child.mode === "160000" ||
          child.mode === "120000"
        )
          fail("unsupported", "GitHub folder contains an unsupported entry");
        if (child.type !== "tree" || child.mode !== "040000")
          fail("not-found", "GitHub folder not found");
        selected = child.sha;
      }
      const listing = await getTree(selected, true);
      const childrenByParent = new Map<string, TreeEntry[]>();
      for (const entry of listing.tree) {
        const slash = entry.path.lastIndexOf("/");
        const parent = slash < 0 ? "" : entry.path.slice(0, slash);
        const children = childrenByParent.get(parent) ?? [];
        children.push({ ...entry, path: entry.path.slice(slash + 1) });
        childrenByParent.set(parent, children);
      }
      const rootBody = treeBytes(childrenByParent.get("") ?? []);
      if (objectId("tree", rootBody) !== selected)
        fail("bad-response", "GitHub folder tree does not match requested id");
      trees[selected] = b64(rootBody);
      const files: TreeEntry[] = [];
      const directories: TreeEntry[] = [];
      let totalBytes = 0;
      for (const entry of listing.tree) {
        if (
          entry.type === "commit" ||
          entry.mode === "160000" ||
          entry.mode === "120000"
        )
          fail("unsupported", "GitHub folder contains an unsupported entry");
        if (entry.type === "tree" && entry.mode === "040000")
          directories.push(entry);
        else if (
          entry.type === "blob" &&
          (entry.mode === "100644" || entry.mode === "100755")
        ) {
          files.push(entry);
          if (Number.isSafeInteger(entry.size) && entry.size! >= 0)
            totalBytes += entry.size!;
          else fail("bad-response", "GitHub blob size is missing");
        } else
          fail("unsupported", "GitHub folder contains an unsupported entry");
      }
      if (files.length > maxFiles || totalBytes > maxBytes)
        fail("too-large", "GitHub folder exceeds configured limits");
      for (const entry of directories) {
        const body = treeBytes(childrenByParent.get(entry.path) ?? []);
        if (objectId("tree", body) !== entry.sha)
          fail("bad-response", "GitHub tree does not match requested id");
        trees[entry.sha] = b64(body);
      }
      const entries: SkillFolderEntry[] = [];
      const verifiedBlobs = new Map<string, Uint8Array>();
      let downloaded = 0;
      const rawBase = `https://raw.githubusercontent.com/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}/${encodeURIComponent(commitLower)}`;
      for (const item of files) {
        const cached = verifiedBlobs.get(item.sha);
        if (cached !== undefined) {
          if (cached.length !== item.size)
            fail("bad-response", "GitHub blob size does not match listing");
          if (cached.length > maxBytes - downloaded)
            fail("too-large", "GitHub folder exceeds configured limits");
          downloaded += cached.length;
          entries.push({
            path: item.path,
            kind: "file",
            bytes: Buffer.from(cached),
            executable: item.mode === "100755",
          });
          continue;
        }
        const encodedPath = [...parts, ...item.path.split("/")]
          .map(encodeURIComponent)
          .join("/");
        const response = await request(`${rawBase}/${encodedPath}`, {
          accept: "*/*",
        });
        if (!response.body)
          fail("bad-response", "GitHub blob has no readable body");
        const reader = response.body!.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (!(chunk.value instanceof Uint8Array))
              fail("bad-response", "Invalid GitHub blob body");
            length += chunk.value!.length;
            if (length > maxBytes - downloaded)
              fail("too-large", "GitHub folder exceeds configured limits");
            if (length > item.size!)
              fail("bad-response", "GitHub blob size does not match listing");
            chunks.push(chunk.value!);
          }
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        }
        if (length !== item.size)
          fail("bad-response", "GitHub blob size does not match listing");
        downloaded += length;
        const bytes = Buffer.concat(chunks, length);
        if (objectId("blob", bytes) !== item.sha)
          fail("bad-response", "GitHub blob does not match listed object");
        verifiedBlobs.set(item.sha, bytes);
        entries.push({
          path: item.path,
          kind: "file",
          bytes,
          executable: item.mode === "100755",
        });
      }
      return {
        repository: repositoryName,
        folder,
        commit,
        complete: true,
        git: { commit: b64(commitBytes), trees },
        entries,
      };
    } catch (error) {
      if (error instanceof GitHubSnapshotError) throw error;
      throw new GitHubSnapshotError(
        controller.signal.aborted ? "offline" : "bad-response",
        controller.signal.aborted
          ? "GitHub request timed out"
          : "GitHub response could not be read",
      );
    } finally {
      clearTimeout(timer);
    }
  };
}
