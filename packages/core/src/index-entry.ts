export const CATEGORIES = [
  "software-development",
  "testing-and-quality",
  "security",
  "infrastructure",
  "data-and-analysis",
  "documents-and-files",
  "design-and-media",
  "writing-and-content",
  "research-and-search",
  "communication",
  "business-and-finance",
  "other",
] as const;

export type Category = (typeof CATEGORIES)[number];
export type FieldOrigin = "stated" | "worked-out";
export type Marked<T> = { value: T; origin: FieldOrigin };
export type Task = { verb: string; object: string };
export type IndexEntry = {
  id: string;
  name: string;
  description?: string;
  version?: string;
  kind: Marked<"skill" | "tool" | "belt">;
  tasks?: Marked<Task[]>;
  category?: Marked<Category>;
  useCases?: Marked<string[]>;
  provider?: Marked<string>;
  sources: Marked<string[]>;
  sourceTags?: string[];
  sourceCategories?: string[];
  private: boolean;
  mayBeSaved: boolean;
};
export type ListingForIndex = {
  name: string;
  listingUrl: string;
  sources: string[];
  description?: string;
  provider?: string;
  repo?: string;
  path?: string;
  version?: string;
  tags?: string[];
  categories?: string[];
};

const MAX_ID = 500;
const MAX_NAME = 200;
const MAX_DESCRIPTION = 2000;
const MAX_LABEL = 120;
const MAX_LIST = 20;

export type ListingEntryRejection = {
  kind: "identity" | "metadata" | "invalid";
  field: string;
  limit?: number;
  actual?: number;
  index?: number;
  message: string;
};

export type CheckedListingEntry =
  | { ok: true; entry: IndexEntry }
  | { ok: false; rejection: ListingEntryRejection };
const origins = ["stated", "worked-out"] as const;
const kinds = ["skill", "tool", "belt"] as const;
const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const fields = new Set([
  "id",
  "name",
  "description",
  "version",
  "kind",
  "tasks",
  "category",
  "useCases",
  "provider",
  "sources",
  "sourceTags",
  "sourceCategories",
  "private",
  "mayBeSaved",
]);

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key))
      throw new TypeError(`${field} has unknown key ${key}`);
  }
}

function stringValue(value: unknown, field: string, max: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > max
  ) {
    throw new TypeError(
      `${field} must be a non-empty string of at most ${max} characters`,
    );
  }
  return value;
}

function requireDense(value: unknown[], field: string): void {
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index))
      throw new TypeError(`${field}[${index}] is missing`);
  }
}

function stringList(
  value: unknown,
  field: string,
  max: number,
  allowEmpty = false,
): string[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_LIST ||
    (!allowEmpty && value.length === 0)
  ) {
    throw new TypeError(
      `${field} must be a ${allowEmpty ? "list" : "non-empty list"} of at most ${MAX_LIST} values`,
    );
  }
  requireDense(value, field);
  return value.map((item, index) =>
    stringValue(item, `${field}[${index}]`, max),
  );
}

function marked<T>(
  value: unknown,
  field: string,
  parseValue: (input: unknown, name: string) => T,
): Marked<T> {
  const record = object(value, field);
  exactKeys(record, ["value", "origin"], field);
  if (!Object.hasOwn(record, "value"))
    throw new TypeError(`${field}.value is required`);
  if (!origins.includes(record.origin as FieldOrigin)) {
    throw new TypeError(`${field}.origin is invalid`);
  }
  return {
    value: parseValue(record.value, `${field}.value`),
    origin: record.origin as FieldOrigin,
  };
}

function parseTasks(value: unknown, field: string): Task[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST) {
    throw new TypeError(`${field} must contain 1 to ${MAX_LIST} tasks`);
  }
  requireDense(value, field);
  return value.map((item, index) => {
    const taskField = `${field}[${index}]`;
    const task = object(item, taskField);
    exactKeys(task, ["verb", "object"], taskField);
    const verb = stringValue(task.verb, `${taskField}.verb`, 120);
    if (!/^[a-z]+$/.test(verb))
      throw new TypeError(`${taskField}.verb must be one lowercase word`);
    return {
      verb,
      object: stringValue(task.object, `${taskField}.object`, 120),
    };
  });
}

export function checkIndexEntry(value: unknown): IndexEntry {
  const input = object(value, "entry");
  exactKeys(input, [...fields], "entry");
  for (const field of [
    "id",
    "name",
    "kind",
    "sources",
    "private",
    "mayBeSaved",
  ]) {
    if (!Object.hasOwn(input, field))
      throw new TypeError(`entry.${field} is required`);
  }

  const result: IndexEntry = {
    id: stringValue(input.id, "id", MAX_ID),
    name: stringValue(input.name, "name", MAX_NAME),
    kind: marked(input.kind, "kind", (item, field) => {
      if (!kinds.includes(item as (typeof kinds)[number]))
        throw new TypeError(`${field} is invalid`);
      return item as "skill" | "tool" | "belt";
    }),
    sources: marked(input.sources, "sources", (item, field) =>
      stringList(item, field, MAX_LABEL),
    ),
    private: booleanValue(input.private, "private"),
    mayBeSaved: booleanValue(input.mayBeSaved, "mayBeSaved"),
  };

  if (Object.hasOwn(input, "description"))
    result.description = stringValue(
      input.description,
      "description",
      MAX_DESCRIPTION,
    );
  if (Object.hasOwn(input, "version"))
    result.version = stringValue(input.version, "version", MAX_LABEL);
  if (Object.hasOwn(input, "provider")) {
    result.provider = marked(input.provider, "provider", (item, field) =>
      stringValue(item, field, MAX_LABEL),
    );
  }
  if (Object.hasOwn(input, "tasks"))
    result.tasks = marked(input.tasks, "tasks", parseTasks);
  if (Object.hasOwn(input, "category")) {
    result.category = marked(input.category, "category", (item, field) => {
      if (typeof item !== "string" || !categorySet.has(item))
        throw new TypeError(`${field} is invalid`);
      return item as Category;
    });
  }
  if (Object.hasOwn(input, "useCases")) {
    result.useCases = marked(input.useCases, "useCases", (item, field) =>
      stringList(item, field, MAX_LABEL),
    );
  }
  if (Object.hasOwn(input, "sourceTags"))
    result.sourceTags = stringList(
      input.sourceTags,
      "sourceTags",
      MAX_LABEL,
      true,
    );
  if (Object.hasOwn(input, "sourceCategories"))
    result.sourceCategories = stringList(
      input.sourceCategories,
      "sourceCategories",
      MAX_LABEL,
      true,
    );
  return result;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean")
    throw new TypeError(`${field} must be a boolean`);
  return value;
}

