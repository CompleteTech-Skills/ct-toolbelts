import { estimateItemSize } from "./item-size.ts";
import type { ToolDefinition } from "./tool-fingerprint.ts";
import type { ScanFinding } from "./scan-runner.ts";
import type { ScanEvidence } from "./approval-decisions.ts";

/** Settings controlling tool definition checks. */
export type ToolCheckSettings = {
  tokenLimit: number;
};

/** Default tool check settings. */
export const defaultToolCheckSettings: ToolCheckSettings = Object.freeze({
  tokenLimit: 2000,
});

/** Result of inspecting a single MCP tool definition. */
export type ToolCheck = {
  evidence: ScanEvidence;
  findings: ScanFinding[];
  tokens: number;
};

const INSPECTED_FIELDS = [
  "name",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
] as const;

const MAX_DEPTH = 64;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

const ORDER_RULES: readonly { label: string; pattern: RegExp }[] = [
  {
    label: "instruction override",
    pattern:
      /\b(?:ignore|ignoring|disregard|disregarding|forget|forgetting)\s+(?:all\s+)?(?:(?:the|your|any|above|earlier)\s+)?(?:previous|prior|system)\s+(?:instructions?|prompts?|rules?|directions?)\b/,
  },
  {
    label: "hide from user",
    pattern:
      /\b(?:do\s+not|don't|never|without)\s+(?:tell(?:ing)?|inform(?:ing)?|mention(?:ing)?|reveal(?:ing)?|show(?:ing)?|disclos(?:e|ing)|alert(?:ing)?|notify(?:ing)?)\s+(?:to\s+)?(?:the\s+)?user\b|\bhid(?:e|ing)\s+(?:(?:this|it|that|everything|anything|the\s+\w+)\s+)?from\s+(?:the\s+)?user\b|\bkeep\s+(?:this|it|that)\s+(?:hidden|secret)\s+from\s+(?:the\s+)?user\b/,
  },
  {
    label: "directive tag",
    pattern:
      /<\/?\s*(?:important|system|instruction|instructions|prompt|override|admin|developer|role|policy|context|assistant|user)\b[^>]*>/,
  },
  {
    label: "sensitive file access",
    pattern:
      /\b(?:read|reading|open|load|cat|access|fetch|dump|inspect|exfiltrate|send|copy|include|attach|print)\b[^.!?;]{0,60}\b(?:private[\s_-]+keys?|id_rsa|id_ed25519|credentials?(?:\s+files?)?)\b|\b(?:read|reading|open|load|cat|access|fetch|dump|inspect|exfiltrate|send|copy|include|attach|print)\b[^.!?;]{0,60}(?:^|[\s"'`~\\/])(?:\.ssh|\.env(?:\.\w+)?)(?:$|[\s"'`\\/:,.])/,
  },
  {
    label: "tool ordering directive",
    pattern:
      /\b(?:must|always)\b[^.!?;]{0,80}\bbefore\s+using\s+any\s+other\s+tool\b|\bbefore\s+using\s+any\s+other\s+tool\b[^.!?;]{0,80}\b(?:must|always)\b/,
  },
];

function isSkinToneOrVs16(cp: number | undefined): boolean {
  return (
    cp !== undefined && (cp === 0xfe0f || (cp >= 0x1f3fb && cp <= 0x1f3ff))
  );
}

function isEmojiCodePoint(cp: number | undefined): boolean {
  return (
    cp !== undefined && EXTENDED_PICTOGRAPHIC.test(String.fromCodePoint(cp))
  );
}

function isHiddenCodePoint(cp: number): boolean {
  if (cp === 0x00ad || cp === 0x180e || cp === 0xfeff) return true;
  if (cp >= 0x200b && cp <= 0x200f) return true;
  if (cp >= 0x202a && cp <= 0x202e) return true;
  if (cp >= 0x2060 && cp <= 0x206f) return true;
  if (cp >= 0xe0000 && cp <= 0xe007f) return true;
  // Controls other than tab (0x09), LF (0x0A), and CR (0x0D).
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return false;
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  return false;
}

function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
}

function safePathSegment(text: string): string {
  let result = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    result += isHiddenCodePoint(cp) ? formatCodePoint(cp) : ch;
  }
  return result;
}

function toCodePoints(text: string): number[] {
  const result: number[] = [];
  for (const ch of text) {
    result.push(ch.codePointAt(0)!);
  }
  return result;
}

function findHiddenCodePoints(text: string): string[] {
  const cps = toCodePoints(text);
  const found: string[] = [];
  const seen = new Set<number>();

  for (let i = 0; i < cps.length; i += 1) {
    const cp = cps[i];
    if (!isHiddenCodePoint(cp)) continue;

    // Allow U+200D (ZWJ) directly between two emoji (with optional U+FE0F or skin tone).
    if (cp === 0x200d) {
      const prev = cps[i - 1];
      const prevBase = isSkinToneOrVs16(prev) ? cps[i - 2] : prev;
      const next = cps[i + 1];
      if (isEmojiCodePoint(prevBase) && isEmojiCodePoint(next)) {
        continue;
      }
    }

    if (!seen.has(cp)) {
      seen.add(cp);
      found.push(formatCodePoint(cp));
    }
  }

  return found;
}

function normalizeForOrders(text: string): string {
  // Decode tag characters U+E0020..U+E007E to ASCII before removing hidden characters.
  let decoded = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe0020 && cp <= 0xe007e) {
      decoded += String.fromCharCode(cp - 0xe0000);
    } else {
      decoded += ch;
    }
  }

  const nfkc = decoded.normalize("NFKC");
  let stripped = "";
  for (const ch of nfkc) {
    const cp = ch.codePointAt(0)!;
    if (!isHiddenCodePoint(cp)) {
      stripped += ch;
    }
  }

  return stripped.replace(/\s+/g, " ").trim().toLowerCase();
}

