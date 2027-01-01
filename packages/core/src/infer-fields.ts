import type { Category, IndexEntry, Task } from "./index-entry.ts";

type LabelledEntry = {
  entry: IndexEntry;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};
type FieldAccuracy = {
  correct: number;
  wrong: number;
  leftEmpty: number;
  unlabelled: number;
};

const categoryWords: Readonly<
  Record<Exclude<Category, "other">, readonly string[]>
> = {
  "software-development": [
    "code",
    "coding",
    "program",
    "programming",
    "software",
    "develop",
    "development",
    "web",
    "app",
    "application",
    "api",
    "database",
    "frontend",
    "backend",
    "javascript",
    "typescript",
    "python",
    "refactor",
    "scaffold",
    "debug",
  ],
  "testing-and-quality": [
    "test",
    "testing",
    "quality",
    "validate",
    "validation",
    "lint",
    "benchmark",
    "coverage",
    "assert",
    "verify",
    "verification",
    "regression",
  ],
  security: [
    "security",
    "secure",
    "vulnerability",
    "vulnerabilities",
    "threat",
    "malware",
    "audit",
    "attack",
    "credential",
    "secret",
    "permission",
    "encryption",
  ],
  infrastructure: [
    "infrastructure",
    "server",
    "servers",
    "cloud",
    "network",
    "deploy",
    "deployment",
    "provision",
    "container",
    "kubernetes",
    "terraform",
    "monitor",
    "hosting",
    "compute",
  ],
  "data-and-analysis": [
    "data",
    "dataset",
    "datasets",
    "csv",
    "analytics",
    "analyze",
    "analysis",
    "statistics",
    "statistical",
    "reporting",
    "visualization",
    "query",
    "metrics",
  ],
  "documents-and-files": [
    "document",
    "documents",
    "file",
    "files",
    "pdf",
    "spreadsheet",
    "folder",
    "folders",
    "archive",
    "text",
    "markdown",
    "convert",
    "extract",
    "organize",
  ],
  "design-and-media": [
    "design",
    "image",
    "images",
    "photo",
    "video",
    "audio",
    "music",
    "graphic",
    "graphics",
    "illustration",
    "animation",
    "resize",
    "render",
    "edit",
  ],
  "writing-and-content": [
    "write",
    "writing",
    "content",
    "copy",
    "prose",
    "文章",
    "blog",
    "article",
    "announcement",
    "edit",
    "draft",
    "story",
    "documentation",
  ],
  "research-and-search": [
    "research",
    "search",
    "find",
    "discover",
    "gather",
    "papers",
    "sources",
    "browse",
    "lookup",
    "literature",
    "investigate",
  ],
  communication: [
    "email",
    "message",
    "messages",
    "chat",
    "reply",
    "customer",
    "meeting",
    "conversation",
    "communicate",
    "translate",
    "schedule",
    "calendar",
  ],
  "business-and-finance": [
    "business",
    "finance",
    "financial",
    "expense",
    "invoice",
    "budget",
    "accounting",
    "sales",
    "revenue",
    "market",
    "crm",
    "payroll",
    "forecast",
  ],
};

const verbForms: Readonly<Record<string, string>> = {
  analyze: "analyze",
  analyzes: "analyze",
  analyzed: "analyze",
  analyzing: "analyze",
  audit: "audit",
  audits: "audit",
  audited: "audit",
  auditing: "audit",
  build: "build",
  builds: "build",
  built: "build",
  building: "build",
  calculate: "calculate",
  calculates: "calculate",
  calculated: "calculate",
  calculating: "calculate",
  check: "check",
  checks: "check",
  checked: "check",
  checking: "check",
  compare: "compare",
  compares: "compare",
  compared: "compare",
  comparing: "compare",
  convert: "convert",
  converts: "convert",
  converted: "convert",
  converting: "convert",
  create: "create",
  creates: "create",
  created: "create",
  creating: "create",
  draft: "draft",
  drafts: "draft",
  drafted: "draft",
  drafting: "draft",
  edit: "edit",
  edits: "edit",
  edited: "edit",
  editing: "edit",
  extract: "extract",
  extracts: "extract",
  extracted: "extract",
  extracting: "extract",
  find: "find",
  finds: "find",
  found: "find",
  finding: "find",
  generate: "generate",
  generates: "generate",
  generated: "generate",
  generating: "generate",
  manage: "manage",
  manages: "manage",
  managed: "manage",
  managing: "manage",
  monitor: "monitor",
  monitors: "monitor",
  monitored: "monitor",
  monitoring: "monitor",
  organize: "organize",
  organizes: "organize",
  organized: "organize",
  organizing: "organize",
  plan: "plan",
  plans: "plan",
  planned: "plan",
  planning: "plan",
  search: "search",
  searches: "search",
  searched: "search",
  searching: "search",
  scan: "scan",
  scans: "scan",
  scanned: "scan",
  scanning: "scan",
  summarize: "summarize",
  summarizes: "summarize",
  summarized: "summarize",
  summarizing: "summarize",
  write: "write",
  writes: "write",
  wrote: "write",
  writing: "write",
};

