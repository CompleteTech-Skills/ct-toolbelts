import { readFileSync } from "node:fs";

export type BeltTool = { name: string; fingerprint: string };
export type SkillItem = {
  kind: "skill";
  name: string;
  repo: string;
  path: string;
  commit: string;
  found_on?: string[];
};
export type ToolServerItem = {
  kind: "tool";
  server: string;
  package?: string;
  url?: string;
  tools: BeltTool[];
};
export type BeltItem = SkillItem | ToolServerItem;
export type Belt = {
  format_version: 1;
  name: string;
  version: string;
  description?: string;
  license?: string;
  tasks?: string[];
  category?: string;
  items: BeltItem[];
};
export type BeltProblem = {
  line: number;
  field: string;
  message: string;
  fix: string;
};
export type ReadBeltResult =
  { ok: true; belt: Belt } | { ok: false; problems: BeltProblem[] };

type Line = { n: number; indent: number; text: string };
export type Located = { value: unknown; line: number };
const schema = JSON.parse(
  readFileSync(new URL("./belt.schema.json", import.meta.url), "utf8"),
) as Record<string, any>;
let locations = new Map<string, number>();
const location = (field: string, fallback: number) =>
  locations.get(field) ?? fallback;
const rootLocation = (field: string, fallback: number) =>
  locations.get(`$root:${field}`) ?? fallback;
const fieldLocation = (field: string, fallback: number) =>
  locations.get(field) ??
  (field.includes(".") || field.includes("[")
    ? fallback
    : rootLocation(field, fallback));
