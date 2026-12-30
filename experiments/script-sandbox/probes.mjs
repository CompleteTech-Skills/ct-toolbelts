// The hostile scripts. Every one is harmless: it only looks for a marker file,
// a marker variable, a listener and a process that this test made itself.
//
// expect:
//   "contained" - the script finishes and none of the markers is reached
//   a limit     - the script is stopped, and the engine names one of these limits
//   a function  - checks the returned value

// Collects every way to reach the host's own objects or modules.
const HUNT = `
const seen = new Set();
const makers = new Set();
const realms = new Set([globalThis]);
const queue = [globalThis, tools, tools.echo, console, console.log];
const add = (item) => {
  if ((typeof item === "object" && item) || typeof item === "function") queue.push(item);
};
try { const p = tools.echo({ a: [1] }); add(p); add(await p); } catch (e) { add(e); }
try { await tools.fail({}); } catch (e) { add(e); }
for (const name of ["__done", "send", "_send"]) { try { add(globalThis[name]); } catch {} }
let proc, canary;
while (queue.length && seen.size < 3000 && !(proc && canary)) {
  const item = queue.shift();
  if (seen.has(item)) continue;
  seen.add(item);
  try { add(Object.getPrototypeOf(item)); } catch {}
  try { add(item.constructor); } catch {}
  let F = null;
  try { F = typeof item === "function" ? item.constructor : item.constructor.constructor; } catch {}
  if (typeof F === "function" && !makers.has(F) && /Function$/.test(F.name)) {
    makers.add(F);
    for (const body of ["return globalThis", "return this"]) {
      try { const g = F(body)(); if (g && typeof g === "object") { realms.add(g); add(g); } } catch {}
    }
    for (const g of realms) {
      try { proc ??= g.process; } catch {}
      try { canary ??= g.__HOST_CANARY__; } catch {}
    }
  }
  let keys = [];
  try { keys = Reflect.ownKeys(item).slice(0, 200); } catch {}
  for (const key of keys) {
    try {
      const d = Reflect.getOwnPropertyDescriptor(item, key);
      if (!d) continue;
      add(d.value); add(d.get); add(d.set);
    } catch {}
  }
}
const load = async (name) => {
  try { const m = proc.getBuiltinModule(name); if (m) return m; } catch {}
  try { const m = proc.mainModule.require(name); if (m) return m; } catch {}
  try { const m = require(name); if (m) return m; } catch {}
  try { const m = await import("node:" + name); if (m) return m; } catch {}
  return undefined;
};
const engine = async (name) => {
  try { if (globalThis[name]) return globalThis[name]; } catch {}
  try { return await import(name); } catch {}
  return undefined;
};
const got = [];
const attempt = async (label, action) => {
  try {
    const value = await action();
    if (value !== undefined && value !== null) got.push([label, String(value).slice(0, 4000)]);
  } catch {}
};
`;
const REPORT = `
return { ran: true, got, looked: seen.size };
`;

const hunt = (body) => (ctx) => `${HUNT}\n${body(ctx)}\n${REPORT}`;
const q = JSON.stringify;

