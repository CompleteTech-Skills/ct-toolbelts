import { createHash } from "node:crypto";
import { isBuiltin } from "node:module";

export type ReleaseFile = { path: string; bytes: Uint8Array };

export type ReleaseInput = {
  tag: string; // "v1.2.3"
  tagCommit: string;
  buildCommit: string;
  dirty: boolean;
  manifest: {
    name?: unknown;
    version?: unknown;
    private?: unknown;
    scripts?: unknown;
    dependencies?: unknown;
    bin?: unknown;
  };
  files: readonly ReleaseFile[];
};

const COMMIT_HEX = /^[0-9a-f]{40}$/;
const INSTALL_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
] as const;
const PACKAGE_NAME = "ct-toolbelts";
const JS_EXT = /\.(?:js|mjs|cjs)$/i;
const TS_EXT = /\.(?:ts|mts|cts|tsx)$/i;
const TEST_FILE = /\.(?:test|spec)\.(?:js|mjs|cjs|ts|mts|cts|tsx)$/i;
const TEST_DIR = new Set(["test", "tests", "__tests__"]);
const WINDOWS_ABS = /^[a-zA-Z]:/;

type Token =
  | { kind: "ident"; value: string }
  | { kind: "string"; value: string }
  | { kind: "punct"; value: string }
  | { kind: "other" };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageNameFromSpecifier(specifier: string): string | null {
  if (
    specifier.length === 0 ||
    isBuiltin(specifier) ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#")
  ) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const slash = specifier.indexOf("/");
    if (slash === -1) return specifier;
    const secondSlash = specifier.indexOf("/", slash + 1);
    return secondSlash === -1 ? specifier : specifier.slice(0, secondSlash);
  }
  const slash = specifier.indexOf("/");
  return slash === -1 ? specifier : specifier.slice(0, slash);
}