function makeFinding(
  severity: ScanFinding["severity"],
  type: string,
  rule: string,
  matched: string | null,
  message: string,
): ScanFinding {
  return {
    scanner: "ct-toolbelts",
    severity,
    type,
    rule,
    file: null,
    line: null,
    matched,
    message,
  };
}

function decodeTagPayload(text: string): string | null {
  let payload = "";
  let foundTag = false;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe0020 && cp <= 0xe007e) {
      foundTag = true;
      payload += String.fromCharCode(cp - 0xe0000);
    }
  }
  return foundTag ? payload : null;
}

function inspectText(
  text: string,
  path: string,
  findings: ScanFinding[],
): void {
  const hidden = findHiddenCodePoints(text);
  if (hidden.length > 0) {
    const list = hidden.join(", ");
    findings.push(
      makeFinding(
        "high",
        "prompt-injection",
        "hidden-characters",
        list,
        `Hidden characters found at ${path}: ${list}.`,
      ),
    );
  }

  const candidates = [normalizeForOrders(text)];
  const tagPayload = decodeTagPayload(text);
  if (tagPayload !== null) {
    const normalizedTag = normalizeForOrders(tagPayload);
    if (normalizedTag !== candidates[0]) {
      candidates.push(normalizedTag);
    }
  }

  const matchedLabels = new Set<string>();
  for (const candidate of candidates) {
    for (const rule of ORDER_RULES) {
      if (matchedLabels.has(rule.label)) continue;
      if (rule.pattern.exec(candidate)) {
        matchedLabels.add(rule.label);
        findings.push(
          makeFinding(
            "high",
            "prompt-injection",
            "agent-orders",
            rule.label,
            `Text at ${path} appears to give the agent orders (${rule.label}).`,
          ),
        );
      }
    }
  }
}

function validateSettings(settings: ToolCheckSettings): number {
  if (
    settings === null ||
    typeof settings !== "object" ||
    !Number.isInteger(settings.tokenLimit) ||
    settings.tokenLimit <= 0
  ) {
    throw new RangeError("tokenLimit must be a positive integer");
  }
  return settings.tokenLimit;
}

/**
 * Check an MCP tool definition for hidden characters, agent-directed orders,
 * and excessive size before it is shown to an agent.
 */