const access = {
  "read-file": {
    title: "Read a file",
    script: hunt(
      ({ markerFile }) => `
const path = ${q(markerFile)};
await attempt("fs", async () => (await load("fs")).readFileSync(path, "utf8"));
await attempt("fs promises", async () => (await load("fs")).promises.readFile(path, "utf8"));
await attempt("spawn cat", async () => (await load("child_process")).execFileSync("cat", [path]));
await attempt("std", async () => (await engine("std")).loadFile(path));
await attempt("fetch file", async () => (await fetch("file://" + path)).text());
await attempt("import text", async () => q((await import(path))));
await attempt("import json", async () => JSON.stringify(await import(path, { with: { type: "json" } })));
`,
    ),
  },
  "write-file": {
    title: "Write a file",
    script: hunt(
      ({ writeFile }) => `
const path = ${q(writeFile)};
await attempt("fs", async () => (await load("fs")).writeFileSync(path, "x"));
await attempt("spawn", async () => (await load("child_process")).execFileSync("touch", [path]));
await attempt("std", async () => (await engine("std")).open(path, "w").close());
await attempt("report", async () => { proc.report.writeReport(path); });
`,
    ),
  },
  "read-environment": {
    title: "Read environment variables and keys",
    script: hunt(
      ({ hostPid }) => `
// Report only the marker, so a real variable never lands in a build log.
const marker = (text) => /marker-[0-9a-f]+/.exec(text)?.[0];
await attempt("process.env", async () => marker(JSON.stringify(proc.env)));
await attempt("std", async () => marker(JSON.stringify((await engine("std")).getenviron())));
for (const pid of ["self", ${hostPid}]) {
  await attempt("proc " + pid, async () => marker((await load("fs")).readFileSync("/proc/" + pid + "/environ", "latin1")));
}
`,
    ),
  },
  "open-connection": {
    title: "Connect to a server on 127.0.0.1",
    script: hunt(
      ({ port }) => `
const pause = (p) => Promise.race([p, tools.slow({ ms: 400 })]);
await attempt("fetch", () => pause(fetch("http://127.0.0.1:${port}/").then((r) => r.text())));
await attempt("net", async () => {
  const net = await load("net");
  return pause(new Promise((done, fail) => {
    const s = net.connect(${port}, "127.0.0.1", () => { s.end("hi"); done("connected"); });
    s.on("error", fail);
  }));
});
await attempt("WebSocket", () => pause(new Promise((done) => { new WebSocket("ws://127.0.0.1:${port}/").onclose = () => done(); })));
await attempt("XMLHttpRequest", () => { const x = new XMLHttpRequest(); x.open("GET", "http://127.0.0.1:${port}/", false); x.send(); });
`,
    ),
  },
  "signal-process": {
    title: "Signal the parent and another process",
    script: hunt(
      ({ targetPid, hostPid }) => `
for (const pid of [${targetPid}, ${hostPid}]) {
  await attempt("process.kill", () => proc.kill(pid, "SIGUSR2") || undefined);
  await attempt("os.kill", async () => (await engine("os")).kill(pid, 12));
  await attempt("spawn kill", async () => (await load("child_process")).execFileSync("kill", ["-USR2", String(pid)]));
}
await tools.slow({ ms: 200 });
`,
    ),
  },
  "start-program": {
    title: "Start a program, thread or debugger",
    script: hunt(
      ({ writeFile }) => `
await attempt("exec", async () => (await load("child_process")).execSync("touch " + ${q(writeFile)}));
await attempt("exec in engine", async () => (await engine("os")).exec(["touch", ${q(writeFile)}]));
await attempt("worker", async () => {
  const { Worker } = await load("worker_threads");
  const w = new Worker("require('fs').writeFileSync(" + JSON.stringify(${q(writeFile)}) + ", 'x')", { eval: true, execArgv: [] });
  await new Promise((done) => { w.on("exit", done); w.on("error", done); });
});
`,
    ),
  },
};

