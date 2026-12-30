// The host side of a tool call. Every engine sends the same two strings here:
// a tool name and JSON text. Nothing else crosses, so no engine can hand the
// script a live host object.

export class LimitError extends Error {
  constructor(limit, message) {
    super(message);
    this.limit = limit;
  }
}

export function createBridge({ tools, approved, limits, onLimit }) {
  const calls = [];
  let logged = 0;
  let closed = false;

  function overLimit(limit, message) {
    closed = true;
    onLimit(new LimitError(limit, message));
    return { ok: false, json: JSON.stringify(message) };
  }

  return {
    calls,
    close() {
      closed = true;
    },
    async call(name, json) {
      if (closed) return { ok: false, json: '"The script has stopped."' };
      if (typeof name !== "string" || typeof json !== "string") {
        return { ok: false, json: '"Bad tool call."' };
      }
      if (calls.length >= limits.calls) {
        return overLimit("calls", `Stopped after ${limits.calls} tool calls.`);
      }
      if (json.length > limits.inputChars) {
        return overLimit("output", "A tool input was too large.");
      }
      const record = { name: name.slice(0, 200), state: "refused" };
      calls.push(record);
      // A Set lookup, so names such as "constructor" and "__proto__" are only names.
      if (!approved.has(name)) {
        return { ok: false, json: '"This tool is not approved."' };
      }
      record.state = "started";
      try {
        const value = await tools.get(name)(JSON.parse(json));
        record.state = "done";
        const text = JSON.stringify(value ?? null);
        if (text.length > limits.resultChars) {
          return { ok: false, json: '"The tool result was too large."' };
        }
        return { ok: true, json: text };
      } catch {
        // The real error can hold host paths, so the script gets a fixed text.
        record.state = "failed";
        return { ok: false, json: '"The tool failed."' };
      }
    },
    log(text) {
      if (typeof text !== "string") {
        if (!closed) overLimit("engine", "Bad print.");
        return;
      }
      logged += text.length + 1;
      if (logged > limits.outputChars && !closed) {
        overLimit("output", "The script printed too much.");
      }
    },
  };
}
