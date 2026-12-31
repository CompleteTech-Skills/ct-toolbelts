import type {
  BeltOrigin,
  LibraryEntry,
  PutResult,
  ReplaceIfUnchangedResult,
} from "./belt-library.ts";
import type { Belt, BeltItem } from "./belt-reader.ts";
import { mergeBeltItems } from "./merge-belt-items.ts";

export type BeltUpdateOffer = {
  entry: LibraryEntry;
  gained: string[];
  gainedItems: BeltItem[];
  conflicts: string[];
  nextVersion: string;
  items: BeltItem[];
  choices: ["update", "save-as-new", "not-now"];
};

export type BeltUpdateLibrary = {
  get(id: string): Promise<LibraryEntry | undefined>;
  put(
    text: string,
    origin: BeltOrigin,
    options?: { replace?: boolean },
  ): Promise<PutResult>;
  replaceIfUnchanged(
    id: string,
    expectedText: string,
    text: string,
    origin: BeltOrigin,
  ): Promise<ReplaceIfUnchangedResult>;
};

export type BeltUpdateResult =
  | { status: "updated" | "saved"; entry: LibraryEntry }
  | { status: "not-saved" }
  | { status: "changed" }
  | { status: "name-taken" }
  | { status: "invalid"; problems: readonly unknown[] };

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SEMVER =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function bumpMinor(version: string): string {
  const match = SEMVER.exec(version);
  if (!match) {
    throw new Error(`Invalid belt version: ${version}`);
  }
  const major = match[1]!;
  const minor = BigInt(match[2]!) + 1n;
  return `${major}.${minor}.0`;
}

const MAX_BELT_BYTES = 256 * 1024;
const textEncoder = new TextEncoder();

function buildBeltText(
  belt: Belt,
  name: string,
  version: string,
  items: readonly BeltItem[],
): string {
  const doc: Belt = {
    format_version: 1,
    name,
    version,
    ...(belt.description !== undefined
      ? { description: belt.description }
      : {}),
    ...(belt.license !== undefined ? { license: belt.license } : {}),
    ...(belt.tasks !== undefined ? { tasks: [...belt.tasks] } : {}),
    ...(belt.category !== undefined ? { category: belt.category } : {}),
    items: [...items],
  };
  const pretty = JSON.stringify(doc, null, 2);
  if (textEncoder.encode(pretty).length <= MAX_BELT_BYTES) {
    return pretty;
  }
  return JSON.stringify(doc);
}

export function offerBeltUpdate(
  entry: LibraryEntry,
  belt: Belt,
  added: readonly BeltItem[],
): BeltUpdateOffer | null {
  const merged = mergeBeltItems(belt.items, added);
  if (merged.gained.length === 0) return null;

  return {
    entry: { ...entry },
    gained: merged.gained,
    gainedItems: merged.gainedItems,
    conflicts: merged.conflicts,
    nextVersion: bumpMinor(belt.version),
    items: merged.items,
    choices: ["update", "save-as-new", "not-now"],
  };
}

export async function answerBeltUpdate(o: {
  offer: BeltUpdateOffer;
  belt: Belt;
  answer: unknown;
  library: BeltUpdateLibrary;
}): Promise<BeltUpdateResult> {
  const { offer, belt, answer, library } = o;
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
    return { status: "not-saved" };
  }
  const record = answer as Record<string, unknown>;

  if (record.choice === "not-now") {
    return { status: "not-saved" };
  }

  if (record.choice === "update") {
    if (belt.name !== offer.entry.name) return { status: "changed" };
    const text = buildBeltText(
      belt,
      offer.entry.name,
      offer.nextVersion,
      offer.items,
    );
    const result = await library.replaceIfUnchanged(
      offer.entry.id,
      offer.entry.text,
      text,
      offer.entry.origin,
    );
    if (result.status === "stored") {
      return { status: "updated", entry: result.entry };
    }
    if (result.status === "exists") {
      return { status: "name-taken" };
    }
    if (result.status === "changed") return { status: "changed" };
    return { status: "invalid", problems: result.problems };
  }

  if (record.choice === "save-as-new") {
    const name = record.name;
    const problems: string[] = [];
    if (typeof name !== "string" || !VALID_NAME.test(name)) {
      problems.push("Invalid belt name.");
    } else if (name === belt.name || name === offer.entry.name) {
      problems.push("New belt name must differ from the original.");
    }
    if (problems.length > 0) {
      return { status: "invalid", problems };
    }
    const text = buildBeltText(belt, name as string, "1.0.0", offer.items);
    const result = await library.put(text, "saved");
    if (result.status === "stored") {
      return { status: "saved", entry: result.entry };
    }
    if (result.status === "exists") {
      return { status: "name-taken" };
    }
    return { status: "invalid", problems: result.problems };
  }

  return { status: "not-saved" };
}
