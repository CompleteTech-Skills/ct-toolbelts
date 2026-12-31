import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import type { CachedSkillFolder } from "../../core/src/skill-folder-cache.ts";

export type DeliveredSkill = {
  kind: "skill";
  name: string;
  shown: string;
  folder: CachedSkillFolder;
};

const MAX_FILE_BYTES = 256 * 1024;

function displayFilePath(file: string): string {
  return /[\s,"]/u.test(file) ? JSON.stringify(file) : file;
}

function descriptionFrom(contents: string): string | undefined {
  const lines = contents.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (!/^---\s*$/.test(lines[0] ?? "")) return undefined;
  const end = lines.findIndex(
    (line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line),
  );
  if (end < 0) return undefined;
  try {
    const frontMatter: unknown = parse(lines.slice(1, end).join("\n"));
    if (
      frontMatter === null ||
      typeof frontMatter !== "object" ||
      Array.isArray(frontMatter) ||
      !Object.hasOwn(frontMatter, "description")
    )
      return undefined;
    const description = (frontMatter as Record<string, unknown>).description;
    return typeof description === "string"
      ? description.trim() || undefined
      : undefined;
  } catch {
    return undefined;
  }
}

async function checkRegularPath(root: string, file: string): Promise<string> {
  const parts = file.split("/");
  let current = root;
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())
    throw new Error("Skill folder is a symbolic link or unsupported type");
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]!);
    const info = await lstat(current);
    if (info.isSymbolicLink())
      throw new Error(`Refusing symbolic link: ${file}`);
    if (index < parts.length - 1 && !info.isDirectory())
      throw new Error(`Invalid skill file path: ${file}`);
    if (index === parts.length - 1 && !info.isFile())
      throw new Error(`Invalid skill file: ${file}`);
  }
  return current;
}

async function readShippedFile(
  folder: CachedSkillFolder,
  file: string,
): Promise<string> {
  if (file.startsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(file);
      if (typeof decoded === "string") file = decoded;
    } catch {
      // Keep invalid JSON as a raw path so the usual shipped-file check rejects it.
    }
  }
  if (
    !file ||
    file.startsWith("/") ||
    file.includes("\\") ||
    file.split("/").some((part) => !part || part === "." || part === "..") ||
    !folder.files.includes(file)
  ) {
    throw new Error(`File is not shipped with this skill: ${file}`);
  }
  const root = resolve(folder.path);
  const path = await checkRegularPath(root, file);
  const info = await lstat(path);
  if (info.size > MAX_FILE_BYTES)
    return `${path} (${info.size} bytes; content omitted)`;
  const bytes = await readFile(path);
  if (bytes.length > MAX_FILE_BYTES)
    return `${path} (${bytes.length} bytes; content omitted)`;
  let contents: string;
  try {
    contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return `${path} (${bytes.length} bytes; content omitted)`;
  }
  if (contents.includes("\0"))
    return `${path} (${bytes.length} bytes; content omitted)`;
  return contents;
}

export async function describeSkill(
  name: string,
  folder: CachedSkillFolder,
): Promise<DeliveredSkill> {
  let description: string | undefined;
  try {
    description = descriptionFrom(await readShippedFile(folder, "SKILL.md"));
  } catch {
    throw new Error(`Skill ${name} has no readable SKILL.md description`);
  }
  if (!description)
    throw new Error(`Skill ${name} has no front matter description`);
  const shownDescription = description
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!shownDescription)
    throw new Error(`Skill ${name} has no front matter description`);
  return {
    kind: "skill",
    name,
    shown: `skill ${name}: ${shownDescription}`,
    folder,
  };
}

export function createSkillReader(isLoaded: (name: string) => boolean): {
  add(skill: DeliveredSkill): void;
  get(name: string): DeliveredSkill | undefined;
  remove(name: string): void;
  read(name: string, file?: string): Promise<string>;
} {
  const skills = new Map<string, DeliveredSkill>();
  return {
    add(skill) {
      skills.set(skill.name, skill);
    },
    get(name) {
      return skills.get(name);
    },
    remove(name) {
      skills.delete(name);
    },
    async read(name, file) {
      if (!isLoaded(name))
        throw new Error(`${name} is not loaded. Do not follow it from memory.`);
      const skill = skills.get(name);
      if (!skill)
        throw new Error(`${name} is not loaded. Do not follow it from memory.`);
      if (file !== undefined) return readShippedFile(skill.folder, file);
      const instructions = await readShippedFile(skill.folder, "SKILL.md");
      const otherFiles = skill.folder.files.filter(
        (item) => item !== "SKILL.md",
      );
      const folder = `\n\nFolder: ${resolve(skill.folder.path)}\n`;
      if (
        otherFiles.length &&
        otherFiles.every((item) => !/[\s,"]/u.test(item))
      )
        return `${instructions}${folder}Other shipped files: ${otherFiles.join(", ")}. Pass the file path as file to read one.`;
      const listing = otherFiles.length
        ? otherFiles.map((item) => `- ${displayFilePath(item)}`).join("\n")
        : "none";
      return `${instructions}${folder}Other shipped files (pass one listed path as file to read it; quoted paths are JSON strings):\n${listing}`;
    },
  };
}
