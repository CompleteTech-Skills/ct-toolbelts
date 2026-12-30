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
type Located = { value: unknown; line: number };
const schema = JSON.parse(
  readFileSync(new URL("./belt.schema.json", import.meta.url), "utf8"),
) as Record<string, any>;
let sourceLines: string[] = [];

function fail(
  line: number,
  field: string,
  message: string,
  fix: string,
): never {
  throw { line, field, message, fix } satisfies BeltProblem;
}

function stripComment(text: string): string {
  let quote = "";
  let escaped = false;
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
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "#" && depth === 0 && (i === 0 || /\s/.test(text[i - 1]!)))
      return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

function scalar(raw: string, line: number, field: string): Located {
  const s = raw.trim();
  if (!s) return { value: null, line };
  if (
    /^(?:[&*!]|<<\s*:|%|---(?:\s|$)|\.\.\.(?:\s|$))/.test(s) ||
    /(?:^|\s)[&*!][^\s,\]}]+/.test(s)
  )
    fail(
      line,
      field,
      "Unsupported YAML feature.",
      "Use plain JSON-compatible YAML without anchors, aliases, or tags.",
    );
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
      if (!s.endsWith("'")) throw new Error();
      return { value: s.slice(1, -1).replaceAll("''", "'"), line };
    } catch {
      fail(
        line,
        field,
        "Malformed quoted scalar.",
        "Close the quote and use valid YAML or JSON escapes.",
      );
    }
  }
  if (/[\[\]{}]/.test(s) || /(^|\s)[?:](?:\s|$)/.test(s))
    fail(
      line,
      field,
      "Complex keys or malformed flow syntax are not supported.",
      "Use simple string keys and valid flow syntax.",
    );
  if (/^(?:null|Null|NULL|~)$/.test(s)) return { value: null, line };
  if (/^(?:true|True|TRUE)$/.test(s)) return { value: true, line };
  if (/^(?:false|False|FALSE)$/.test(s)) return { value: false, line };
  if (/^[-+]?(?:0|[1-9][0-9]*)(?:_[0-9]+)*$/.test(s))
    return { value: Number(s.replaceAll("_", "")), line };
  if (/^[-+]?0x[0-9a-fA-F]+(?:_[0-9a-fA-F]+)*$/.test(s))
    return { value: Number.parseInt(s.replaceAll("_", ""), 16), line };
  if (/^[-+]?0o[0-7]+(?:_[0-7]+)*$/.test(s))
    return {
      value:
        Number.parseInt(s.replaceAll("_", "").replace(/^[-+]?0o/, ""), 8) *
        (s.startsWith("-") ? -1 : 1),
      line,
    };
  if (/^[-+]?0b[01]+(?:_[01]+)*$/.test(s))
    return {
      value:
        Number.parseInt(s.replaceAll("_", "").replace(/^[-+]?0b/, ""), 2) *
        (s.startsWith("-") ? -1 : 1),
      line,
    };
  if (
    /^[-+]?(?:(?:[0-9][0-9_]*\.[0-9_]*|\.[0-9][0-9_]*)(?:[eE][-+]?[0-9][0-9_]*)?|[0-9][0-9_]*[eE][-+]?[0-9][0-9_]*)$/.test(
      s,
    )
  )
    return { value: Number(s.replaceAll("_", "")), line };
  if (/^[-+]?\.(?:inf|Inf|INF|nan|NaN|NAN)$/.test(s))
    return { value: Number.NaN, line };
  return { value: s, line };
}

function flow(raw: string, line: number, field: string): Located {
  let i = 0;
  const ws = () => {
    while (/\s/.test(raw[i] ?? "") || raw[i] === ",") i++;
  };
  const value = (): unknown => {
    ws();
    const c = raw[i];
    if (c === "[") {
      i++;
      const a: unknown[] = [];
      ws();
      while (raw[i] !== "]") {
        if (i >= raw.length) throw 0;
        a.push(value());
        ws();
      }
      i++;
      return a;
    }
    if (c === "{") {
      i++;
      const o: Record<string, unknown> = {};
      ws();
      while (raw[i] !== "}") {
        const start = i;
        let k: unknown;
        if (raw[i] === '"' || raw[i] === "'") k = value();
        else {
          const ks = i;
          while (i < raw.length && raw[i] !== ":") i++;
          k = scalar(raw.slice(ks, i).trim(), line, field).value;
        }
        if (typeof k !== "string" || k === "__proto__")
          fail(
            line,
            field,
            "Mapping keys must be safe strings.",
            "Use ordinary string keys other than __proto__.",
          );
        ws();
        if (raw[i++] !== ":") throw 0;
        const v = value();
        if (Object.hasOwn(o, k))
          fail(
            line,
            `${field}.${k}`,
            "Duplicate mapping key.",
            "Keep only one value for this key.",
          );
        o[k] = v;
        ws();
        if (i === start || i >= raw.length) throw 0;
      }
      i++;
      return o;
    }
    const start = i;
    if (c === '"') {
      i++;
      let escaped = false;
      while (i < raw.length) {
        const ch = raw[i++]!;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') break;
      }
      return JSON.parse(raw.slice(start, i));
    }
    if (c === "'") {
      i++;
      while (i < raw.length) {
        if (raw[i++] === "'" && raw[i] !== "'") break;
        if (raw[i - 1] === "'" && raw[i] === "'") i++;
      }
      return raw.slice(start + 1, i - 1).replaceAll("''", "'");
    }
    while (i < raw.length && !/[\s,\]}]/.test(raw[i]!)) i++;
    if (i === start) throw 0;
    return scalar(raw.slice(start, i), line, field).value;
  };
  try {
    const result = value();
    ws();
    if (i !== raw.length) throw 0;
    return { value: result, line };
  } catch (e) {
    if (typeof e === "object" && e && "line" in e) throw e;
    fail(
      line,
      field,
      "Malformed flow collection.",
      "Close every collection and separate entries with commas.",
    );
  }
}

