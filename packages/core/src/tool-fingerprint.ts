/** JSON values accepted in tool definitions. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** The fields that identify a tool definition for fingerprinting. */
export interface ToolDefinition {
  name?: JsonValue;
  description?: JsonValue;
  inputSchema?: JsonValue;
  outputSchema?: JsonValue;
  annotations?: JsonValue;
  [key: string]: unknown;
}

interface LocalSubtleCrypto {
  digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>;
}

interface LocalWebCrypto {
  subtle: LocalSubtleCrypto;
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function canonicalJson(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") {
    if (hasLoneSurrogate(value))
      throw new TypeError("JSON strings must not contain lone surrogates");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new TypeError("JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object")
    throw new TypeError("Value is not supported JSON data");
  if (ancestors.has(value))
    throw new TypeError("JSON data must not contain cycles");

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const parts: string[] = [];
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i))
          throw new TypeError("JSON arrays must not contain holes");
        parts.push(canonicalJson(value[i], ancestors));
      }
      for (const key of Reflect.ownKeys(value)) {
        if (
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(0|[1-9]\d*)$/.test(key) ||
            Number(key) >= value.length)
        ) {
          throw new TypeError("JSON arrays must not have extra properties");
        }
      }
      return `[${parts.join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("JSON objects must be plain objects");
    if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
      throw new TypeError("JSON objects must not have symbol keys");
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts = keys.map((key) => {
      if (hasLoneSurrogate(key))
        throw new TypeError(
          "JSON object keys must not contain lone surrogates",
        );
      return `${JSON.stringify(key)}:${canonicalJson(record[key], ancestors)}`;
    });
    return `{${parts.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Fingerprint the five definition fields using RFC 8785 canonical JSON.
 * Missing or undefined top-level fields are omitted. Nested undefined values
 * are invalid JSON. Null, empty strings, objects and arrays remain present.
 * Extra tool properties are ignored. This captures the definition,
 * not changes in server behavior behind an unchanged definition.
 */
export async function toolFingerprint(tool: ToolDefinition): Promise<string> {
  if (tool === null || typeof tool !== "object" || Array.isArray(tool)) {
    throw new TypeError("Tool definition must be an object");
  }
  const selected: Record<string, JsonValue> = {};
  for (const field of [
    "name",
    "description",
    "inputSchema",
    "outputSchema",
    "annotations",
  ] as const) {
    if (!Object.hasOwn(tool, field)) continue;
    const value = tool[field];
    if (value !== undefined) selected[field] = value;
  }
  const canonical = canonicalJson(selected);
  const encoder = (
    globalThis as unknown as {
      TextEncoder: new () => { encode(input: string): Uint8Array };
    }
  ).TextEncoder;
  const crypto = (globalThis as unknown as { crypto: LocalWebCrypto }).crypto;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new encoder().encode(canonical)),
  );
  const hex = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `sha256:${hex}`;
}