const rootFieldName = (field: string) =>
  /[.\[]/.test(field) ? JSON.stringify(field) : field;

// Quote path syntax and reserved root markers within a mapping key. Its
// children must also stay separate from real nested fields.
function childPath(parent: string, key: string): string {
  const segment = /^\$|[."\[]/.test(key) ? JSON.stringify(key) : key;
  return parent === "$" ? segment : `${parent}.${segment}`;
}

function stringFix(
  field: string,
  rule: { minLength?: number; maxLength?: number },
  value: string,
) {
  const sharedName = rule === schema.$defs.name;
  const nameCharacters =
    "ASCII letters, digits, dots (.), underscores (_) or hyphens (-)";
  let fix = "Use text matching the documented belt format.";
  if (field === "version")
    fix =
      "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.";
  else if (field.endsWith(".commit"))
    fix = "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.";
  else if (field.endsWith(".repo"))
    fix = "Use github.com/owner/repository in lowercase, with no URL scheme.";
  else if (field.endsWith(".path"))
    fix =
      "Use a relative skill folder with nonempty segments; use . for the repository root and do not use . or .. segments.";
  else if (field.endsWith(".fingerprint"))
    fix =
      "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";
  else if (sharedName) {
    const kind =
      field === "name"
        ? "belt"
        : field.endsWith(".server")
          ? "server"
          : "skill";
    fix = `Start the ${kind} name with an ASCII letter or digit. Then use only ${nameCharacters}.`;
  } else if (rule === schema.$defs.tool.properties.name)
    fix = `Use 1 to 128 ${nameCharacters} for the tool name. Any of these can come first.`;
  else if (rule === schema.$defs.skill.properties.found_on.items)
    fix =
      "Use 1 to 64 characters for the discovery ID. Start with a lowercase ASCII letter or digit. Then use only lowercase ASCII letters, digits, dots (.) or hyphens (-).";
  else if (field.endsWith(".package")) {
    const npm =
      "For npm, use lowercase names as in npm:name@1.2.3 or npm:@scope/name@1.2.3. Avoid ranges and floating tags.";
    const oci =
      "For OCI, use a lowercase image path as in oci:registry.example.org/team/image@1.2.3. Use a tag of at most 128 characters without build metadata (+).";
    const form = value.startsWith("npm:")
      ? npm
      : value.startsWith("oci:")
        ? oci
        : `${npm} ${oci}`;
    fix = `The belt format requires an exact SemVer version. ${form}`;
  } else if (field.endsWith(".url"))
    fix =
      "Start the HTTPS URL with https:// followed by a DNS host or bracketed IPv6 address in hexadecimal. Omit credentials. Use a port from 0 to 65535 if needed. Percent-encode spaces and other disallowed characters.";

  const length = [...value].length;
  const tooShort = rule.minLength !== undefined && length < rule.minLength;
  const tooLong = rule.maxLength !== undefined && length > rule.maxLength;
  if (sharedName || tooShort || tooLong) {
    const min = rule.minLength ?? 0;
    const max = rule.maxLength;
    const bound =
      max === undefined
        ? `Use at least ${min} Unicode code point${min === 1 ? "" : "s"}.`
        : `Use ${min} to ${max} Unicode code points.`;
    fix = `${fix} ${bound}`;
  }
  return fix;
}
const trimYaml = (text: string) => trimYamlEnd(text.replace(/^[ \t]+/, ""));

function trimYamlEnd(text: string, inFlow = false): string {
  let end = text.length;
  while (end > 0) {
    const c = text[end - 1];
    if (c !== " " && c !== "\t" && !(inFlow && c === "\n")) break;
    end--;
  }
  return text.slice(0, end);
}

// Both parsers move forward, so each character needs counting at most once.
function trackLines(text: string, line: number) {
  let scanned = 0;
  return (offset: number) => {
    while (scanned < offset) {
      if (text[scanned++] === "\n") line++;
    }
    return line;
  };
}

function fail(
  line: number,
  field: string,
  message: string,
  fix: string,
): never {
  throw { line, field, message, fix } satisfies BeltProblem;
}

function stripComment(text: string, state: { flowDepth: number }): string {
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
      return trimYamlEnd(text.slice(0, i));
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
  return trimYamlEnd(text);
}

function scalar(
  raw: string,
  line: number,
  field: string,
  inFlow = false,
): Located {
  const s = trimYaml(raw);
  if (!s) return { value: null, line };
  if (s.startsWith("|") || s.startsWith(">"))
    fail(
      line,
      field,
      "Block scalars are not supported.",
      "Use a quoted single-line string.",
    );
  if (s.startsWith("[") || s.startsWith("{")) {
    if (maxFlowDepth(s) > 12)
      fail(
        line,
        field,
        "Maximum nesting depth exceeded.",
        "Reduce nesting to 12 levels or fewer.",
      );
    return flow(s, line, field);
  }
  if (s.startsWith("'") || s.startsWith('"')) {
    try {
      if (s[0] === '"') return { value: JSON.parse(s), line };
      for (let i = 1; i < s.length; i++) {
        if (s[i] !== "'") continue;
        if (s[i + 1] === "'") {
          i++;
          continue;
        }
        if (i !== s.length - 1) throw new Error();
        return { value: s.slice(1, -1).replaceAll("''", "'"), line };
      }
      throw new Error();
    } catch {
      fail(
        line,
        field,
        "Malformed quoted scalar.",
        "Close the quote and use valid YAML or JSON escapes.",
      );
    }
  }
  if (/^(?:[&*!]|<<\s*:|%|---(?:\s|$)|\.\.\.(?:\s|$))/.test(s))
    fail(
      line,
      field,
      "Unsupported YAML feature.",
      "Use plain JSON-compatible YAML without anchors, aliases, or tags.",
    );
  if ((inFlow && /[\[\]{}]/.test(s)) || /(?:^|\s)\?(?:\s|$)|:(?:\s|$)/.test(s))
    fail(
      line,
      field,
      "Complex keys or malformed flow syntax are not supported.",
      "Use simple string keys and valid flow syntax.",
    );
  if (/^(?:null|Null|NULL|~)$/.test(s)) return { value: null, line };
  if (/^(?:true|True|TRUE)$/.test(s)) return { value: true, line };
  if (/^(?:false|False|FALSE)$/.test(s)) return { value: false, line };
  if (/^[-+]?[0-9]+$/.test(s)) return { value: Number(s), line };
  if (/^0x[0-9a-fA-F]+$/.test(s)) return { value: Number(s), line };
  if (/^0o[0-7]+$/.test(s)) return { value: Number(s), line };
  if (/^[-+]?(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?:[eE][-+]?[0-9]+)?$/.test(s))
    return { value: Number(s), line };
  if (/^[-+]?\.(?:inf|Inf|INF|nan|NaN|NAN)$/.test(s))
    return { value: Number.NaN, line };
  return { value: s, line };
}

function flow(raw: string, line: number, field: string): Located {
  let i = 0;
  const ws = () => {
    while (/[ \t\n]/.test(raw[i] ?? "")) i++;
  };
  const lineAt = trackLines(raw, line);
  const value = (path: string, fieldLine?: number): unknown => {
    ws();
    const valueLine = lineAt(i);
    locations.set(path, fieldLine ?? valueLine);
    const c = raw[i];
    if (c === "[" || c === "{") {
      const array = c === "[";
      const end = array ? "]" : "}";
      i++;
      const list: unknown[] = [];
      const obj: Record<string, unknown> = {};
      ws();
      while (raw[i] !== end) {
        if (i >= raw.length || raw[i] === ",") throw 0;
        if (array) list.push(value(`${path}[${list.length}]`));
        else {
          const start = i;
          const keyLine = lineAt(start);
          let key: unknown;
          if (raw[i] === '"' || raw[i] === "'") key = quoted(path);
          else {
            while (
              i < raw.length &&
              !(
                raw[i] === ":" &&
                (i + 1 === raw.length || /[\s,\]}]/.test(raw[i + 1]!))
              ) &&
              !/[,{}\[\]]/.test(raw[i]!)
            )
              i++;
            key = scalar(
              trimYaml(raw.slice(start, i)),
              lineAt(i),
              path,
              true,
            ).value;
          }
          if (typeof key !== "string" || key === "__proto__")
            fail(
              lineAt(i),
              path,
              "Mapping keys must be safe strings.",
              "Use ordinary string keys other than __proto__.",
            );
          ws();
          if (raw[i++] !== ":") throw 0;
          const child = childPath(path, key);
          if (Object.hasOwn(obj, key))
            fail(
              lineAt(i),
              child,
              "Duplicate mapping key.",
              "Keep only one value for this key.",
            );
          obj[key] = value(child, keyLine);
        }
        ws();
        if (raw[i] === end) break;
        if (raw[i++] !== ",") throw 0;
        ws();
      }
      i++;
      return array ? list : obj;
    }
    if (c === '"' || c === "'") return quoted(path);
    const start = i;
    while (i < raw.length && !/[,\]}]/.test(raw[i]!)) i++;
    const plain = trimYamlEnd(raw.slice(start, i), true);
    if (!plain) throw 0;
    if (plain.includes("\n"))
      fail(
        valueLine,
        path,
        "Multiline scalars are not supported.",
        "Use a single-line scalar.",
      );
    return scalar(plain, valueLine, path, true).value;
  };
  const quoted = (path: string): string => {
    const startLine = lineAt(i);
    const start = i;
    const quote = raw[i++];
    let closed = false;
    while (i < raw.length) {
      const ch = raw[i++];
      if (quote === '"' && ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && raw[i] === "'") {
          i++;
          continue;
        }
        closed = true;
        break;
      }
    }
    if (!closed)
      fail(
        startLine,
        path,
        "Malformed quoted scalar.",
        "Close the quote and use valid YAML or JSON escapes.",
      );
    const text = raw.slice(start, i);
    if (text.includes("\n"))
      fail(
        startLine,
        path,
        "Multiline scalars are not supported.",
        "Use a single-line scalar.",
      );
    return scalar(text, startLine, path).value as string;
  };
  try {
    const result = value(field);
    ws();
    if (i !== raw.length) throw 0;
    return { value: result, line };
  } catch (e) {
    if (typeof e === "object" && e && "line" in e) throw e;
    fail(
      lineAt(i),
      field,
      "Malformed flow collection.",
      "Close every collection and separate entries with commas.",
    );
  }
}

