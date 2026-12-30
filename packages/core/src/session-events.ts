import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

export type ItemRef = { kind: "skill" | "tool" | "belt"; id: string };
export type LoadCause = "user" | "automatic";
export type NewSessionEvent =
  | { type: "load"; item: ItemRef; cause: LoadCause }
  | { type: "unload"; item: ItemRef }
  | { type: "use"; item: ItemRef }
  | { type: "round-end" };
export type SessionEvent = NewSessionEvent & { time: string; round: number };
export type EventFiles = {
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string | null>;
  append(path: string, text: string): Promise<void>;
};

const kinds = ["skill", "tool", "belt"] as const;
const ownKeys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));

function invalid(): never {
  throw new TypeError("Invalid session event");
}

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function copyItem(value: unknown): ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (!ownKeys(source, ["kind", "id"])) invalid();
  const { kind, id } = source;
  if (
    typeof kind !== "string" ||
    !kinds.includes(kind as ItemRef["kind"]) ||
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 300 ||
    /[\s\u0000-\u001f\u007f-\u009f]/u.test(id)
  )
    invalid();
  return Object.freeze({ kind: kind as ItemRef["kind"], id });
}

function copyNewEvent(value: unknown): NewSessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (source.type === "round-end") {
    if (!ownKeys(source, ["type"])) invalid();
    return { type: "round-end" };
  }
  if (source.type === "load") {
    if (!ownKeys(source, ["type", "item", "cause"])) invalid();
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return { type: "load", item: copyItem(source.item), cause: source.cause };
  }
  if (source.type === "unload" || source.type === "use") {
    if (!ownKeys(source, ["type", "item"])) invalid();
    const item = copyItem(source.item);
    return source.type === "unload"
      ? { type: "unload", item }
      : { type: "use", item };
  }
  return invalid();
}

function readStored(value: unknown): SessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (typeof source.type !== "string") invalid();
  const type = source.type;
  const expected =
    type === "round-end"
      ? ["type", "time", "round"]
      : type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : type === "use" || type === "unload"
          ? ["type", "item", "time", "round"]
          : [];
  if (!expected.length || !ownKeys(source, expected)) invalid();
  const { time, round } = source;
  if (
    typeof time !== "string" ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  )
    invalid();
  if (!Number.isSafeInteger(round) || (round as number) < 1) invalid();
  const base = { time, round: round as number };
  if (type === "round-end") return { type, ...base };
  const item = copyItem(source.item);
  if (type === "load") {
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return { type, item, cause: source.cause, ...base };
  }
  return { type: type as "use" | "unload", item, ...base };
}

export async function openSessionEvents(o: {
  root: string;
  sessionId: string;
  files: EventFiles;
  now: () => Date;
}): Promise<{
  record(e: NewSessionEvent): Promise<SessionEvent | null>;
  list(): readonly SessionEvent[];
}> {
  if (!isAbsolute(o.root))
    throw new TypeError("Session event root must be absolute");
  const root = resolve(o.root);
  const path = join(
    root,
    `${createHash("sha256").update(o.sessionId).digest("hex")}.jsonl`,
  );
  await o.files.mkdir(root);
  let fileText = await o.files.read(path);
  const events: SessionEvent[] = [];
  if (fileText !== null && fileText.length > 0) {
    const lines = fileText.split("\n");
    const hasTornLastLine = !fileText.endsWith("\n");
    const completeCount = hasTornLastLine ? lines.length - 1 : lines.length - 1;
    for (let index = 0; index < completeCount; index++) {
      if (!lines[index]) invalid();
      let parsed: unknown;
      try {
        parsed = JSON.parse(lines[index]);
      } catch {
        invalid();
      }
      events.push(readStored(parsed));
    }
    if (hasTornLastLine) {
      const last = lines.at(-1)!;
      try {
        events.push(readStored(JSON.parse(last)));
      } catch (error) {
        if (error instanceof SyntaxError) {
          // A non-JSON final fragment is the only damage that can be ignored.
        } else {
          throw error;
        }
      }
    }
  }

  const loaded = new Set<string>();
  const used = new Set<string>();
  let round = 1;
  for (const event of events) {
    if (event.round !== round) invalid();
    if (event.type === "load") loaded.add(itemKey(event.item));
    if (event.type === "unload") loaded.delete(itemKey(event.item));
    if (event.type === "use") {
      if (!loaded.has(itemKey(event.item))) invalid();
      used.add(itemKey(event.item));
    }
    if (event.type === "round-end") round++;
  }

  let queue: Promise<void> = Promise.resolve();
  return {
    async record(input) {
      const pending = queue.then(async () => {
        const event = copyNewEvent(input);
        const key = "item" in event ? itemKey(event.item) : "";
        if (event.type === "use") {
          if (!loaded.has(key))
            throw new Error("Cannot use an item that is not loaded");
          if (used.has(key)) return null;
        }
        const date = o.now();
        if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
          invalid();
        const timestamp = date.toISOString();
        let stored: SessionEvent;
        if (event.type === "load")
          stored = {
            type: "load",
            item: event.item,
            cause: event.cause,
            time: timestamp,
            round,
          };
        else if (event.type === "round-end")
          stored = { type: "round-end", time: timestamp, round };
        else
          stored = {
            type: event.type,
            item: event.item,
            time: timestamp,
            round,
          };
        const needsSeparator =
          fileText !== null && fileText.length > 0 && !fileText.endsWith("\n");
        Object.freeze(stored);
        const serialized = `${needsSeparator ? "\n" : ""}${JSON.stringify(stored)}\n`;
        await o.files.append(path, serialized);
        fileText = `${fileText ?? ""}${serialized}`;
        events.push(stored);
        if (event.type === "load") loaded.add(key);
        if (event.type === "unload") loaded.delete(key);
        if (event.type === "use") used.add(key);
        if (event.type === "round-end") round++;
        return stored;
      });
      queue = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

export function nodeEventFiles(): EventFiles {
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      await chmod(path, 0o700);
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, { encoding: "utf8", mode: 0o600 });
      await chmod(path, 0o600);
    },
  };
}