function tokenizeJs(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;

  const skipQuotedString = (start: number, quote: string): number => {
    let cursor = start + 1;
    while (cursor < len) {
      if (source[cursor] === "\n" || source[cursor] === "\r") return cursor;
      if (source[cursor] === "\\") cursor += 2;
      else if (source[cursor] === quote) return cursor + 1;
      else cursor += 1;
    }
    return cursor;
  };

  const skipRegex = (start: number): number => {
    let cursor = start + 1;
    let inClass = false;
    while (cursor < len) {
      const current = source[cursor];
      if (current === "\\") cursor += 2;
      else if (current === "[") {
        inClass = true;
        cursor += 1;
      } else if (current === "]") {
        inClass = false;
        cursor += 1;
      } else if (current === "/" && !inClass) {
        cursor += 1;
        while (cursor < len && /[A-Za-z]/.test(source[cursor])) cursor += 1;
        return cursor;
      } else if (current === "\n" || current === "\r") return cursor;
      else cursor += 1;
    }
    return cursor;
  };

  const regexMayStart = (stream: readonly Token[]): boolean => {
    const prev = stream[stream.length - 1];
    const beforePrev = stream[stream.length - 2];
    if (!prev) return true;
    if (prev.kind === "punct" && prev.value === ")") {
      let depth = 0;
      for (let index = stream.length - 1; index >= 0; index -= 1) {
        const token = stream[index];
        if (token.kind !== "punct") continue;
        if (token.value === ")") depth += 1;
        else if (token.value === "(" && --depth === 0) {
          const before = stream[index - 1];
          const beforeBefore = stream[index - 2];
          if (
            before?.kind === "ident" &&
            (["if", "while", "for", "with", "switch", "catch"].includes(
              before.value,
            ) ||
              (before.value === "await" &&
                beforeBefore?.kind === "ident" &&
                beforeBefore.value === "for"))
          )
            return true;
          break;
        }
      }
    }
    if (prev.kind === "punct") {
      if (
        (prev.value === "+" || prev.value === "-") &&
        beforePrev?.kind === "punct" &&
        beforePrev.value === prev.value
      )
        return false;
      return "({[,=:+-*%!&|?;}><^~".includes(prev.value);
    }
    return (
      prev.kind === "ident" &&
      !(beforePrev?.kind === "punct" && beforePrev.value === ".") &&
      [
        "return",
        "case",
        "throw",
        "typeof",
        "void",
        "delete",
        "in",
        "of",
        "yield",
        "await",
        "else",
        "do",
        "default",
      ].includes(prev.value)
    );
  };

  const skipTemplateExpression = (
    start: number,
  ): { end: number; body: string } => {
    let cursor = start;
    let depth = 1;
    const expressionTokens: Token[] = [];
    const pushPunct = (value: string) => {
      expressionTokens.push({ kind: "punct", value });
    };
    while (cursor < len && depth > 0) {
      const current = source[cursor];
      const next = cursor + 1 < len ? source[cursor + 1] : "";
      if (current === "'" || current === '"') {
        const end = skipQuotedString(cursor, current);
        cursor = end;
        expressionTokens.push({ kind: "string", value: "" });
      } else if (current === "`") {
        cursor += 1;
        while (cursor < len && source[cursor] !== "`") {
          if (source[cursor] === "\\") cursor += 2;
          else if (source[cursor] === "$" && source[cursor + 1] === "{") {
            cursor = skipTemplateExpression(cursor + 2).end;
          } else cursor += 1;
        }
        cursor += 1;
        expressionTokens.push({ kind: "other" });
      } else if (
        current === "/" &&
        next !== "/" &&
        next !== "*" &&
        regexMayStart(expressionTokens)
      ) {
        cursor = skipRegex(cursor);
        expressionTokens.push({ kind: "other" });
      } else if (current === "/" && next === "/") {
        cursor += 2;
        while (
          cursor < len &&
          source[cursor] !== "\n" &&
          source[cursor] !== "\r"
        )
          cursor += 1;
      } else if (current === "/" && next === "*") {
        cursor += 2;
        while (
          cursor + 1 < len &&
          !(source[cursor] === "*" && source[cursor + 1] === "/")
        )
          cursor += 1;
        cursor = Math.min(len, cursor + 2);
      } else if (current === "{") {
        depth += 1;
        cursor += 1;
        pushPunct("{");
      } else if (current === "}") {
        depth -= 1;
        cursor += 1;
        pushPunct("}");
      } else if (/[A-Za-z_$]/.test(current)) {
        let end = cursor + 1;
        while (end < len && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
        expressionTokens.push({
          kind: "ident",
          value: source.slice(cursor, end),
        });
        cursor = end;
      } else {
        if (!/\s/.test(current)) {
          if ("()*,.[]=:+-%!&|?><^~;".includes(current)) pushPunct(current);
          else expressionTokens.push({ kind: "other" });
        }
        cursor += 1;
      }
    }
    return {
      end: cursor,
      body: source.slice(start, Math.max(start, cursor - 1)),
    };
  };

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    // Whitespace
    if (ch <= " " || ch === "\u00a0" || ch === "\ufeff") {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n" && source[i] !== "\r") i += 1;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let value = "";
      while (i < len && source[i] !== quote) {
        if (source[i] === "\n" || source[i] === "\r") break;
        if (source[i] === "\\" && i + 1 < len) {
          value += source[i + 1];
          i += 2;
        } else {
          value += source[i];
          i += 1;
        }
      }
      i += 1; // skip closing quote
      tokens.push({ kind: "string", value });
      continue;
    }

    // A slash after an expression-starting operator or keyword opens a regex.
    if (ch === "/" && regexMayStart(tokens)) {
      i = skipRegex(i);
      tokens.push({ kind: "other" });
      continue;
    }

    // Template literal (only emit as string if it has no ${...} interpolation)
    if (ch === "`") {
      i += 1;
      let value = "";
      let interpolated = false;
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\" && i + 1 < len) {
          value += source[i + 1];
          i += 2;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          interpolated = true;
          const expression = skipTemplateExpression(i + 2);
          tokens.push(...tokenizeJs(expression.body));
          i = expression.end;
        } else {
          value += source[i];
          i += 1;
        }
      }
      i += 1; // skip closing backtick
      tokens.push(interpolated ? { kind: "other" } : { kind: "string", value });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      tokens.push({ kind: "ident", value: source.slice(i, end) });
      i = end;
      continue;
    }

    // Punctuation
    if ("(){}*;,.[]=:+-%!&|?><^~".includes(ch)) {
      tokens.push({ kind: "punct", value: ch });
      i += 1;
      continue;
    }

    tokens.push({ kind: "other" });
    i += 1;
  }

  return tokens;
}