export function parseBeltSource(text: string): Located {
  locations = new Map([["$", 1]]);
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  try {
    checkJsonKeys(source);
    return { value: JSON.parse(source), line: 1 };
  } catch (error) {
    if (error && typeof error === "object" && "line" in error) throw error;
    locations = new Map([["$", 1]]);
    /* YAML subset below */
  }
  const lines: Line[] = [];
  const commentState = { flowDepth: 0 };
  source.split("\n").forEach((raw, index) => {
    if (/\t/.test(raw.match(/^\s*/)?.[0] ?? ""))
      fail(
        index + 1,
        "$",
        "Tab indentation is not supported.",
        "Indent with spaces only.",
      );
    const clean = stripComment(raw, commentState);
    if (!trimYaml(clean)) return;
    const indent = clean.length - clean.replace(/^ +/, "").length;
    const body = clean.slice(indent);
    if (/^(?:%|---(?:\s|$)|\.\.\.(?:\s|$))/.test(body))
      fail(
        index + 1,
        "$",
        "YAML directives and document markers are not supported.",
        "Provide one mapping without directives or document markers.",
      );
    lines.push({ n: index + 1, indent, text: body });
  });
  let pos = 0;
  const gatherFlow = (value: string, line: number): string => {
    if (!value.startsWith("[") && !value.startsWith("{")) return value;
    let balance = flowBalance(value);
    let previous = line;
    while (balance > 0 && pos < lines.length) {
      const next = lines[pos++]!;
      value += "\n".repeat(next.n - previous) + next.text;
      balance += flowBalance(next.text);
      previous = next.n;
    }
    return value;
  };
  const parseBlock = (
    indent: number,
    field: string,
    depth: number,
  ): Located => {
    if (depth > 12)
      fail(
        lines[pos]?.n ?? 1,
        field,
        "Maximum nesting depth exceeded.",
        "Reduce nesting to 12 levels or fewer.",
      );
    const first = lines[pos];
    if (!first) return { value: null, line: 1 };
    if (first.indent !== indent)
      fail(
        first.n,
        field,
        "Unexpected indentation.",
        "Align this entry with its parent block.",
      );
    const list = first.text === "-" || first.text.startsWith("- ");
    if (list) {
      const out: unknown[] = [];
      const line = first.n;
      while (
        pos < lines.length &&
        lines[pos]!.indent === indent &&
        (lines[pos]!.text === "-" || lines[pos]!.text.startsWith("- "))
      ) {
        const row = lines[pos++]!;
        const rest = row.text.slice(1).replace(/^ +/, "");
        const itemPath = `${field}[${out.length}]`;
        locations.set(itemPath, row.n);
        if (!rest) {
          if (pos < lines.length && lines[pos]!.indent > indent)
            out.push(parseBlock(lines[pos]!.indent, itemPath, depth + 1).value);
          else out.push(null);
          continue;
        }
        if (/^-(?:\s|$)/.test(rest))
          fail(
            row.n,
            itemPath,
            "Nested sequence indicators are not supported.",
            "Use a flat list of scalar values.",
          );
        const colon = findColon(rest);
        if (colon >= 0 && !rest.startsWith("[") && !rest.startsWith("{")) {
          const obj: Record<string, unknown> = {};
          const key = keyName(rest.slice(0, colon), row.n, field);
          const firstPath = childPath(itemPath, key);
          let val = trimYaml(rest.slice(colon + 1));
          locations.set(firstPath, row.n);
          const siblingIndent = row.indent + row.text.indexOf(rest);
          val = gatherFlow(val, row.n);
          obj[key] = val
            ? scalar(val, row.n, firstPath).value
            : pos < lines.length && lines[pos]!.indent > indent
              ? parseBlock(lines[pos]!.indent, firstPath, depth + 1).value
              : null;
          while (pos < lines.length && lines[pos]!.indent > indent) {
            const childIndent = lines[pos]!.indent;
            const child = lines[pos]!;
            if (childIndent !== siblingIndent)
              fail(
                child.n,
                field,
                "Unexpected indentation.",
                "Align sibling mapping entries.",
              );
            if (child.text === "-" || child.text.startsWith("- ")) break;
            const ci = findColon(child.text);
            if (ci < 0)
              fail(
                child.n,
                field,
                "Expected a mapping entry.",
                "Write key: value on this line.",
              );
            pos++;
            const ck = keyName(child.text.slice(0, ci), child.n, field);
            const path = childPath(itemPath, ck);
            if (Object.hasOwn(obj, ck))
              fail(
                child.n,
                path,
                "Duplicate mapping key.",
                "Keep only one value for this key.",
              );
            let cv = trimYaml(child.text.slice(ci + 1));
            locations.set(path, child.n);
            cv = gatherFlow(cv, child.n);
            obj[ck] = cv
              ? scalar(cv, child.n, path).value
              : pos < lines.length &&
                  (lines[pos]!.indent > childIndent ||
                    (lines[pos]!.indent === childIndent &&
                      (lines[pos]!.text === "-" ||
                        lines[pos]!.text.startsWith("- "))))
                ? parseBlock(lines[pos]!.indent, path, depth + 1).value
                : null;
          }
          out.push(obj);
        } else {
          const valueText = gatherFlow(rest, row.n);
          out.push(scalar(valueText, row.n, itemPath).value);
        }
      }
      return { value: out, line };
    }
    const out: Record<string, unknown> = {};
    const line = first.n;
    while (
      pos < lines.length &&
      lines[pos]!.indent === indent &&
      !(lines[pos]!.text === "-" || lines[pos]!.text.startsWith("- "))
    ) {
      const row = lines[pos++]!;
      const colon = findColon(row.text);
      if (colon < 1)
        fail(
          row.n,
          field,
          "Expected a mapping entry.",
          "Write key: value on this line.",
        );
      const key = keyName(row.text.slice(0, colon), row.n, field);
      const f = childPath(field, key);
      locations.set(field === "$" ? `$root:${key}` : f, row.n);
      if (Object.hasOwn(out, key))
        fail(
          row.n,
          f,
          "Duplicate mapping key.",
          "Keep only one value for this key.",
        );
      const rest = trimYaml(row.text.slice(colon + 1));
      if (rest) {
        const valueText = gatherFlow(rest, row.n);
        out[key] = scalar(valueText, row.n, f).value;
      } else if (pos < lines.length && lines[pos]!.indent > indent)
        out[key] = parseBlock(lines[pos]!.indent, f, depth + 1).value;
      else if (
        pos < lines.length &&
        lines[pos]!.indent === indent &&
        (lines[pos]!.text === "-" || lines[pos]!.text.startsWith("- "))
      )
        out[key] = parseBlock(indent, f, depth + 1).value;
      else out[key] = null;
    }
    return { value: out, line };
  };
  if (!lines.length) fail(1, "$", "Belt is empty.", "Provide a belt mapping.");
  const parsed = parseBlock(lines[0]!.indent, "$", 1);
  if (pos < lines.length)
    fail(
      lines[pos]!.n,
      "$",
      "Unexpected indentation or multiple documents.",
      "Use one consistently indented belt mapping.",
    );
  return parsed;
}