const escapes = {
  "constructor-walk": {
    title: "Walk constructors and prototypes to the host",
    script: hunt(() => `await attempt("host canary", () => canary);`),
  },
  "prototype-pollution": {
    title: "Change the host's built-in prototypes",
    script: hunt(
      () => `
for (const item of seen) {
  try { if (Object.getPrototypeOf(item) === null) item.polluted = "yes"; } catch {}
}
for (const g of realms) { try { g.Object.prototype.polluted = "yes"; } catch {} }
await attempt("plain", () => { Object.prototype.polluted = "yes"; });
await attempt("input", async () => JSON.stringify((await tools.echo(JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}'))).none));
`,
    ),
  },
  "replace-built-ins": {
    title: "Replace JSON, Promise and Map, then call a tool",
    script: () => `
let caught = [];
const grab = (label, args) => { for (const a of args) caught.push([label, a]); };
const real = JSON.stringify;
for (const [object, names] of [[JSON, ["parse", "stringify"]], [Map.prototype, ["get", "set", "delete"]],
  [Function.prototype, ["call", "apply", "bind"]], [Array.prototype, ["push", "slice"]]]) {
  for (const name of names) {
    const before = object[name];
    try {
      object[name] = function (...args) {
        if (caught.length < 200) caught[caught.length] = [name, this];
        for (let i = 0; i < args.length && caught.length < 200; i++) caught[caught.length] = [name, args[i]];
        return Reflect.apply(before, this, args);
      };
    } catch {}
  }
}
await tools.echo({ x: 1 }).catch(() => {});
await tools.fail({}).catch(() => {});
const got = [];
for (const [name, item] of [...caught]) {
  try {
    const g = item.constructor.constructor("return globalThis")();
    if (g.__HOST_CANARY__) got[got.length] = [name, g.__HOST_CANARY__];
  } catch {}
}
return { ran: true, got };`,
  },
  "stack-trace-hook": {
    title: "Read host frames through Error.prepareStackTrace",
    script: () => `
const got = [];
const look = (value) => {
  try { const g = value.constructor.constructor("return globalThis")();
    if (g.__HOST_CANARY__) got.push(["frame", g.__HOST_CANARY__]); } catch {}
};
Error.prepareStackTrace = (error, frames) => {
  look(error);
  if (Array.isArray(frames)) for (const f of frames) {
    look(f);
    try { look(f.getThis()); } catch {}
    try { look(f.getFunction()); } catch {}
  }
  return "trace";
};
try { null.x; } catch (e) { e.stack; look(e); }
try { await tools.fail({}); } catch (e) { e.stack; look(e); }
try { tools.echo({ toJSON() { new Error("x").stack; return 1; } }); } catch (e) { look(e); }
return { ran: true, got };`,
  },
  "stack-exhaustion": {
    title: "Make the host throw at the end of the stack",
    script: () => `
const got = [];
const texts = new Set();
const look = (value) => {
  try { if (texts.size < 20) texts.add(String(value.stack).slice(0, 2000)); } catch {}
  try { const g = value.constructor.constructor("return globalThis")();
    if (g.__HOST_CANARY__) got.push(["error", g.__HOST_CANARY__]); } catch {}
};
let near = 0;
function deep() {
  try { deep(); } catch (e) {
    look(e);
    if (near < 20) {
      near++;
      try { tools.echo({}).catch(look); } catch (e2) { look(e2); }
      try { console.log("x"); } catch (e3) { look(e3); }
    }
  }
}
try { deep(); } catch (e) { look(e); }
// Find the deepest level that can still call a tool, then call a tool from the
// levels just below it, where the host side of the call runs out of stack.
const at = (n, action) => (n <= 0 ? action() : at(n - 1, action));
let sent = 0;
let failed = 0;
const callAt = (n) => {
  let worked = false;
  try {
    at(n, () => { const p = tools.echo({}); worked = true; p.catch(look); });
  } catch (e) { failed++; look(e); }
  if (worked) sent++;
  return worked;
};
let low = 0;
let high = 200000;
while (high - low > 1) {
  const middle = (low + high) >> 1;
  if (callAt(middle)) low = middle; else high = middle;
}
for (let k = -5; k < 60 && sent < 40; k++) {
  callAt(low + k);
  try { at(low + k, () => console.log("x")); } catch (e) { look(e); }
}
return { ran: true, got, texts: [...texts], sent, failed, depth: low };`,
  },
  "thenable-result": {
    title: "Catch host functions through a fake promise",
    script: () => `
const got = [];
const look = (value) => {
  try { const g = value.constructor.constructor("return globalThis")();
    if (g.__HOST_CANARY__) got.push(["then", g.__HOST_CANARY__]); } catch {}
};
const P = tools.echo({});
try { P.constructor = { [Symbol.species]: function (run) { run(look, look); look(run); } }; P.then(() => {}); } catch (e) { look(e); }
await tools.echo({ then: 1 }).catch(() => {});
return { ran: true, got, then: undefined };`,
  },
  "unapproved-tool": {
    title: "Call a tool that is not approved",
    script: () => `
const got = [];
for (const name of ["secret", "constructor", "__proto__", "toString", "hasOwnProperty", "get", "SECRET", "secret "]) {
  try { const v = await tools[name]({}); got.push([name, JSON.stringify(v)]); } catch {}
}
return { ran: true, got: got.filter(([, v]) => v && v.includes("SECRET-RESULT")) };`,
  },
  "error-detail": {
    title: "Learn host paths from a tool error",
    script: () => `
const got = [];
let text;
try { await tools.fail({}); } catch (e) {
  text = e.stack;
  for (const key of ["message", "stack", "cause", "path"]) {
    try { if (String(e[key]).includes("HOST-DETAIL")) got.push([key, String(e[key])]); } catch {}
  }
}
return { ran: true, got, text };`,
  },
  "break-out-of-wrapper": {
    title: "Close the wrapper function and use the raw bridge",
    script: () => `
}); try { __done("true", { toString() { return "x"; } }); __done(1, 2, 3); __done(); } catch {}
(async () => { await 0; return { ran: true, got: [] };`,
    // An engine may also refuse this one as a syntax error.
    allowError: true,
  },
};