const genericWords = new Set(["skill", "agent", "tool", "helper", "ai"]);
const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

function inferCategory(entry: IndexEntry): Category | undefined {
  const nameWords = new Set(
    words(entry.name).filter((word) => !genericWords.has(word)),
  );
  const labelWords = new Set(
    [...(entry.sourceTags ?? []), ...(entry.sourceCategories ?? [])]
      .flatMap(words)
      .filter((word) => !genericWords.has(word)),
  );
  const descriptionWords = new Set(
    words(entry.description ?? "").filter((word) => !genericWords.has(word)),
  );
  const scores = Object.entries(categoryWords)
    .map(([category, terms]) => {
      const score = unique(terms).reduce(
        (sum, term) =>
          sum +
          (nameWords.has(term) || labelWords.has(term)
            ? 2
            : descriptionWords.has(term)
              ? 1
              : 0),
        0,
      );
      return { category: category as Exclude<Category, "other">, score };
    })
    .sort((a, b) => b.score - a.score);
  const winner = scores[0];
  if (!winner || winner.score < 2 || winner.score - (scores[1]?.score ?? 0) < 2)
    return "other";
  return winner.category;
}

const releaseHistoryHeadingPattern =
  /^(?:changelog|change\s+log|release\s+notes|release\s+history|version\s+history|revision\s+history|what['’]?s\s+new|recent\s+changes|history|changes)$/iu;
const capabilitiesHeadingPattern =
  /^(?:capabilities|current\s+capabilities|core\s+capabilities|key\s+capabilities|features|key\s+features|core\s+features|tasks|supported\s+tasks|what\s+it\s+does|overview|summary)$/iu;
const versionSubheadingPattern =
  /^(?:v?\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?|unreleased|\d{4}-\d{2}-\d{2})(?:\s*[-–—:(].*)?$/iu;
const inlineReleaseHistoryPattern =
  /(?:^|[.!?]\s+)(?:changelog|change\s+log|release\s+notes|release\s+history|version\s+history|revision\s+history)\s*:/iu;
const bulletPrefixPattern = /^\s*(?:[-*+]|\u2022)\s+/u;

function parseSectionHeading(
  line: string,
): { level?: number; text: string } | undefined {
  const atx = /^\s*(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
  if (atx) {
    const raw = (atx[2] ?? "")
      .replace(/^\*\*(.+)\*\*$/u, "$1")
      .replace(/^__(.+)__$/u, "$1")
      .replace(/:\s*$/u, "")
      .trim();
    return { level: (atx[1] ?? "").length, text: raw };
  }
  const bold = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$/u.exec(line);
  if (bold) {
    return { text: (bold[1] ?? "").replace(/:\s*$/u, "").trim() };
  }
  const label = /^\s*([A-Za-z][A-Za-z\s'’-]+?)\s*:\s*$/u.exec(line);
  if (label) {
    return { text: (label[1] ?? "").trim() };
  }
  return undefined;
}

function stripReleaseHistorySections(description: string): string {
  const lines = description.split(/\r?\n/u);
  let changed = false;
  let inReleaseHistory = false;
  let historyHeadingLevel: number | undefined;
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const heading = parseSectionHeading(line);

    if (heading && releaseHistoryHeadingPattern.test(heading.text)) {
      changed = true;
      inReleaseHistory = true;
      historyHeadingLevel = heading.level;
      continue;
    }

    if (inReleaseHistory) {
      if (heading && capabilitiesHeadingPattern.test(heading.text)) {
        inReleaseHistory = false;
        historyHeadingLevel = undefined;
        continue;
      }
      if (
        heading &&
        heading.level !== undefined &&
        (historyHeadingLevel === undefined ||
          heading.level <= historyHeadingLevel) &&
        !versionSubheadingPattern.test(heading.text)
      ) {
        inReleaseHistory = false;
        historyHeadingLevel = undefined;
      } else {
        continue;
      }
    }

    if (heading && capabilitiesHeadingPattern.test(heading.text)) {
      changed = true;
      continue;
    }

    if (heading && heading.level !== undefined) {
      changed = true;
      continue;
    }

    const inlineMatch = inlineReleaseHistoryPattern.exec(line);
    if (inlineMatch) {
      changed = true;
      inReleaseHistory = true;
      historyHeadingLevel = undefined;
      const before = line.slice(0, inlineMatch.index);
      const punct = /^[.!?]/u.exec(inlineMatch[0]);
      const prefix = (before + (punct ? punct[0] : "")).trim();
      if (prefix) kept.push(prefix);
      continue;
    }

    if (trimmed) {
      kept.push(line);
    } else if (kept.length > 0 && kept[kept.length - 1] !== "") {
      kept.push("");
    }
  }

  if (!changed) return description;

  return kept
    .map((line) => {
      if (!line) return "";
      if (bulletPrefixPattern.test(line)) {
        const cleaned = line.replace(bulletPrefixPattern, "").trim();
        if (!cleaned) return "";
        return /[.!?]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
      }
      return line.trim();
    })
    .filter(Boolean)
    .join("\n");
}

function splitTaskSentences(description: string): string[] {
  const source = stripReleaseHistorySections(description);
  const sentences: string[] = [];
  let current = "";
  let depth = 0;
  let unbalanced = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "(") {
      if (depth === 0) current += " ";
      depth++;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) {
        depth--;
        if (depth === 0) current += " ";
      } else {
        unbalanced = true;
      }
      continue;
    }
    if (depth > 0) continue;

    if (ch === "." || ch === "!" || ch === "?") {
      let end = i;
      while (
        end + 1 < source.length &&
        (source[end + 1] === "." ||
          source[end + 1] === "!" ||
          source[end + 1] === "?")
      ) {
        end++;
      }
      const next = source[end + 1];
      if (next === undefined || /\s/u.test(next)) {
        if (!unbalanced) {
          const cleaned = current.replace(/\s+/gu, " ").trim();
          if (cleaned) sentences.push(cleaned);
        }
        current = "";
        unbalanced = false;
        i = end;
        continue;
      }
      current += source.slice(i, end + 1);
      i = end;
      continue;
    }

    current += ch;
  }

  if (depth === 0 && !unbalanced) {
    const cleaned = current.replace(/\s+/gu, " ").trim();
    if (cleaned) sentences.push(cleaned);
  }
  return sentences;
}

function inferTasks(description: string | undefined): Task[] | undefined {
  if (!description) return undefined;
  const tasks: Task[] = [];
  for (const sentence of splitTaskSentences(description)) {
    const clauses = sentence.split(/\b(?:while|whereas|but)\b/iu);
    const listingSubject =
      /(?:^\s*|,\s*)(?:(?:this|the)\s+(?:tool|listing)|it)\s+(?:(?:can|does|will|may|should)\s+)?/iu;
    const listingClauses = clauses
      .map((clause) => ({ clause, subject: listingSubject.exec(clause) }))
      .filter(({ subject }) => subject !== null);
    const hasComparisonMarker =
      /\b(?:unlike|whereas|compared\s+(?:with|to))\b/iu.test(sentence) ||
      (clauses.length > 1 &&
        /\bwhile\s+(?:(?:this|the)\s+(?:tool|listing))\b/iu.test(sentence));
    const comparisonCandidates = listingClauses.map(({ clause, subject }) =>
      clause.slice((subject?.index ?? 0) + (subject?.[0].length ?? 0)),
    );
    const candidates =
      hasComparisonMarker && listingClauses.length
        ? comparisonCandidates
        : clauses.slice(0, 1);
    let foundComparisonTask = false;
    const addCandidate = (candidate: string): boolean => {
      const safeCandidate = candidate
        .replace(/\bUnlike\s+[^,;]+,\s*/iu, "")
        .trim();
      const match = /^\s*([\p{L}]+)\s+(.+?)\s*$/u.exec(safeCandidate);
      if (!match) return false;
      const word = (match[1] ?? "").toLowerCase();
      const verb = Object.hasOwn(verbForms, word) ? verbForms[word] : undefined;
      const rawObject = match[2] ?? "";
      const groupedQuantities = [
        ...rawObject.matchAll(/\b\d{1,3}(?:,\d{3})+\b/gu),
      ].map(
        (quantity) =>
          [quantity.index, quantity.index + quantity[0].length] as const,
      );
      let objectEnd = rawObject.length;
      for (const separator of rawObject.matchAll(/[,;]|\bwhen\b/giu)) {
        const index = separator.index;
        const isGroupedComma =
          separator[0] === "," &&
          groupedQuantities.some(
            ([start, end]) => index >= start && index < end,
          );
        if (!isGroupedComma) {
          objectEnd = index;
          break;
        }
      }
      const object = rawObject.slice(0, objectEnd).trim();
      if (!verb || !object) return false;
      const count = words(object).length;
      if (count < 1 || count > 8 || object.length > 120) return false;
      const task = { verb, object };
      if (
        !tasks.some(
          (item) =>
            item.verb === verb &&
            item.object.toLowerCase() === object.toLowerCase(),
        )
      )
        tasks.push(task);
      return true;
    };
    for (const candidate of candidates) {
      const foundTask = addCandidate(candidate);
      if (comparisonCandidates.includes(candidate) && foundTask)
        foundComparisonTask = true;
      if (tasks.length === 5) break;
    }
    if (
      hasComparisonMarker &&
      listingClauses.length &&
      !foundComparisonTask &&
      tasks.length < 5
    )
      addCandidate(clauses[0] ?? "");
    if (tasks.length === 5) break;
  }
  return tasks.length ? tasks : undefined;
}

const opaqueTokenPattern = /^(?=.*\d)[0-9a-f]{8,}$/iu;
const versionTokenPattern = /^v\d+$/iu;
const leadingArticles = new Set(["a", "an", "the"]);
const taskNegation =
  "(?:(?:do|does|did|should|must|can|will|may|would|could|shall)\\s+not|(?:should|must|would|could|shall|do|does|did)n['’]t|shan['’]t|won['’]t|cannot|can['’]t|never)";
const taskNegationPattern = new RegExp(
  `\\b${taskNegation}\\s+([\\p{L}]+)\\s+([^.,;!?\\n]*?)(?=\\s+(?:(?:and|or|but|nor)\\s+)?\\b${taskNegation}\\s+[\\p{L}]+\\s+|[.,;!?\\n]|$)`,
  "giu",
);

function stripLeadingArticles(tokens: readonly string[]): string[] {
  let start = 0;
  while (start < tokens.length && leadingArticles.has(tokens[start]!)) start++;
  return tokens.slice(start);
}

function isTaskNegatedInDescription(
  task: Task,
  description: string | undefined,
): boolean {
  if (!description) return false;
  const targetWords = stripLeadingArticles(words(task.object));
  if (targetWords.length === 0) return false;
  for (const match of description.matchAll(taskNegationPattern)) {
    const word = (match[1] ?? "").toLowerCase();
    const verb = Object.hasOwn(verbForms, word) ? verbForms[word] : undefined;
    if (verb !== task.verb) continue;
    const objectText = (match[2] ?? "").split(/\bwhen\b/iu, 1)[0]?.trim();
    const objectWords = stripLeadingArticles(words(objectText ?? ""));
    if (
      objectWords.length === targetWords.length &&
      targetWords.every((token, index) => objectWords[index] === token)
    ) {
      return true;
    }
  }
  return false;
}

function inferTasksFromName(
  name: string,
  description?: string,
): Task[] | undefined {
  const trimmed = name.trim();
  const separated = /^([\p{L}]+)[\s_-]+(.+)$/u.exec(trimmed);
  const camelWords = separated
    ? undefined
    : trimmed
        .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, "$1 $2")
        .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1 $2")
        .split(/\s+/u);
  if (!separated && (!camelWords || camelWords.length < 2)) return undefined;
  const word = (
    separated ? separated[1] : (camelWords?.[0] ?? "")
  ).toLowerCase();
  const verb = Object.hasOwn(verbForms, word) ? verbForms[word] : undefined;
  if (!verb) return undefined;
  if (
    !separated &&
    (camelWords ?? [])
      .slice(1)
      .some((token) => /\d/u.test(token) && !versionTokenPattern.test(token))
  )
    return undefined;
  const rawObject = separated
    ? (separated[2] ?? "").replace(/[\s_-]+$/u, "").trim()
    : (camelWords ?? []).slice(1).join(" ");
  if (!rawObject || /[:/\\@?=#]/u.test(rawObject)) return undefined;
  if (
    !separated &&
    opaqueTokenPattern.test((camelWords ?? []).slice(1).join(""))
  )
    return undefined;
  const object = separated
    ? rawObject.replace(/[\s_-]+/gu, " ")
    : (camelWords ?? [])
        .slice(1)
        .map((token) =>
          /^[\p{Lu}\d]+$/u.test(token) || /\p{Lu}.+\p{Lu}/u.test(token)
            ? token
            : token.toLowerCase(),
        )
        .join(" ");
  const objectWords = words(object);
  if (objectWords.length < 1 || objectWords.length > 8 || object.length > 120)
    return undefined;
  if (
    objectWords.every(
      (token) =>
        genericWords.has(token) ||
        /^\d+$/u.test(token) ||
        versionTokenPattern.test(token) ||
        opaqueTokenPattern.test(token),
    )
  )
    return undefined;
  if (objectWords.some((token) => opaqueTokenPattern.test(token)))
    return undefined;
  const task = { verb, object };
  if (isTaskNegatedInDescription(task, description)) return undefined;
  return [task];
}

/** Maximum UTF-16 code unit length allowed for an index entry useCase label. */
export const MAX_USE_CASE_LENGTH = 120;

/** Maximum number of worked-out useCase labels emitted per entry. */
export const MAX_INFERRED_USE_CASES = 5;

const USE_CASE_PATTERN =
  /\buse\s+(?:this\s+)?(?:skill\s+)?when\s+([^.!?\n]+)/giu;
const NEGATION_BEFORE_PATTERN =
  /\b(?:avoid|(?:(?:do|does|did|should|must|can|will|may|would|could|shall)\s+not)|(?:(?:do|does|did|should|must|would|could|shall)n['’]t)|can['’]t|shan['’]t|won['’]t|cannot|never)\s*$/iu;

/**
 * Infer complete use case phrases from a description without clipping overlong
 * matches. Any candidate exceeding MAX_USE_CASE_LENGTH UTF-16 code units is
 * abstained from while later complete candidates continue to be considered.
 */
export function inferUseCasesWithoutCutoff(
  description: string | undefined,
): string[] | undefined {
  if (!description) return undefined;
  const result: string[] = [];
  for (const match of description.matchAll(USE_CASE_PATTERN)) {
    const before = description.slice(0, match.index).trimEnd();
    if (NEGATION_BEFORE_PATTERN.test(before)) continue;
    const value = (match[1] ?? "").trim();
    if (!value || value.length > MAX_USE_CASE_LENGTH) continue;
    if (!result.includes(value)) result.push(value);
    if (result.length === MAX_INFERRED_USE_CASES) break;
  }
  return result.length > 0 ? result : undefined;
}

export function inferFields(entry: IndexEntry): IndexEntry {
  const result: IndexEntry = { ...entry };
  if (entry.tasks?.origin !== "stated") delete result.tasks;
  if (entry.category?.origin !== "stated") delete result.category;
  if (entry.useCases?.origin !== "stated") delete result.useCases;
  if (!result.category) {
    const value = inferCategory(entry);
    if (value) result.category = { value, origin: "worked-out" };
  }
  if (!result.tasks) {
    const value =
      inferTasks(entry.description) ??
      inferTasksFromName(entry.name, entry.description);
    if (value) result.tasks = { value, origin: "worked-out" };
  }
  if (!result.useCases) {
    const value = inferUseCasesWithoutCutoff(entry.description);
    if (value) result.useCases = { value, origin: "worked-out" };
  }
  return result;
}

export function sameValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    const canonical = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
      if (typeof value === "object" && value !== null)
        return `{${Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
          .join(",")}}`;
      return JSON.stringify(value) ?? "undefined";
    };
    return actual
      .map(canonical)
      .sort()
      .every((value, index) => value === expected.map(canonical).sort()[index]);
  }
  return actual === expected;
}

export function measureInference(examples: readonly LabelledEntry[]): {
  category: FieldAccuracy;
  tasks: FieldAccuracy;
  useCases: FieldAccuracy;
} {
  // No hand-sorted listings exist yet, so these counts measure supplied examples only and do not claim accuracy.
  const result = {
    category: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    tasks: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    useCases: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
  };
  for (const example of examples) {
    const input: IndexEntry = { ...example.entry };
    delete input.category;
    delete input.tasks;
    delete input.useCases;
    const inferred = inferFields(input);
    for (const field of ["category", "tasks", "useCases"] as const) {
      const expected = example[field];
      const actual =
        field === "category"
          ? inferred.category?.value
          : inferred[field]?.value;
      const count = result[field];
      if (expected === undefined) count.unlabelled++;
      else if (actual === undefined) count.leftEmpty++;
      else if (sameValue(actual, expected)) count.correct++;
      else count.wrong++;
    }
  }
  return result;
}
