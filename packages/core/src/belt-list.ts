// Builds a deterministic, searchable index of the public belts directory.
// Listing a belt here adds no approval, trust, or rank; a listed belt still
// needs the loader's own approvals and scans.

import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  readBelt,
  type Belt,
  type BeltItem,
  type BeltTool,
  type SkillItem,
  type ToolServerItem,
} from "./belt-reader.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";

export type BeltListEntry = { file: string; sha256: string; belt: Belt };
export type BeltList = { list_version: 1; belts: BeltListEntry[] };
export type BeltListResult =
  | { ok: true; list: BeltList; text: string }
  | { ok: false; problems: { file: string; message: string }[] };

const IGNORED_FILES = new Set([".gitkeep", "LICENSING.md", "index.json"]);
const INDEX_STAGE_FILE =
  /^\.index\.json\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

type BeltFolderFileSystem = {
  readdir(folder: string): Promise<string[]>;
  lstat(filePath: string): ReturnType<typeof lstat>;
  readFile(filePath: string): Promise<Buffer>;
};

const DEFAULT_BELT_FOLDER_FS: BeltFolderFileSystem = {
  readdir,
  lstat,
  readFile,
};

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function orderedTool(tool: BeltTool): BeltTool {
  return {
    name: tool.name,
    fingerprint: tool.fingerprint,
  };
}

function orderedItem(item: BeltItem): BeltItem {
  if (item.kind === "skill") {
    const out: SkillItem = {
      kind: item.kind,
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    };
    if (item.found_on !== undefined) {
      out.found_on = [...item.found_on];
    }
    return out;
  }
  const out: ToolServerItem = {
    kind: item.kind,
    server: item.server,
    ...(item.package !== undefined ? { package: item.package } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
    tools: item.tools.map(orderedTool),
  };
  return out;
}

function orderedBelt(belt: Belt): Belt {
  const out: Belt = {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    ...(belt.description !== undefined
      ? { description: belt.description }
      : {}),
    ...(belt.license !== undefined ? { license: belt.license } : {}),
    ...(belt.tasks !== undefined ? { tasks: [...belt.tasks] } : {}),
    ...(belt.category !== undefined ? { category: belt.category } : {}),
    items: belt.items.map(orderedItem),
  };
  return out;
}

export function buildBeltList(
  files: readonly { name: string; text: string }[],
): BeltListResult {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.name, b.name));
  const problems: { file: string; message: string }[] = [];
  const entries: BeltListEntry[] = [];
  const seenLower = new Map<string, string>();

  for (const { name, text } of sorted) {
    const file = `belts/${name}`;
    if (
      !name.endsWith(".yaml") ||
      name === ".yaml" ||
      name.includes("/") ||
      name.includes("\\")
    ) {
      problems.push({
        file,
        message: `Expected a direct .yaml belt file name, got "${name}".`,
      });
      continue;
    }

    const stem = name.slice(0, -".yaml".length);
    const lowerStem = stem.toLowerCase();
    const existing = seenLower.get(lowerStem);
    if (existing !== undefined) {
      problems.push({
        file,
        message: `Belt file name clashes with "${existing}" ignoring case.`,
      });
      continue;
    }
    seenLower.set(lowerStem, file);

    const normalized = normalizeLineEndings(text);
    const read = readBelt(normalized, "portable");
    if (!read.ok) {
      for (const problem of read.problems) {
        problems.push({
          file,
          message: `line ${problem.line} (${problem.field}): ${problem.message}`,
        });
      }
      continue;
    }

    if (read.belt.name !== stem) {
      problems.push({
        file,
        message: `Belt name "${read.belt.name}" does not match file name "${stem}".`,
      });
      continue;
    }

    const sha256 = createHash("sha256")
      .update(normalized, "utf8")
      .digest("hex");
    entries.push({
      file,
      sha256,
      belt: orderedBelt(read.belt),
    });
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  const list: BeltList = {
    list_version: 1,
    belts: entries,
  };
  const text = `${JSON.stringify(list, null, 2)}\n`;
  if (new TextEncoder().encode(text).byteLength > PUBLIC_LIST_MAX_BYTES) {
    return {
      ok: false,
      problems: [
        {
          file: "belts/index.json",
          message:
            "Serialized public belt list exceeds the 5 MiB reader limit.",
        },
      ],
    };
  }
  return { ok: true, list, text };
}

export async function readBeltFolder(
  folder: string,
  fileSystem: BeltFolderFileSystem = DEFAULT_BELT_FOLDER_FS,
): Promise<{ name: string; text: string }[]> {
  const dirEntries = await fileSystem.readdir(folder);
  const files: { name: string; text: string }[] = [];

  for (const name of [...dirEntries].sort(compareCodeUnits)) {
    const fullPath = path.join(folder, name);
    let stat;
    try {
      stat = await fileSystem.lstat(fullPath);
    } catch (error) {
      if (INDEX_STAGE_FILE.test(name) && isMissingFile(error)) continue;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Symbolic link is not allowed in belts folder: ${name}`);
    }
    if (stat.isDirectory()) {
      throw new Error(`Subfolder is not allowed in belts folder: ${name}`);
    }
    if (!stat.isFile()) {
      throw new Error(
        `Non-regular entry is not allowed in belts folder: ${name}`,
      );
    }
    if (IGNORED_FILES.has(name)) {
      continue;
    }
    if (INDEX_STAGE_FILE.test(name)) {
      continue;
    }
    if (!name.endsWith(".yaml") || name === ".yaml") {
      throw new Error(`Unexpected file in belts folder: ${name}`);
    }

    let bytes;
    try {
      bytes = await fileSystem.readFile(fullPath);
    } catch (error) {
      if (INDEX_STAGE_FILE.test(name) && isMissingFile(error)) continue;
      throw error;
    }
    let text: string;
    try {
      text = utf8Decoder.decode(bytes);
    } catch {
      throw new Error(`Belt file is not valid UTF-8: ${name}`);
    }
    files.push({ name, text });
  }

  return files;
}

export function isListCurrent(committed: string, built: string): boolean {
  return normalizeLineEndings(committed) === normalizeLineEndings(built);
}
