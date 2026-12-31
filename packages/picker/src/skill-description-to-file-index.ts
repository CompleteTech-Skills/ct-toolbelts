import type { DeliveredSkill } from "../../server/src/skill-delivery.ts";

export type SkillDescriptionPage = {
  kind: "description";
  skill: string;
  summary: string;
  announcement: string;
};

export type SkillFileEntry = {
  kind: "file" | "folder";
  label: string;
  path: string;
};

export type SkillFileIndexPage = {
  kind: "files";
  skill: string;
  folder: string;
  entries: SkillFileEntry[];
  announcement: string;
};

export type SkillPage = SkillDescriptionPage | SkillFileIndexPage;

function loadedSkill(
  name: string,
  getSkill: (name: string) => DeliveredSkill | undefined,
  isLoaded: (name: string) => boolean,
): DeliveredSkill {
  const skill = getSkill(name);
  if (!isLoaded(name) || !skill)
    throw new Error(`${name} is not loaded. Return to the skill picker.`);
  return skill;
}

function entriesAt(files: string[], folder: string): SkillFileEntry[] {
  const prefix = folder ? `${folder}/` : "";
  const entries = new Map<string, SkillFileEntry>();
  for (const file of files) {
    if (!file.startsWith(prefix)) continue;
    const remainder = file.slice(prefix.length);
    if (!remainder) continue;
    const slash = remainder.indexOf("/");
    if (slash < 0) {
      entries.set(`file:${file}`, {
        kind: "file",
        label: remainder,
        path: file,
      });
    } else {
      const path = `${prefix}${remainder.slice(0, slash)}`;
      entries.set(`folder:${path}`, {
        kind: "folder",
        label: remainder.slice(0, slash),
        path,
      });
    }
  }
  const result = [...entries.values()];
  const counts = new Map<string, number>();
  for (const file of files) {
    const basename = file.slice(file.lastIndexOf("/") + 1);
    counts.set(basename, (counts.get(basename) ?? 0) + 1);
  }
  for (const entry of result) {
    if (entry.kind === "file" && (counts.get(entry.label) ?? 0) > 1)
      entry.label = `${entry.label} (${entry.path})`;
  }
  return result.sort((a, b) =>
    a.kind === b.kind
      ? a.label.localeCompare(b.label)
      : a.kind === "folder"
        ? -1
        : 1,
  );
}

export function createSkillDescriptionToFileIndex(
  getSkill: (name: string) => DeliveredSkill | undefined,
  isLoaded: (name: string) => boolean,
): {
  open(name: string): SkillDescriptionPage;
  browse(name: string, folder?: string): SkillFileIndexPage;
  back(name: string): SkillDescriptionPage;
  select(name: string, file: string): string;
} {
  return {
    open(name) {
      const skill = loadedSkill(name, getSkill, isLoaded);
      return {
        kind: "description",
        skill: name,
        summary: skill.shown,
        announcement: `Skill description: ${skill.shown}`,
      };
    },
    browse(name, folder = "") {
      const skill = loadedSkill(name, getSkill, isLoaded);
      if (
        folder.startsWith("/") ||
        folder.includes("\\") ||
        folder.split("/").some((part) => part === "." || part === "..")
      )
        throw new Error("Invalid skill folder path");
      const entries = entriesAt(skill.folder.files, folder);
      if (
        folder &&
        !skill.folder.files.some((file) => file.startsWith(`${folder}/`))
      ) {
        const parts = folder.split("/");
        let prefix = "";
        for (const part of parts) {
          prefix = prefix ? `${prefix}/${part}` : part;
          if (
            !entriesAt(skill.folder.files, prefix).length &&
            !skill.folder.files.some((file) => file.startsWith(`${prefix}/`))
          )
            throw new Error(`Folder is not shipped with this skill: ${folder}`);
        }
      }
      return {
        kind: "files",
        skill: name,
        folder,
        entries,
        announcement: folder
          ? `Files in ${folder}: ${entries.map((entry) => entry.label).join(", ") || "empty"}`
          : `Shipped skill files: ${entries.map((entry) => entry.label).join(", ") || "none"}`,
      };
    },
    back(name) {
      const skill = loadedSkill(name, getSkill, isLoaded);
      return {
        kind: "description",
        skill: name,
        summary: skill.shown,
        announcement: `Skill description: ${skill.shown}`,
      };
    },
    select(name, file) {
      const skill = loadedSkill(name, getSkill, isLoaded);
      if (!skill.folder.files.includes(file))
        throw new Error(`File is not shipped with this skill: ${file}`);
      return file;
    },
  };
}
