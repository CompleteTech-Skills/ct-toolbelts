import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";

export const PUBLIC_BELT_LICENSE = "CC-BY-4.0";

export type PublicBeltResult =
  { ok: true; belt: Belt } | { ok: false; problems: BeltProblem[] };

export function isPublicBeltFileName(name: string): boolean {
  if (name.includes("/") || name.includes("\\") || !name.endsWith(".yaml"))
    return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.yaml$/.test(name);
}

/** Check the generated public belt index against the belt files in its folder. */
export function checkPublicBeltIndex(
  text: string | undefined,
  beltFiles: ReadonlySet<string>,
): boolean {
  if (text === undefined) return true;
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        typeof entry === "string" &&
        isPublicBeltFileName(entry) &&
        beltFiles.has(entry),
    )
  );
}

export function isPublicBeltDirectoryEntry(name: string): boolean {
  return (
    name === "LICENSING.md" ||
    name === "README.md" ||
    name === "index.json" ||
    isPublicBeltFileName(name)
  );
}

export function checkPublicBelt(
  fileName: string,
  text: string,
): PublicBeltResult {
  const result = readBelt(text, "portable");
  if (!result.ok) return result;

  const problems: BeltProblem[] = [];
  if (result.belt.license !== PUBLIC_BELT_LICENSE)
    problems.push({
      line: 1,
      field: "license",
      message: `Public belts must use the ${PUBLIC_BELT_LICENSE} license.`,
      fix: `Set license to ${PUBLIC_BELT_LICENSE}.`,
    });
  const expectedName = fileName.endsWith(".yaml")
    ? fileName.slice(0, -".yaml".length)
    : fileName;
  if (!isPublicBeltFileName(fileName) || result.belt.name !== expectedName)
    problems.push({
      line: 1,
      field: "name",
      message: "Belt name must match its file name.",
      fix: "Set name to the file name without the .yaml extension.",
    });

  return problems.length ? { ok: false, problems } : result;
}