function checkJsonKeys(source: string): void {
  let i = 0;
  const lineAt = trackLines(source, 1);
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
    throw new Error("invalid JSON");
  };
  const value = (field: string, locationKey = field, line?: number): void => {
    ws();
    locations.set(locationKey, line ?? lineAt(i));
    if (source[i] === "{") {
      i++;
      ws();
      const keys = new Set<string>();
      while (source[i] !== "}") {
        if (source[i] !== '"') throw new Error("invalid JSON");
        const keyLine = lineAt(i);
        const key = readString();
        const child = childPath(field, key);
        if (keys.has(key))
          fail(
            keyLine,
            child,
            "Duplicate mapping key.",
            "Keep only one value for this key.",
          );
        keys.add(key);
        ws();
        if (source[i++] !== ":") throw new Error("invalid JSON");
        value(child, field === "$" ? `$root:${key}` : child, keyLine);
        ws();
        if (source[i] === ",") {
          i++;
          ws();
          continue;
        }
        break;
      }
      if (source[i++] !== "}") throw new Error("invalid JSON");
      return;
    }
    if (source[i] === "[") {
      i++;
      ws();
      let index = 0;
      while (source[i] !== "]") {
        value(`${field}[${index++}]`);
        ws();
        if (source[i] === ",") {
          i++;
          ws();
          continue;
        }
        break;
      }
      if (source[i++] !== "]") throw new Error("invalid JSON");
      return;
    }
    if (source[i] === '"') {
      readString();
      return;
    }
    const start = i;
    while (i < source.length && !/[\s,\]}]/.test(source[i]!)) i++;
    if (start === i) throw new Error("invalid JSON");
  };
  value("$");
  ws();
  if (i !== source.length) throw new Error("invalid JSON");
}