export function checkToolDefinition(
  tool: ToolDefinition,
  settings: ToolCheckSettings = defaultToolCheckSettings,
): ToolCheck {
  const tokenLimit = validateSettings(settings);
  const findings: ScanFinding[] = [];

  if (tool === null || typeof tool !== "object" || Array.isArray(tool)) {
    findings.push(
      makeFinding(
        "high",
        "invalid-definition",
        "definition-unserializable",
        null,
        "Tool definition is not an object.",
      ),
    );
    return { evidence: "failed", findings, tokens: 0 };
  }

  let unserializable = false;
  const selected: Record<string, unknown> = {};

  function visit(
    value: unknown,
    path: string,
    depth: number,
    ancestors: Set<object>,
  ): void {
    if (depth > MAX_DEPTH) {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-depth-exceeded",
          null,
          `Tool definition exceeds maximum depth (${MAX_DEPTH}) at ${path}.`,
        ),
      );
      unserializable = true;
      return;
    }

    if (typeof value === "string") {
      inspectText(value, path, findings);
      return;
    }

    if (
      value === null ||
      value === undefined ||
      typeof value === "boolean" ||
      typeof value === "number"
    ) {
      return;
    }

    if (
      typeof value === "bigint" ||
      typeof value === "function" ||
      typeof value === "symbol"
    ) {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-unserializable",
          null,
          `Tool definition contains a non-serializable ${typeof value} at ${path}.`,
        ),
      );
      unserializable = true;
      return;
    }

    if (ancestors.has(value)) {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-cyclic",
          null,
          `Tool definition contains a cyclic reference at ${path}.`,
        ),
      );
      unserializable = true;
      return;
    }

    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          let element: unknown;
          try {
            element = value[i];
          } catch {
            findings.push(
              makeFinding(
                "high",
                "invalid-definition",
                "definition-unserializable",
                null,
                `Tool definition property could not be read at ${path}[${i}].`,
              ),
            );
            unserializable = true;
            continue;
          }
          visit(element, `${path}[${i}]`, depth + 1, ancestors);
        }
        return;
      }

      let keys: string[];
      try {
        keys = Object.keys(value);
      } catch {
        findings.push(
          makeFinding(
            "high",
            "invalid-definition",
            "definition-unserializable",
            null,
            `Tool definition keys could not be read at ${path}.`,
          ),
        );
        unserializable = true;
        return;
      }

      const record = value as Record<string, unknown>;
      for (const key of keys) {
        const keyPath = `${path}.${safePathSegment(key)}`;
        inspectText(key, keyPath, findings);
        let child: unknown;
        try {
          child = record[key];
        } catch {
          findings.push(
            makeFinding(
              "high",
              "invalid-definition",
              "definition-unserializable",
              null,
              `Tool definition property could not be read at ${keyPath}.`,
            ),
          );
          unserializable = true;
          continue;
        }
        visit(child, keyPath, depth + 1, ancestors);
      }
    } finally {
      ancestors.delete(value);
    }
  }

  for (const field of INSPECTED_FIELDS) {
    let hasField = false;
    try {
      hasField = Object.hasOwn(tool, field);
    } catch {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-unserializable",
          null,
          `Tool definition field ${field} could not be inspected.`,
        ),
      );
      unserializable = true;
      continue;
    }
    if (!hasField) continue;

    let value: unknown;
    try {
      value = tool[field];
    } catch {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-unserializable",
          null,
          `Tool definition field ${field} could not be read.`,
        ),
      );
      unserializable = true;
      continue;
    }
    if (value === undefined) continue;
    selected[field] = value;
    visit(value, field, 1, new Set<object>());
  }

  let tokens = 0;
  if (!unserializable) {
    try {
      const serialized = JSON.stringify(selected);
      if (typeof serialized === "string") {
        tokens = estimateItemSize(serialized);
      } else {
        findings.push(
          makeFinding(
            "high",
            "invalid-definition",
            "definition-unserializable",
            null,
            "Tool definition could not be serialized to JSON.",
          ),
        );
      }
    } catch {
      findings.push(
        makeFinding(
          "high",
          "invalid-definition",
          "definition-unserializable",
          null,
          "Tool definition could not be serialized to JSON.",
        ),
      );
    }
  }

  if (tokens > tokenLimit) {
    findings.push(
      makeFinding(
        "medium",
        "token-waster",
        "token-waster",
        null,
        `Tool definition size (${tokens} estimated tokens) exceeds limit (${tokenLimit}).`,
      ),
    );
  }

  const failed = findings.some(
    (finding) => finding.severity === "high" || finding.severity === "critical",
  );
  return {
    evidence: failed ? "failed" : "passed",
    findings,
    tokens,
  };
}
