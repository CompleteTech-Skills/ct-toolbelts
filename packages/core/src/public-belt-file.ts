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
  const seen = new Set<string>();
  for (const entry of index.belts) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      return false;
    const file = (entry as { file?: unknown }).file;
    if (typeof file !== "string" || !file.startsWith("belts/")) return false;
    const name = file.slice("belts/".length);
    if (!isPublicBeltFileName(name) || !beltFiles.has(name) || seen.has(name))
      return false;
    seen.add(name);
  }
  return seen.size === beltFiles.size;
}

export function isPublicBeltDirectoryEntry(name: string): boolean {
  return (
    name === "LICENSING.md" ||
    name === "README.md" ||
    name === "index.json" ||
    isPublicBeltFileName(name)
  );
}

type TopLevelLocations = {
  rootLine: number;
  fields: Map<string, number>;
};

function countLineAt(source: string): (offset: number) => number {
  let line = 1;
  let scanned = 0;
  return (offset: number) => {
    while (scanned < offset) {
      if (source[scanned++] === "\n") line++;
    }
    return line;
  };
}

function locateJsonTopLevelFields(source: string): TopLevelLocations | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;

  const fields = new Map<string, number>();
  const lineAt = countLineAt(source);
  let i = 0;
  const ws = () => {
    while (/\s/.test(source[i] ?? "")) i++;
  };
  const readString = (): string => {
    const start = i++;
    let escaped = false;
    while (i < source.length) {
      const c = source[i++]!;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') return JSON.parse(source.slice(start, i));
    }
    return "";
  };
  const skipValue = (): void => {
    ws();
    const c = source[i];
    if (c === '"') {
      readString();
      return;
    }
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      while (i < source.length && source[i] !== close) {
        if (c === "{") {
          readString();
          ws();
          if (source[i] === ":") i++;
        }
        skipValue();
        ws();
        if (source[i] === ",") {
          i++;
          ws();
        }
      }
      if (source[i] === close) i++;
      return;
    }
    while (i < source.length && !/[\s,\]}]/.test(source[i]!)) i++;
  };

  ws();
  const rootLine = lineAt(i);
  if (source[i] !== "{") return { rootLine, fields };
  i++;
  ws();
  while (i < source.length && source[i] !== "}") {
    if (source[i] !== '"') break;
    const keyLine = lineAt(i);
    const key = readString();
    if (!fields.has(key)) fields.set(key, keyLine);
    ws();
    if (source[i] === ":") i++;
    skipValue();
    ws();
    if (source[i] === ",") {
      i++;
      ws();
    }
  }
  return { rootLine, fields };
}

function stripYamlComment(text: string, state: { flowDepth: number }): string {
  let quote = "";
  let escaped = false;
  let scalarStarted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if (c === "#" && (i === 0 || /[ \t]/.test(text[i - 1]!)))
      return text.slice(0, i).trimEnd();
    if (!scalarStarted && (c === '"' || c === "'")) {
      quote = c;
      scalarStarted = true;
    } else if (!scalarStarted && (c === "[" || c === "{")) {
      state.flowDepth++;
    } else if (state.flowDepth > 0 && (c === "]" || c === "}")) {
      state.flowDepth--;
      scalarStarted = true;
    } else if (
      (c === "," && state.flowDepth > 0) ||
      (c === ":" &&
        (i + 1 === text.length ||
          /[ \t]/.test(text[i + 1]!) ||
          (state.flowDepth > 0 && /[\[\]{},]/.test(text[i + 1]!)))) ||
      (c === "-" && !scalarStarted && /\s/.test(text[i + 1] ?? ""))
    ) {
      scalarStarted = false;
    } else if (!/\s/.test(c)) scalarStarted = true;
  }
  return text.trimEnd();
}

function findYamlColon(text: string): number {
  let quote = "";
  let escaped = false;
  let previous = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if (
      (c === '"' || c === "'") &&
      (!previous || /[\[\]{},:]/.test(previous))
    ) {
      quote = c;
      continue;
    }
    if (!/[ \t]/.test(c)) previous = c;
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (
      c === ":" &&
      depth === 0 &&
      (i + 1 === text.length || /\s/.test(text[i + 1]!))
    )
      return i;
  }
  return -1;
}

function decodeYamlKey(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"')) {
    try {
      const value = JSON.parse(s);
      if (typeof value === "string") return value;
    } catch {
      return s;
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    return s.slice(1, -1).replaceAll("''", "'");
  return s;
}

function locateTopLevelFields(text: string): TopLevelLocations {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const jsonLocations = locateJsonTopLevelFields(source);
  if (jsonLocations) return jsonLocations;

  const fields = new Map<string, number>();
  const commentState = { flowDepth: 0 };
  const rawLines = source.split("\n");
  let rootLine: number | undefined;
  let rootIndent: number | undefined;

  for (let index = 0; index < rawLines.length; index++) {
    const raw = rawLines[index]!;
    const lineNumber = index + 1;
    const depthBefore = commentState.flowDepth;
    const clean = stripYamlComment(raw, commentState);
    const trimmed = clean.trimStart();
    if (!trimmed) continue;
    const indent = clean.length - trimmed.length;
    if (rootLine === undefined) {
      rootLine = lineNumber;
      rootIndent = indent;
    }
    if (
      depthBefore === 0 &&
      indent === rootIndent &&
      trimmed !== "-" &&
      !trimmed.startsWith("- ")
    ) {
      const colon = findYamlColon(trimmed);
      if (colon >= 1) {
        const key = decodeYamlKey(trimmed.slice(0, colon));
        if (!fields.has(key)) fields.set(key, lineNumber);
      }
    }
  }

  return { rootLine: rootLine ?? 1, fields };
}

function checkPublicBeltFile(
  fileName: string,
  text: string,
  checkCategory: boolean,
): PublicBeltResult {
  const result = readBelt(text, "portable");
  if (!result.ok) return result;

  const expectedName = fileName.endsWith(".yaml")
    ? fileName.slice(0, -".yaml".length)
    : fileName;
  const badLicense = result.belt.license !== PUBLIC_BELT_LICENSE;
  const badName =
    !isPublicBeltFileName(fileName) || result.belt.name !== expectedName;
  const badCategory =
    checkCategory &&
    result.belt.category !== undefined &&
    !PUBLIC_BELT_CATEGORIES.has(result.belt.category);
  if (!badLicense && !badName && !badCategory) return result;

  const locations = locateTopLevelFields(text);
  const problems: BeltProblem[] = [];
  if (badLicense)
    problems.push({
      line: locations.fields.get("license") ?? locations.rootLine,
      field: "license",
      message: `Public belts must use the ${PUBLIC_BELT_LICENSE} license.`,
      fix: `Set license to ${PUBLIC_BELT_LICENSE}.`,
    });
  if (badName)
    problems.push({
      line: locations.fields.get("name") ?? locations.rootLine,
      field: "name",
      message: "Belt name must match its file name.",
      fix: "Set name to the file name without the .yaml extension.",
    });
  if (badCategory)
    problems.push({
      line: locations.fields.get("category") ?? locations.rootLine,
      field: "category",
      message: "Public belts must use a supported category.",
      fix: `Set category to one of: ${CATEGORIES.join(", ")}.`,
    });

  return { ok: false, problems };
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