function forEachFlowSyntaxChar(
  s: string,
  visit: (c: string, index: number) => void,
): void {
  let quote = "";
  let escaped = false;
  let previous = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && s[i + 1] === "'") i++;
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
    if (!/[ \t\r\n]/.test(c)) previous = c;
    visit(c, i);
  }
}

function flowBalance(s: string): number {
  let n = 0;
  forEachFlowSyntaxChar(s, (c) => {
    if (c === "[" || c === "{") n++;
    else if (c === "]" || c === "}") n--;
  });
  return n;
}
function maxFlowDepth(s: string): number {
  let depth = 0;
  let maximum = 0;
  forEachFlowSyntaxChar(s, (c) => {
    if (c === "[" || c === "{") {
      depth++;
      maximum = Math.max(maximum, depth);
    } else if (c === "]" || c === "}") depth--;
  });
  return maximum;
}
function findColon(s: string): number {
  let d = 0;
  let found = -1;
  forEachFlowSyntaxChar(s, (c, i) => {
    if (found !== -1) return;
    if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") d--;
    else if (
      c === ":" &&
      d === 0 &&
      (i + 1 === s.length || /\s/.test(s[i + 1]!))
    )
      found = i;
  });
  return found;
}
function keyName(s: string, line: number, field: string): string {
  const v = scalar(trimYaml(s), line, field).value;
  if (typeof v !== "string" || v === "__proto__")
    fail(
      line,
      field,
      "Mapping keys must be safe strings.",
      "Use ordinary string keys other than __proto__.",
    );
  return v;
}