function shorten(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  return listingTextPrefix(value, max).text || undefined;
}

type ListingTextPrefix = {
  text: string;
  surrogateBoundaryAdjusted: boolean;
};

export function listingTextPrefix(
  value: string,
  max: number,
): ListingTextPrefix {
  const prefix = boundedPrefix(value, max);
  return prefix.text.trim().length > 0
    ? prefix
    : boundedPrefix(value.trimStart(), max);
}

function boundedPrefix(value: string, max: number): ListingTextPrefix {
  if (value.length <= max)
    return { text: value, surrogateBoundaryAdjusted: false };
  const last = value.charCodeAt(max - 1);
  const next = value.charCodeAt(max);
  const surrogateBoundaryAdjusted =
    last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return {
    text: value.slice(0, surrogateBoundaryAdjusted ? max - 1 : max),
    surrogateBoundaryAdjusted,
  };
}

function buildEntryCandidate(
  listing: ListingForIndex,
  options: { mayBeSaved: boolean; private?: boolean },
): IndexEntry {
  const category =
    listing.categories?.length === 1 &&
    listing.categories[0] !== "other" &&
    categorySet.has(listing.categories[0] ?? "")
      ? (listing.categories[0] as Category)
      : undefined;
  const entry: IndexEntry = {
    id:
      listing.repo && listing.path
        ? `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`
        : `skill:${JSON.stringify(["url", listing.listingUrl])}`,
    name: shorten(listing.name, MAX_NAME)!,
    kind: { value: "skill", origin: "stated" },
    sources: { value: listing.sources, origin: "stated" },
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved,
  };
  const description = shorten(listing.description, MAX_DESCRIPTION);
  const version = shorten(listing.version, MAX_LABEL);
  const provider = shorten(listing.provider, MAX_LABEL);
  if (description !== undefined) entry.description = description;
  if (version !== undefined) entry.version = version;
  if (provider !== undefined)
    entry.provider = { value: provider, origin: "stated" };
  if (category !== undefined)
    entry.category = { value: category, origin: "stated" };
  if (listing.tags !== undefined) entry.sourceTags = listing.tags;
  if (listing.categories !== undefined)
    entry.sourceCategories = listing.categories;
  return entry;
}

function checkListLimits(
  value: unknown,
  field: string,
  allowEmpty: boolean,
): ListingEntryRejection | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length > MAX_LIST) {
    return {
      kind: "metadata",
      field,
      limit: MAX_LIST,
      actual: value.length,
      message: `${field} must be a ${allowEmpty ? "list" : "non-empty list"} of at most ${MAX_LIST} values`,
    };
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) return undefined;
    const item = value[index];
    if (typeof item === "string" && item.length > MAX_LABEL) {
      return {
        kind: "metadata",
        field,
        limit: MAX_LABEL,
        actual: item.length,
        index,
        message: `${field}[${index}] must be a non-empty string of at most ${MAX_LABEL} characters`,
      };
    }
  }
  return undefined;
}

function checkCandidateLimits(
  entry: IndexEntry,
): ListingEntryRejection | undefined {
  if (typeof entry.id === "string" && entry.id.length > MAX_ID) {
    return {
      kind: "identity",
      field: "id",
      limit: MAX_ID,
      actual: entry.id.length,
      message: `id must be a non-empty string of at most ${MAX_ID} characters`,
    };
  }
  return (
    checkListLimits(entry.sources.value, "sources", false) ??
    checkListLimits(entry.sourceTags, "sourceTags", true) ??
    checkListLimits(entry.sourceCategories, "sourceCategories", true)
  );
}

function invalidFieldFromMessage(message: string): string {
  const match = /^(?:entry\.)?([A-Za-z]+)/.exec(message);
  return match?.[1] ?? "entry";
}

export function tryEntryFromListing(
  listing: ListingForIndex,
  options: { mayBeSaved: boolean; private?: boolean },
): CheckedListingEntry {
  const candidate = buildEntryCandidate(listing, options);
  const rejection = checkCandidateLimits(candidate);
  if (rejection !== undefined) return { ok: false, rejection };
  try {
    return { ok: true, entry: checkIndexEntry(candidate) };
  } catch (error) {
    if (error instanceof TypeError) {
      return {
        ok: false,
        rejection: {
          kind: "invalid",
          field: invalidFieldFromMessage(error.message),
          message: error.message,
        },
      };
    }
    throw error;
  }
}

export function entryFromListing(
  listing: ListingForIndex,
  options: { mayBeSaved: boolean; private?: boolean },
): IndexEntry {
  const result = tryEntryFromListing(listing, options);
  if (result.ok) return result.entry;
  throw new TypeError(result.rejection.message);
}

export function taskText(task: Task): string {
  return `${task.verb} ${task.object}`;
}