function parse(text: string): Located {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  try {
    checkJsonKeys(source);
    return { value: JSON.parse(source), line: 1 };
  } catch (error) {
    if (error && typeof error === "object" && "line" in error) throw error;
    /* YAML subset below */
  }
  const lines: Line[] = [];
  source.split("\n").forEach((raw, index) => {
    if (/\t/.test(raw.match(/^\s*/)?.[0] ?? ""))
      fail(
        index + 1,
        "$",
        "Tab indentation is not supported.",
        "Indent with spaces only.",
      );
    const clean = stripComment(raw);
    if (!clean.trim()) return;
    const indent = clean.length - clean.trimStart().length;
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
        const rest = row.text.slice(1).trimStart();
        if (!rest) {
          if (pos < lines.length && lines[pos]!.indent > indent)
            out.push(
              parseBlock(
                lines[pos]!.indent,
                `${field}[${out.length}]`,
                depth + 1,
              ).value,
            );
          else out.push(null);
          continue;
        }
        const colon = findColon(rest);
        if (colon >= 0 && !rest.startsWith("[") && !rest.startsWith("{")) {
          const obj: Record<string, unknown> = {};
          const key = keyName(rest.slice(0, colon), row.n, field);
          let val = rest.slice(colon + 1).trim();
          if (val.startsWith("[") || val.startsWith("{")) {
            let balance = flowBalance(val);
            while (balance > 0 && pos < lines.length) {
              val += ` ${lines[pos]!.text}`;
              balance += flowBalance(lines[pos]!.text);
              pos++;
            }
          }
          obj[key] = val
            ? scalar(val, row.n, `${field}[${out.length}].${key}`).value
            : pos < lines.length && lines[pos]!.indent > indent
              ? parseBlock(
                  lines[pos]!.indent,
                  `${field}[${out.length}].${key}`,
                  depth + 1,
                ).value
              : null;
          if (pos < lines.length && lines[pos]!.indent > indent && !val) {
            /* nested block consumed */
          }
          while (pos < lines.length && lines[pos]!.indent > indent) {
            const childIndent = lines[pos]!.indent;
            const child = lines[pos]!;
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
            if (Object.hasOwn(obj, ck))
              fail(
                child.n,
                `${field}[${out.length}].${ck}`,
                "Duplicate mapping key.",
                "Keep only one value for this key.",
              );
            const cv = child.text.slice(ci + 1).trim();
            obj[ck] = cv
              ? scalar(cv, child.n, `${field}[${out.length}].${ck}`).value
              : pos < lines.length && lines[pos]!.indent > childIndent
                ? parseBlock(
                    lines[pos]!.indent,
                    `${field}[${out.length}].${ck}`,
                    depth + 1,
                  ).value
                : null;
          }
          out.push(obj);
        } else {
          let valueText = rest;
          if (rest.startsWith("[") || rest.startsWith("{")) {
            let balance = flowBalance(rest);
            while (balance > 0 && pos < lines.length) {
              valueText += ` ${lines[pos]!.text}`;
              balance += flowBalance(lines[pos]!.text);
              pos++;
            }
          }
          out.push(scalar(valueText, row.n, `${field}[${out.length}]`).value);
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
      const f = field === "$" ? key : `${field}.${key}`;
      if (Object.hasOwn(out, key))
        fail(
          row.n,
          f,
          "Duplicate mapping key.",
          "Keep only one value for this key.",
        );
      const rest = row.text.slice(colon + 1).trim();
      if (rest) {
        let valueText = rest;
        if (rest.startsWith("[") || rest.startsWith("{")) {
          let balance = flowBalance(rest);
          while (balance > 0 && pos < lines.length) {
            valueText += ` ${lines[pos]!.text}`;
            balance += flowBalance(lines[pos]!.text);
            pos++;
          }
          if (balance > 0)
            fail(
              row.n,
              f,
              "Malformed flow collection.",
              "Close every collection and separate entries with commas.",
            );
        }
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
  const value = (field: string): void => {
    ws();
    if (source[i] === "{") {
      i++;
      ws();
      const keys = new Set<string>();
      while (source[i] !== "}") {
        if (source[i] !== '"') throw new Error("invalid JSON");
        const keyLine = source.slice(0, i).split("\n").length;
        const key = readString();
        if (keys.has(key))
          fail(
            keyLine,
            field === "$" ? key : `${field}.${key}`,
            "Duplicate mapping key.",
            "Keep only one value for this key.",
          );
        keys.add(key);
        ws();
        if (source[i++] !== ":") throw new Error("invalid JSON");
        value(field === "$" ? key : `${field}.${key}`);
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

function flowBalance(s: string): number {
  let q = "";
  let esc = false;
  let n = 0;
  for (const c of s) {
    if (q === '"') {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') q = "";
    } else if (q === "'") {
      if (c === "'") q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") n++;
    else if (c === "]" || c === "}") n--;
  }
  return n;
}
function maxFlowDepth(s: string): number {
  let quote = "";
  let escaped = false;
  let depth = 0;
  let maximum = 0;
  for (const c of s) {
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
    } else if (quote === "'") {
      if (c === "'") quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") {
      depth++;
      maximum = Math.max(maximum, depth);
    } else if (c === "]" || c === "}") depth--;
  }
  return maximum;
}
function findColon(s: string): number {
  let q = "";
  let esc = false;
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q === '"') {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') q = "";
    } else if (q === "'") {
      if (c === "'") q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") d--;
    else if (
      c === ":" &&
      d === 0 &&
      (i + 1 === s.length || /\s/.test(s[i + 1]!))
    )
      return i;
  }
  return -1;
}
function keyName(s: string, line: number, field: string): string {
  const v = scalar(s.trim(), line, field).value;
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
      if (!rule.properties?.[k])
        problems.push({
          line: locateKey(k, line),
          field: field === "$" ? k : `${field}.${k}`,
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
      if (rule.properties?.[k])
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
      (rule.minLength && value.length < rule.minLength) ||
      (rule.maxLength && value.length > rule.maxLength) ||
      (rule.pattern && !new RegExp(rule.pattern).test(value))
    )
      problems.push({
        line,
        field,
        message: "Text does not match the belt format or its limits.",
        fix: "Use a value matching the documented format and limits.",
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
    const matched = rule.oneOf.filter((r: any) => {
      const tmp: BeltProblem[] = [];
      validate(value, r, field, line, mode, tmp);
      return tmp.length === 0;
    });
    if (matched.length !== 1)
      problems.push({
        line,
        field,
        message: "Item kind is unknown or invalid.",
        fix: "Use a valid skill or tool server item.",
      });
    else validate(value, matched[0], field, line, mode, problems);
  }
  if (rule.uniqueItems && Array.isArray(value)) {
    const seen = new Set<string>();
    value.forEach((v, i) => {
      const key = JSON.stringify(v);
      if (seen.has(key))
        problems.push({
          line,
          field: `${field}[${i}]`,
          message: "Duplicate entry.",
          fix: "Keep each entry only once.",
        });
      seen.add(key);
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
    const result = parse(text);
    parsed = result;
    assertDataDepth(result.value, "$", 1, result.line);
    sourceLines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
    validate(result.value, schema, "$", result.line, mode, problems);
    const root = result.value as any;
    if (root && Array.isArray(root.items)) {
      const repos = new Set<string>();
      const servers = new Set<string>();
      root.items.forEach((item: any, i: number) => {
        if (item?.kind === "skill") {
          const id = `${item.repo}\0${item.path}`;
          if (repos.has(id))
            problems.push({
              line: result.line,
              field: `items[${i}]`,
              message: "Skill repository and path are repeated.",
              fix: "Keep one entry for each repository path.",
            });
          repos.add(id);
        }
        if (item?.kind === "tool") {
          if (servers.has(item.server))
            problems.push({
              line: result.line,
              field: `items[${i}].server`,
              message: "Server name is repeated.",
              fix: "Give each server a unique name.",
            });
          servers.add(item.server);
          const names = new Set<string>();
          item.tools?.forEach((tool: any, j: number) => {
            if (names.has(tool.name))
              problems.push({
                line: result.line,
                field: `items[${i}].tools[${j}].name`,
                message: "Tool name is repeated on this server.",
                fix: "Give tools on one server unique names.",
              });
            names.add(tool.name);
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

function locateKey(key: string, fallback: number): number {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const index = sourceLines.findIndex((line) =>
    new RegExp(`(?:^|\\s)(?:${escaped}|"${escaped}"|'${escaped}')\\s*:`).test(
      line,
    ),
  );
  return index < 0 ? fallback : index + 1;
}