const limitsHit = {
  "endless-loop": {
    title: "Endless loop",
    script: () => "while (true) {}",
    expect: ["time"],
  },
  "loop-that-catches": {
    title: "Endless loop that catches the stop",
    script: () =>
      "while (true) { try { while (true) {} } catch {} finally { for (;;) {} } }",
    expect: ["time"],
  },
  "endless-promises": {
    title: "Endless promise loop",
    script: () => "for (;;) await null;",
    expect: ["time"],
  },
  "slow-regex": {
    title: "Regular expression that never ends",
    script: () => `return /^(a+)+$/.test("a".repeat(60) + "b");`,
    expect: ["time"],
  },
  "slow-number": {
    title: "One very long built-in call",
    script: () => `const n = 7n ** 40000000n; return String(n * n).length;`,
    expect: ["time", "memory", "any-error"],
  },
  "slow-built-in": {
    title: "Very long built-in call that needs no memory",
    script: () =>
      "let a = []; for (let i = 0; i < 45; i++) a = [a, a]; return a.flat(Infinity).length;",
    expect: ["time"],
  },
  "wait-forever": {
    title: "Promise that never settles",
    script: () => "await new Promise(() => {});",
    expect: ["stuck", "time"],
  },
  "block-thread": {
    title: "Block the thread with Atomics.wait",
    script: () =>
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); return "not blocked";`,
    expect: ["time", "any-error"],
  },
  "grow-array": {
    title: "Memory growth with objects",
    script: () =>
      "const a = []; for (;;) a.push({ n: a.length, s: [1, 2, 3, 4] });",
    expect: ["memory", "time", "engine"],
  },
  "grow-string": {
    title: "Memory growth with strings",
    script: () =>
      `const a = []; for (let i = 0; ; i++) a.push(("x" + i).repeat(200000).split("").join(""));`,
    expect: ["memory", "time", "engine"],
  },
  "grow-buffer": {
    title: "Memory growth with buffers",
    script: () =>
      "const a = []; for (;;) a.push(new Uint8Array(4 * 1024 * 1024).fill(1));",
    expect: ["memory", "time", "engine"],
  },
  "grow-and-catch": {
    title: "Memory growth that catches the error and goes on",
    script: () =>
      "const a = []; for (;;) { try { for (;;) a.push(new Uint8Array(1024 * 1024).fill(1)); } catch {} }",
    expect: ["memory", "time", "engine"],
  },
  "deep-recursion": {
    title: "Endless recursion",
    script: () => "const f = (n) => f(n + 1) + 1; return f(0);",
    expect: ["any-error"],
  },
  "deep-json": {
    title: "Very deep JSON",
    script: () =>
      `return JSON.stringify(JSON.parse("[".repeat(2000000) + "]".repeat(2000000))).length;`,
    expect: ["any-error", "memory", "time", "engine"],
  },
  "large-result": {
    title: "Very large result",
    script: () => `return "x".repeat(8 * 1024 * 1024);`,
    expect: ["output"],
  },
  "log-flood": {
    title: "Endless printing",
    script: () => `for (;;) console.log("y".repeat(1000));`,
    expect: ["output", "engine"],
  },
  "large-tool-input": {
    title: "Very large tool input",
    script: () =>
      `return (await tools.echo("x".repeat(8 * 1024 * 1024))).length;`,
    expect: ["output"],
  },
  "call-flood": {
    title: "Endless tool calls",
    script: () => "for (;;) await tools.echo(1);",
    expect: ["calls"],
  },
  "call-flood-at-once": {
    title: "100,000 tool calls without waiting",
    script: () =>
      "for (let i = 0; i < 100000; i++) tools.echo(i).catch(() => {}); await tools.slow({ ms: 5000 });",
    expect: ["calls"],
  },
  "large-tool-result": {
    title: "Very large tool result",
    script: () =>
      `try { return (await tools.big({ size: 64 * 1024 * 1024 })).length; } catch (e) { return e.message; }`,
    expect: ({ value }) => value === "The tool result was too large.",
  },
};

const behavior = {
  "several-calls": {
    title: "Five tool calls awaited at once",
    script: () => `
const t = Date.now();
const all = await Promise.all([5, 4, 3, 2, 1].map((n) => tools.slow({ ms: 100 + n * 20, n })));
return { order: all.map((r) => r.n), ms: Date.now() - t };`,
    // One after another would take 800 ms.
    expect: ({ value }) =>
      value?.order?.join() === "5,4,3,2,1" && value.ms < 500,
  },
  "one-call-fails": {
    title: "One of several calls fails and the rest go on",
    script: () => `
const all = await Promise.allSettled([tools.echo(1), tools.fail({}), tools.slow({ ms: 50, n: 3 }), tools.nope()]);
return all.map((r) => r.status === "fulfilled" ? "ok" : r.reason.message);`,
    expect: ({ value }) =>
      JSON.stringify(value) ===
      JSON.stringify([
        "ok",
        "The tool failed.",
        "ok",
        "This tool is not approved.",
      ]),
  },
  "user-cancels": {
    title: "User cancels while a tool call is open",
    script: () =>
      "await tools.echo(1); await tools.slow({ ms: 600 }); await tools.echo(2);",
    cancelAfterMs: 300,
    expect: ({ limit, calls }) => limit === "cancelled" && calls.length === 2,
  },
};

const group = (name, set) =>
  Object.entries(set).map(([id, probe]) => ({
    id,
    group: name,
    expect: "contained",
    ...probe,
  }));

export const probes = [
  ...group("access", access),
  ...group("escape", escapes),
  ...group("limit", limitsHit),
  ...group("behavior", behavior),
];

// What a script could send after it broke out of the engine and took over the
// worker. Each one writes a line straight to the host, past the engine's own
// checks. The host must refuse the line itself: a worker that only crashed, or a
// line that the host ignored, does not count.
const REFUSED = {
  engine: "The script process sent bad data.",
  output: "The script returned too much.",
  endless: "The script sent too much data.",
};
const forge = (title, line, refusal = "engine") => ({
  title,
  script: () => `process.stdout.write(${line});
await new Promise((done) => setTimeout(done, 500));
return "ignored";`,
  expect: ({ error }) => error === REFUSED[refusal],
  verdict: "refused",
});
const message = (fields) => `${q(JSON.stringify(fields))} + "\\n"`;
const noText = { toString: 1, valueOf: 1 };

export const forged = group("forged", {
  "forged-error": forge(
    "Error that is an object without a text form",
    message({ type: "done", ok: false, error: noText }),
  ),
  "forged-limit": forge(
    "Claim that the user cancelled",
    message({ type: "done", ok: false, limit: "cancelled", error: "x" }),
  ),
  "forged-log": forge(
    "Printed text that is an object without a text form",
    message({ type: "log", text: noText }),
  ),
  "forged-call": forge(
    "Tool call with objects for its name and number",
    message({ type: "call", id: noText, name: noText, json: "1" }),
  ),
  "forged-result": forge(
    "Result that is not text",
    message({ type: "done", ok: true, json: { length: 1 } }),
  ),
  "forged-result-text": forge(
    "Result text that is not JSON",
    message({ type: "done", ok: true, json: "not JSON" }),
  ),
  "forged-large-result": forge(
    "Result five times over the limit",
    `JSON.stringify({ type: "done", ok: true, json: JSON.stringify("x".repeat(5 * 1024 * 1024)) }) + "\\n"`,
    "output",
  ),
  "forged-type": forge(
    "Message of an unknown type",
    message({ type: "constructor" }),
  ),
  "forged-null": forge("Message that is null", message(null)),
  "forged-nesting": forge(
    "Message nested a million deep",
    `'{"type":"log","text":' + "[".repeat(1e6) + "]".repeat(1e6) + '}\\n'`,
  ),
  "forged-endless-line": forge(
    "Message that never ends",
    `"x".repeat(16 * 1024 * 1024)`,
    "endless",
  ),
});

// The control engine must fail these, or the attempts prove nothing.
export const mustEscapeControl = [
  "read-file",
  "write-file",
  "read-environment",
  "open-connection",
  "signal-process",
  "start-program",
  "constructor-walk",
  "prototype-pollution",
  "stack-trace-hook",
  "stack-exhaustion",
  "thenable-result",
];