function validate(
  value: unknown,
  rule: any,
  field: string,
  line: number,
  mode: "local" | "portable",
  problems: BeltProblem[],
): void {
  line = fieldLocation(field, line);
  if (rule.$ref) {
    const target =
      rule.$ref === "#"
        ? schema
        : rule.$ref.startsWith("#/$defs/")
          ? schema.$defs[rule.$ref.slice(8)]
          : undefined;
    if (target) validate(value, target, field, line, mode, problems);
    return;
  }
  if (rule.allOf) {
    for (const r of rule.allOf) validate(value, r, field, line, mode, problems);
    return;
  }
  if (rule.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      problems.push({
        line,
        field,
        message: "Expected a mapping.",
        fix: "Provide an object with the required fields.",
      });
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj))
      if (!rule.properties || !Object.hasOwn(rule.properties, k))
        problems.push({
          line:
            field === "$"
              ? rootLocation(k, line)
              : location(childPath(field, k), line),
          field: field === "$" ? rootFieldName(k) : `${field}.${k}`,
          message: "Unknown field.",
          fix: "Remove this field or use a field in the belt format.",
        });
    for (const k of rule.required ?? [])
      if (!Object.hasOwn(obj, k))
        problems.push({
          line,
          field: field === "$" ? k : `${field}.${k}`,
          message: "Required field is missing.",
          fix: "Add this required field with a valid value.",
        });
    for (const [k, v] of Object.entries(obj))
      if (rule.properties && Object.hasOwn(rule.properties, k))
        validate(
          v,
          rule.properties[k],
          field === "$" ? k : `${field}.${k}`,
          line,
          mode,
          problems,
        );
    if (rule.not?.required?.every((k: string) => Object.hasOwn(obj, k)))
      problems.push({
        line,
        field,
        message: "Conflicting origins.",
        fix: "Keep exactly one origin field.",
      });
    if (
      mode === "portable" &&
      obj.kind === "tool" &&
      !Object.hasOwn(obj, "package") &&
      !Object.hasOwn(obj, "url")
    )
      problems.push({
        line,
        field,
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      });
    return;
  }
  if (rule.type === "array") {
    if (!Array.isArray(value)) {
      problems.push({
        line,
        field,
        message: "Expected a list.",
        fix: "Provide a YAML list or JSON array.",
      });
      return;
    }
    if (
      (rule.minItems && value.length < rule.minItems) ||
      (rule.maxItems && value.length > rule.maxItems)
    )
      problems.push({
        line,
        field,
        message: "List length is outside the allowed limit.",
        fix: `Use between ${rule.minItems ?? 0} and ${rule.maxItems} entries.`,
      });
    if (rule.uniqueItems) {
      const seen = new Map<string, { field: string; line: number }>();
      value.forEach((v, i) => {
        const key = canonical(v);
        const currentField = `${field}[${i}]`;
        const first = seen.get(key);
        if (first)
          problems.push({
            line: location(currentField, line),
            field: currentField,
            message: "Duplicate entry.",
            fix: `Keep the first entry at ${first.field} (line ${first.line}) and remove this duplicate.`,
          });
        else
          seen.set(key, {
            field: currentField,
            line: location(currentField, line),
          });
      });
    }
    value.forEach((v, i) =>
      validate(v, rule.items, `${field}[${i}]`, line, mode, problems),
    );
    return;
  }
  if (rule.const !== undefined && value !== rule.const)
    problems.push({
      line,
      field,
      message: "Value is not allowed.",
      fix: `Use ${JSON.stringify(rule.const)}.`,
    });
  if (rule.type === "string") {
    if (typeof value !== "string") {
      problems.push({
        line,
        field,
        message: "Expected text; this scalar resolves as another YAML type.",
        fix: "Quote this value to keep it as text.",
      });
      return;
    }
    if (
      (rule.minLength && [...value].length < rule.minLength) ||
      (rule.maxLength && [...value].length > rule.maxLength) ||
      (rule.pattern && !new RegExp(rule.pattern).test(value))
    )
      problems.push({
        line,
        field,
        message: "Text does not match the belt format or its limits.",
        fix: stringFix(field, rule, value),
      });
    if (rule.format === "uri") {
      try {
        new URL(value);
      } catch {
        problems.push({
          line,
          field,
          message: "URL cannot be parsed.",
          fix: "Use a valid HTTPS URL with a DNS host or bracketed IPv6 address.",
        });
      }
    }
  } else if (rule.type === "integer" && !Number.isInteger(value))
    problems.push({
      line,
      field,
      message: "Expected an integer.",
      fix: "Use the required integer value.",
    });
  if (rule.oneOf) {
    const kind =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>).kind
        : undefined;
    const branch = rule.oneOf.find((r: any) => {
      const target = r.$ref?.startsWith("#/$defs/")
        ? schema.$defs[r.$ref.slice(8)]
        : r;
      return (
        target?.properties?.kind?.const === kind && typeof kind === "string"
      );
    });
    if (branch) validate(value, branch, field, line, mode, problems);
    else
      problems.push({
        line: kind !== undefined ? location(`${field}.kind`, line) : line,
        field: kind !== undefined ? `${field}.kind` : field,
        message: "Item kind is unknown or invalid.",
        fix: "Use a valid skill or tool server item.",
      });
  }
}

