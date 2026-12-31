import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";
import { CATEGORIES } from "./index-entry.ts";

export const PUBLIC_BELT_LICENSE = "CC-BY-4.0";

const PUBLIC_BELT_CATEGORIES: ReadonlySet<string> = new Set(CATEGORIES);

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
  if (typeof entries !== "object" || entries === null || Array.isArray(entries))
    return false;
  const index = entries as { list_version?: unknown; belts?: unknown };
  if (index.list_version !== 1 || !Array.isArray(index.belts)) return false;
  return index.belts.every((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      return false;
    const file = (entry as { file?: unknown }).file;
    if (typeof file !== "string" || !file.startsWith("belts/")) return false;
    const name = file.slice("belts/".length);
    return isPublicBeltFileName(name) && beltFiles.has(name);
  });
}

export function isPublicBeltDirectoryEntry(name: string): boolean {
  return (
    name === "LICENSING.md" ||
    name === "README.md" ||
    name === "index.json" ||
    isPublicBeltFileName(name)
  );
}

function checkPublicBeltFile(
  fileName: string,
  text: string,
  checkCategory: boolean,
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
  if (
    checkCategory &&
    result.belt.category !== undefined &&
    !PUBLIC_BELT_CATEGORIES.has(result.belt.category)
  )
    problems.push({
      line: 1,
      field: "category",
      message: "Public belts must use a supported category.",
      fix: `Set category to one of: ${CATEGORIES.join(", ")}.`,
    });
  return problems.length ? { ok: false, problems } : result;
}

/** Check the portable public belt shape and identity. */
export function checkPublicBelt(
  fileName: string,
  text: string,
): PublicBeltResult {
  return checkPublicBeltFile(fileName, text, false);
}

/** Check a belt submitted for the public repository, including its category. */
export function checkPublicBeltForSubmission(
  fileName: string,
  text: string,
): PublicBeltResult {
  return checkPublicBeltFile(fileName, text, true);
}
