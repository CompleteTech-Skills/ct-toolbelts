// Source text that runs inside the sandbox before the script. It only makes the
// tools pleasant to call. It is not a security boundary: the script can break
// all of it, and the host must stay safe when it does.

export const PRELUDE = `(function (send, print) {
  const { parse, stringify } = JSON;
  const waiting = new Map();
  let next = 0;
  globalThis.tools = new Proxy({}, {
    get(_, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      return (input) => new Promise((resolve, reject) => {
        const json = stringify(input === undefined ? null : input);
        const id = ++next;
        waiting.set(id, [resolve, reject]);
        send(id, name, json === undefined ? "null" : json);
      });
    },
  });
  const log = (...items) => print(items.map((item) =>
    typeof item === "string" ? item : stringify(item)).join(" "));
  globalThis.console = { log, info: log, warn: log, error: log };
  return function settle(id, ok, json) {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    if (ok) entry[0](parse(json));
    else entry[1](new Error(parse(json)));
  };
})`;

export function program(code) {
  return `(async () => {\n${code}\n})().then(
    (value) => __done(true, JSON.stringify(value === undefined ? null : value)),
    (error) => __done(false, String(error && error.message || error)))`;
}