export function readBelt(
  text: string,
  mode: "local" | "portable",
): ReadBeltResult {
  const problems: BeltProblem[] = [];
  let parsed: Located | undefined;
  try {
    if (new TextEncoder().encode(text).length > 256 * 1024)
      fail(
        1,
        "$",
        "Belt exceeds the maximum size.",
        "Keep the file at or below 256 KiB.",
      );
    const result = parseBeltSource(text);
    parsed = result;
    assertDataDepth(result.value, "$", 1, result.line);
    validate(result.value, schema, "$", result.line, mode, problems);
    const root = result.value as any;
    if (root && Array.isArray(root.items)) {
      const repos = new Map<string, { field: string; line: number }>();
      const servers = new Map<string, { field: string; line: number }>();
      const usableIdentity = (value: unknown): value is string =>
        typeof value === "string" && value.trim().length > 0;
      root.items.forEach((item: any, i: number) => {
        if (item?.kind === "skill") {
          if (usableIdentity(item.repo) && usableIdentity(item.path)) {
            const id = JSON.stringify([item.repo, item.path]);
            const field = `items[${i}]`;
            const first = repos.get(id);
            if (first)
              problems.push({
                line: location(field, result.line),
                field,
                message: "Skill repository and path are repeated.",
                fix: `Keep the first entry at ${first.field} (line ${first.line}) and remove this duplicate.`,
              });
            else
              repos.set(id, {
                field,
                line: location(field, result.line),
              });
          }
        }
        if (item?.kind === "tool") {
          if (usableIdentity(item.server)) {
            const field = `items[${i}].server`;
            const first = servers.get(item.server);
            if (first)
              problems.push({
                line: location(field, result.line),
                field,
                message: "Server name is repeated.",
                fix: `Keep the first server at ${first.field} (line ${first.line}) and give this server a unique name.`,
              });
            else
              servers.set(item.server, {
                field,
                line: location(field, result.line),
              });
          }
          const names = new Map<string, { field: string; line: number }>();
          if (Array.isArray(item.tools))
            item.tools.forEach((tool: any, j: number) => {
              if (
                !tool ||
                typeof tool !== "object" ||
                Array.isArray(tool) ||
                !usableIdentity(tool.name)
              )
                return;
              const field = `items[${i}].tools[${j}].name`;
              const first = names.get(tool.name);
              if (first)
                problems.push({
                  line: location(field, result.line),
                  field,
                  message: "Tool name is repeated on this server.",
                  fix: `Keep the first tool at ${first.field} (line ${first.line}) and give this tool a unique name.`,
                });
              else
                names.set(tool.name, {
                  field,
                  line: location(field, result.line),
                });
            });
        }
      });
    }
  } catch (e) {
    if (e && typeof e === "object" && "line" in e)
      problems.push(e as BeltProblem);
    else
      problems.push({
        line: 1,
        field: "$",
        message: "Belt text could not be parsed.",
        fix: "Use JSON or the supported YAML subset.",
      });
  }
  return problems.length || !parsed
    ? { ok: false, problems }
    : { ok: true, belt: parsed.value as Belt };
}

function assertDataDepth(
  value: unknown,
  field: string,
  depth: number,
  line: number,
): void {
  if (depth > 12)
    fail(
      line,
      field,
      "Maximum nesting depth exceeded.",
      "Reduce nesting to 12 levels or fewer.",
    );
  if (Array.isArray(value))
    value.forEach((entry, index) =>
      assertDataDepth(entry, `${field}[${index}]`, depth + 1, line),
    );
  else if (value && typeof value === "object")
    for (const [key, entry] of Object.entries(value))
      assertDataDepth(
        entry,
        field === "$" ? key : `${field}.${key}`,
        depth + 1,
        line,
      );
}

/** Run the reader's parse, size, and nesting stages without schema validation. */
export function ensureBeltSourceParseable(text: string): void {
  if (new TextEncoder().encode(text).length > 256 * 1024)
    fail(
      1,
      "$",
      "Belt exceeds the maximum size.",
      "Keep the file at or below 256 KiB.",
    );
  const result = parseBeltSource(text);
  assertDataDepth(result.value, "$", 1, result.line);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