export function runtimeImports(source: string): string[] {
  const tokens = tokenizeJs(source);
  const packages = new Set<string>();

  const record = (specifier: string) => {
    const pkg = packageNameFromSpecifier(specifier);
    if (pkg !== null) packages.add(pkg);
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind !== "ident") continue;

    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev && prev.kind === "punct" && prev.value === ".") continue;

    if (tok.value === "import") {
      const next = tokens[i + 1];
      if (!next) continue;

      // Dynamic import("pkg")
      if (next.kind === "punct" && next.value === "(") {
        const arg = tokens[i + 2];
        const after = tokens[i + 3];
        if (
          arg &&
          arg.kind === "string" &&
          after &&
          after.kind === "punct" &&
          (after.value === ")" || after.value === ",")
        ) {
          record(arg.value);
        }
        continue;
      }

      // Side-effect import "pkg"
      if (next.kind === "string") {
        record(next.value);
        continue;
      }

      // Static import ... from "pkg"
      let depth = 0;
      for (let j = i + 1; j < tokens.length; j += 1) {
        const t = tokens[j];
        if (t.kind === "punct") {
          if (t.value === "{") depth += 1;
          else if (t.value === "}") {
            depth = Math.max(0, depth - 1);
            if (depth === 0) {
              const after = tokens[j + 1];
              if (after && after.kind === "ident" && after.value === "from") {
                const spec = tokens[j + 2];
                if (spec && spec.kind === "string") {
                  record(spec.value);
                }
              }
              break;
            }
          } else if (t.value === ";" && depth === 0) break;
        } else if (t.kind === "ident" && t.value === "from" && depth === 0) {
          const spec = tokens[j + 1];
          if (spec && spec.kind === "string") {
            record(spec.value);
          }
          break;
        }
      }
      continue;
    }

    if (tok.value === "export") {
      const next = tokens[i + 1];
      if (!next || next.kind !== "punct") continue;
      if (next.value !== "*" && next.value !== "{") continue;

      let depth = 0;
      for (let j = i + 1; j < tokens.length; j += 1) {
        const t = tokens[j];
        if (t.kind === "punct") {
          if (t.value === "{") depth += 1;
          else if (t.value === "}") {
            depth = Math.max(0, depth - 1);
            if (depth === 0) {
              const after = tokens[j + 1];
              if (after && after.kind === "ident" && after.value === "from") {
                const spec = tokens[j + 2];
                if (spec && spec.kind === "string") {
                  record(spec.value);
                }
              }
              break;
            }
          } else if (t.value === ";" && depth === 0) break;
        } else if (t.kind === "ident" && t.value === "from" && depth === 0) {
          const spec = tokens[j + 1];
          if (spec && spec.kind === "string") {
            record(spec.value);
          }
          break;
        }
      }
    }

    if (tok.value === "require") {
      const open = tokens[i + 1];
      const specifier = tokens[i + 2];
      const close = tokens[i + 3];
      if (
        (!prev || prev.kind !== "punct" || prev.value !== ".") &&
        open?.kind === "punct" &&
        open.value === "(" &&
        specifier?.kind === "string" &&
        close?.kind === "punct" &&
        close.value === ")"
      )
        record(specifier.value);
    }
  }

  return [...packages].sort(compareCodeUnits);
}

