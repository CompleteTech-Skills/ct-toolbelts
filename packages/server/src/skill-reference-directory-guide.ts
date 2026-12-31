import type { CachedSkillFolder } from "../../core/src/skill-folder-cache.ts";

export type SkillReferenceRevision = Readonly<{
  repository: string;
  folder: string;
  commit: string;
}>;

export type SkillReferenceFileEntry = Readonly<{
  name: string;
  path: string;
  fileArg: string;
}>;

export type SkillReferenceFolderEntry = Readonly<{
  name: string;
  directory: string;
  fileCount: number;
  folderCount: number;
  directFileCount: number;
}>;

export type SkillReferenceDirectoryCounts = Readonly<{
  immediateFiles: number;
  immediateFolders: number;
  totalFiles: number;
  inventoryFiles: number;
}>;

export type SkillReferenceDirectoryListing = Readonly<{
  directory: string;
  revision: SkillReferenceRevision;
  exists: boolean;
  files: readonly SkillReferenceFileEntry[];
  folders: readonly SkillReferenceFolderEntry[];
  counts: SkillReferenceDirectoryCounts;
}>;

export type SkillReferenceDirectoryOptions = Readonly<{
  expectedRevision?: SkillReferenceRevision;
}>;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatFileArgument(file: string): string {
  return /[\s,"]/u.test(file) ? JSON.stringify(file) : file;
}

function validateRelativeSegments(value: string, label: string): string[] {
  if (value.includes("\0") || value.startsWith("/") || value.includes("\\")) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  const segments = value.split("/");
  if (segments.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return segments;
}

function normalizeDirectory(directory: string | undefined): string {
  if (directory === undefined || directory === "") return "";
  validateRelativeSegments(directory, "directory path");
  return directory;
}

function revisionsMatch(
  left: SkillReferenceRevision,
  right: SkillReferenceRevision,
): boolean {
  return (
    left.repository === right.repository &&
    left.folder === right.folder &&
    left.commit === right.commit
  );
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function listSkillReferenceDirectory(
  folder: CachedSkillFolder,
  directory?: string,
  options?: SkillReferenceDirectoryOptions,
): SkillReferenceDirectoryListing {
  const selected = normalizeDirectory(directory);
  const revision: SkillReferenceRevision = Object.freeze({
    repository: folder.identity.repository,
    folder: folder.identity.folder,
    commit: folder.identity.commit,
  });

  if (
    options?.expectedRevision !== undefined &&
    !revisionsMatch(revision, options.expectedRevision)
  ) {
    throw new Error(
      `Skill revision changed: expected ${options.expectedRevision.repository}/${options.expectedRevision.folder}@${options.expectedRevision.commit}, got ${revision.repository}/${revision.folder}@${revision.commit}`,
    );
  }

  const uniqueFiles = new Set<string>();
  for (const file of folder.files) {
    validateRelativeSegments(file, "shipped file path");
    uniqueFiles.add(file);
  }

  const prefix = selected === "" ? "" : `${selected}/`;
  const immediateFiles: SkillReferenceFileEntry[] = [];
  const childFolders = new Map<
    string,
    { fileCount: number; directFileCount: number; subFolders: Set<string> }
  >();
  let totalFiles = 0;

  for (const file of uniqueFiles) {
    if (prefix !== "" && !file.startsWith(prefix)) continue;
    totalFiles += 1;

    const rest = prefix === "" ? file : file.slice(prefix.length);
    const slashIndex = rest.indexOf("/");
    if (slashIndex === -1) {
      immediateFiles.push(
        Object.freeze({
          name: rest,
          path: file,
          fileArg: formatFileArgument(file),
        }),
      );
      continue;
    }

    const childName = rest.slice(0, slashIndex);
    let stats = childFolders.get(childName);
    if (!stats) {
      stats = { fileCount: 0, directFileCount: 0, subFolders: new Set() };
      childFolders.set(childName, stats);
    }
    stats.fileCount += 1;

    const remaining = rest.slice(slashIndex + 1);
    const parts = remaining.split("/");
    if (parts.length === 1) {
      stats.directFileCount += 1;
    } else {
      let nestedPath = "";
      for (let index = 0; index < parts.length - 1; index += 1) {
        nestedPath =
          nestedPath === "" ? parts[index]! : `${nestedPath}/${parts[index]!}`;
        stats.subFolders.add(nestedPath);
      }
    }
  }

  immediateFiles.sort((left, right) => compareCodeUnits(left.name, right.name));

  const folders: SkillReferenceFolderEntry[] = Array.from(
    childFolders.entries(),
  )
    .map(([name, stats]) =>
      Object.freeze({
        name,
        directory: prefix === "" ? name : `${prefix}${name}`,
        fileCount: stats.fileCount,
        folderCount: stats.subFolders.size,
        directFileCount: stats.directFileCount,
      }),
    )
    .sort((left, right) => compareCodeUnits(left.name, right.name));

  return Object.freeze({
    directory: selected,
    revision,
    exists: selected === "" || totalFiles > 0,
    files: Object.freeze(immediateFiles),
    folders: Object.freeze(folders),
    counts: Object.freeze({
      immediateFiles: immediateFiles.length,
      immediateFolders: folders.length,
      totalFiles,
      inventoryFiles: uniqueFiles.size,
    }),
  });
}

export function formatSkillReferenceDirectory(
  listing: SkillReferenceDirectoryListing,
): string {
  const location = listing.directory === "" ? "(root)" : listing.directory;
  const revisionLabel = `${listing.revision.repository}/${listing.revision.folder}@${listing.revision.commit}`;
  const header = `Directory: ${location} (${revisionLabel}) — ${plural(listing.counts.immediateFiles, "file", "files")}, ${plural(listing.counts.immediateFolders, "folder", "folders")} (${plural(listing.counts.totalFiles, "total file", "total files")} here, ${listing.counts.inventoryFiles} in inventory)`;

  if (listing.files.length === 0 && listing.folders.length === 0) {
    if (listing.directory === "") {
      return `${header}\nNo shipped files in this inventory.`;
    }
    return `${header}\nNo shipped files under ${listing.directory}.`;
  }

  const lines = [header];
  if (listing.folders.length > 0) {
    lines.push("Folders:");
    for (const folder of listing.folders) {
      const detail =
        folder.folderCount > 0
          ? `${plural(folder.fileCount, "file", "files")}, ${plural(folder.folderCount, "folder", "folders")}`
          : plural(folder.fileCount, "file", "files");
      lines.push(`- ${folder.directory}/ (${detail})`);
    }
  }

  if (listing.files.length > 0) {
    const hasQuoted = listing.files.some((entry) =>
      entry.fileArg.startsWith('"'),
    );
    lines.push(
      hasQuoted
        ? "Files (pass one listed path as file to read it; quoted paths are JSON strings):"
        : "Files (pass one listed path as file to read it):",
    );
    for (const entry of listing.files) {
      lines.push(`- ${entry.fileArg}`);
    }
  }

  return lines.join("\n");
}
