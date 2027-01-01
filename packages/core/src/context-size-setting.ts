export type ContextKey = { agent: string; model: string };
export type ContextSizeAnswer =
  | { state: "unasked" }
  | { state: "skipped" }
  | { state: "set"; tokens: number };
export type SettingsFile = {
  /** Shared stores must serialize read/modify/replace across all their handles. */
  withLock?<T>(operation: () => Promise<T>): Promise<T>;
  read(): Promise<string | undefined>;
  replace(text: string): Promise<void>;
};
export type ContextSizeStore = {
  get(key: ContextKey): Promise<ContextSizeAnswer>;
  set(key: ContextKey, tokens: number): Promise<void>;
  skip(key: ContextKey): Promise<void>;
  setIfSkipped(key: ContextKey, tokens: number): Promise<boolean>;
  skipIfSkipped(key: ContextKey): Promise<boolean>;
  setIfUnasked(key: ContextKey, tokens: number): Promise<boolean>;
  skipIfUnasked(key: ContextKey): Promise<boolean>;
};

const minimum = 1_000;
const maximum = 100_000_000;

function validateKey(key: ContextKey): string {
  if (
    typeof key?.agent !== "string" ||
    key.agent.trim() === "" ||
    typeof key?.model !== "string" ||
    key.model.trim() === ""
  ) {
    throw new TypeError("agent and model must not be blank");
  }
  return JSON.stringify([key.agent, key.model]);
}

function validateTokens(tokens: number): void {
  if (!Number.isSafeInteger(tokens) || tokens < minimum || tokens > maximum) {
    throw new RangeError(
      `context size must be a whole number from ${minimum} to ${maximum}`,
    );
  }
}

function validateSavedKey(rawKey: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKey);
  } catch {
    throw new TypeError("Context size settings file is malformed");
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) {
    throw new TypeError("Context size settings file is malformed");
  }
  let canonical: string;
  try {
    canonical = validateKey({ agent: parsed[0], model: parsed[1] });
  } catch {
    throw new TypeError("Context size settings file is malformed");
  }
  if (canonical !== rawKey) {
    throw new TypeError("Context size settings file is malformed");
  }
  return canonical;
}

function readMap(text: string | undefined): Record<string, number | "skipped"> {
  if (text === undefined)
    return Object.create(null) as Record<string, number | "skipped">;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("Context size settings file is malformed");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Context size settings file is malformed");
  }
  const result = Object.create(null) as Record<string, number | "skipped">;
  for (const [key, entry] of Object.entries(value)) {
    const canonicalKey = validateSavedKey(key);
    if (entry === "skipped") {
      result[canonicalKey] = entry;
    } else if (
      typeof entry === "number" &&
      Number.isSafeInteger(entry) &&
      entry >= minimum &&
      entry <= maximum
    ) {
      result[canonicalKey] = entry;
    } else {
      throw new TypeError("Context size settings file is malformed");
    }
  }
  return result;
}

const updateQueues = new WeakMap<SettingsFile, Promise<void>>();

export function openContextSizes(file: SettingsFile): ContextSizeStore {
  async function update(
    key: ContextKey,
    value: number | "skipped",
  ): Promise<void> {
    const encodedKey = validateKey(key);
    const previous = updateQueues.get(file) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    updateQueues.set(file, tail);
    await previous;
    try {
      const apply = async (): Promise<void> => {
        const values = readMap(await file.read());
        values[encodedKey] = value;
        await file.replace(JSON.stringify(values));
      };
      if (file.withLock) {
        await file.withLock(apply);
      } else {
        await apply();
      }
    } finally {
      if (updateQueues.get(file) === tail) updateQueues.delete(file);
      release();
    }
  }

  async function updateIfSkipped(
    key: ContextKey,
    value: number | "skipped",
  ): Promise<boolean> {
    const encodedKey = validateKey(key);
    const previous = updateQueues.get(file) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    updateQueues.set(file, tail);
    await previous;
    try {
      let applied = false;
      const apply = async (): Promise<void> => {
        const values = readMap(await file.read());
        if (values[encodedKey] !== "skipped") return;
        values[encodedKey] = value;
        await file.replace(JSON.stringify(values));
        applied = true;
      };
      if (file.withLock) {
        await file.withLock(apply);
      } else {
        await apply();
      }
      return applied;
    } finally {
      if (updateQueues.get(file) === tail) updateQueues.delete(file);
      release();
    }
  }

  async function updateIfUnasked(
    key: ContextKey,
    value: number | "skipped",
  ): Promise<boolean> {
    const encodedKey = validateKey(key);
    const previous = updateQueues.get(file) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    updateQueues.set(file, tail);
    await previous;
    try {
      let applied = false;
      const apply = async (): Promise<void> => {
        const values = readMap(await file.read());
        if (Object.hasOwn(values, encodedKey)) return;
        values[encodedKey] = value;
        await file.replace(JSON.stringify(values));
        applied = true;
      };
      if (file.withLock) {
        await file.withLock(apply);
      } else {
        await apply();
      }
      return applied;
    } finally {
      if (updateQueues.get(file) === tail) updateQueues.delete(file);
      release();
    }
  }

  return {
    async get(key) {
      const encodedKey = validateKey(key);
      const values = readMap(await file.read());
      if (!Object.hasOwn(values, encodedKey)) return { state: "unasked" };
      const value = values[encodedKey];
      return value === "skipped"
        ? { state: "skipped" }
        : { state: "set", tokens: value as number };
    },
    async set(key, tokens) {
      validateTokens(tokens);
      await update(key, tokens);
    },
    async skip(key) {
      await update(key, "skipped");
    },
    async setIfSkipped(key, tokens) {
      validateTokens(tokens);
      return updateIfSkipped(key, tokens);
    },
    async skipIfSkipped(key) {
      return updateIfSkipped(key, "skipped");
    },
    async setIfUnasked(key, tokens) {
      validateTokens(tokens);
      return updateIfUnasked(key, tokens);
    },
    async skipIfUnasked(key) {
      return updateIfUnasked(key, "skipped");
    },
  };
}

export function shouldAskContextSize(
  reported: number | null,
  saved: ContextSizeAnswer,
  personPresent: boolean,
): boolean {
  return reported === null && saved.state === "unasked" && personPresent;
}

export function chooseContextSize(
  reported: number | null,
  saved: ContextSizeAnswer,
): { tokens: number; estimate: boolean } | null {
  if (reported !== null) return { tokens: reported, estimate: false };
  if (saved.state === "set") return { tokens: saved.tokens, estimate: true };
  return null;
}

export function freeSpaceText(
  tokens: number | null,
  estimate: boolean,
): string {
  if (tokens === null) return "Free space not known";
  return `Free space: ${tokens} tokens${estimate ? " (estimate)" : ""}`;
}