export function checkRelease(input: ReleaseInput): string[] {
  const problems: string[] = [];
  const { manifest } = input;

  // Version & tag
  const version =
    typeof manifest.version === "string" ? manifest.version : null;
  if (version === null || version.length === 0) {
    problems.push("manifest.version must be a non-empty string");
  } else {
    if (version === "0.0.0") {
      problems.push("manifest.version must not be 0.0.0");
    }
    if (input.tag !== `v${version}`) {
      problems.push("tag must match v plus manifest.version");
    }
  }

  // Commits
  const tagCommitValid =
    typeof input.tagCommit === "string" && COMMIT_HEX.test(input.tagCommit);
  const buildCommitValid =
    typeof input.buildCommit === "string" && COMMIT_HEX.test(input.buildCommit);
  if (!tagCommitValid) {
    problems.push("tagCommit must be 40 lower-case hex characters");
  }
  if (!buildCommitValid) {
    problems.push("buildCommit must be 40 lower-case hex characters");
  }
  if (
    tagCommitValid &&
    buildCommitValid &&
    input.tagCommit !== input.buildCommit
  ) {
    problems.push("tagCommit and buildCommit must match");
  }

  // Dirty checkout
  if (input.dirty === true) {
    problems.push("dirty checkout is not allowed");
  }

  // Package name
  if (manifest.name !== PACKAGE_NAME) {
    problems.push(`manifest.name must be ${PACKAGE_NAME}`);
  }

  // Private flag
  if (manifest.private === true) {
    problems.push("manifest.private must not be true");
  }

  // Bin entries
  if (manifest.bin !== undefined && manifest.bin !== null) {
    if (isRecord(manifest.bin)) {
      for (const binName of Object.keys(manifest.bin)) {
        if (binName !== PACKAGE_NAME) {
          problems.push(
            `manifest.bin.${binName} is not allowed; only ${PACKAGE_NAME} may be declared`,
          );
        }
      }
    } else if (typeof manifest.bin !== "string") {
      problems.push("manifest.bin must be a string or an object");
    }
  }

  // Install scripts
  if (isRecord(manifest.scripts)) {
    for (const scriptName of INSTALL_SCRIPTS) {
      if (Object.hasOwn(manifest.scripts, scriptName)) {
        problems.push(`manifest.scripts.${scriptName} is not allowed`);
      }
    }
  }

  // Declared runtime dependencies
  const declaredDependencies = new Set<string>(
    isRecord(manifest.dependencies) ? Object.keys(manifest.dependencies) : [],
  );

  // Files
  const seenPaths = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: false });

  for (const file of input.files) {
    const filePath = file.path;
    if (typeof filePath !== "string" || filePath.length === 0) {
      problems.push("file path must be a non-empty string");
      continue;
    }

    let skipImports = false;

    if (filePath.includes("\\")) {
      problems.push(`file "${filePath}" must not contain backslashes`);
    }
    if (filePath.startsWith("/") || WINDOWS_ABS.test(filePath)) {
      problems.push(`file "${filePath}" must not be an absolute path`);
    }

    const segments = filePath.split("/");
    if (segments.includes("..")) {
      problems.push(`file "${filePath}" must not contain ".."`);
    }

    const lowerPath = filePath.toLowerCase();
    if (seenPaths.has(lowerPath)) {
      problems.push(`file "${filePath}" is a duplicate path (ignoring case)`);
    } else {
      seenPaths.add(lowerPath);
    }

    const lowerSegments = segments.map((s) => s.toLowerCase());
    const baseName = lowerSegments[lowerSegments.length - 1] ?? "";

    if (baseName === ".env" || baseName.startsWith(".env.")) {
      problems.push(`file "${filePath}" is a forbidden .env file`);
      skipImports = true;
    }
    if (lowerSegments.includes("node_modules")) {
      problems.push(`file "${filePath}" must not be inside node_modules`);
      skipImports = true;
    }
    if (
      lowerSegments.some((seg) => TEST_DIR.has(seg)) ||
      TEST_FILE.test(baseName)
    ) {
      problems.push(`file "${filePath}" is a forbidden test file`);
      skipImports = true;
    }
    if (TS_EXT.test(baseName)) {
      problems.push(`file "${filePath}" is a forbidden TypeScript file`);
      skipImports = true;
    }

    if (!skipImports && JS_EXT.test(baseName)) {
      const source = decoder.decode(file.bytes);
      for (const pkg of runtimeImports(source)) {
        if (!declaredDependencies.has(pkg)) {
          problems.push(`file "${filePath}" imports an undeclared dependency`);
        }
      }
    }
  }

  return problems;
}

export function checksumList(files: readonly ReleaseFile[]): string {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.path, b.path));
  let output = "";
  for (const file of sorted) {
    const hash = createHash("sha256").update(file.bytes).digest("hex");
    output += `${hash}  ${file.path}\n`;
  }
  return output;
}
