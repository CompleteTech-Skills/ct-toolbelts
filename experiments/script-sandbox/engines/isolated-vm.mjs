// A separate V8 isolate in the current process. The host process must be
// started with --no-node-snapshot.
import ivm from "isolated-vm";
import { PRELUDE, program } from "../guest.mjs";

export async function run({ code, call, log, limits, onStop }) {
  let fatal = null;
  const isolate = new ivm.Isolate({
    memoryLimit: limits.memoryBytes / 1024 / 1024,
    // Without this handler a fatal V8 error ends the whole process.
    onCatastrophicError: (message) => {
      fatal = message;
    },
  });
  let finish;
  const finished = new Promise((resolve) => (finish = resolve));
  const stop = (limit, error) => finish({ ok: false, limit, error });
  const timer = setTimeout(
    () => stop("time", "The script ran out of time."),
    limits.timeMs,
  );
  onStop((error) => stop(error.limit, error.message));

  const timeout = limits.timeMs;
  let inFlight = 0;
  let settle;
  const problem = (error) => {
    const text = String(error?.message ?? error);
    if (/timed out/i.test(text)) stop("time", text);
    else if (isolate.isDisposed || /memory|disposed/i.test(text))
      stop("memory", text);
    else stop(undefined, text);
  };
  const idle = () => {
    // Give finished work a turn to report before calling the script stuck.
    setTimeout(() => {
      if (inFlight === 0) stop("stuck", "The script waits for nothing.");
    }, 20);
  };
  try {
    const context = await isolate.createContext();
    // Callback copies its arguments. Reference objects never reach the script,
    // because holding one is enough to get out.
    const send = new ivm.Callback(
      (id, name, json) => {
        inFlight++;
        call(name, json).then(async (reply) => {
          try {
            await settle.apply(undefined, [id, reply.ok, reply.json], {
              timeout,
            });
            inFlight--;
            if (inFlight === 0) idle();
          } catch (error) {
            problem(error);
          }
        });
      },
      { ignored: true },
    );
    const print = new ivm.Callback((line) => log(line), { ignored: true });
    const done = new ivm.Callback(
      (ok, text) => {
        if (typeof text !== "string" || text.length > limits.outputChars) {
          stop("output", "The script returned too much.");
        } else if (ok === true) {
          finish({ ok: true, json: text });
        } else {
          const limit = /memory|buffer allocation/i.test(text)
            ? "memory"
            : undefined;
          finish({ ok: false, limit, error: text });
        }
      },
      { ignored: true },
    );
    await context.global.set("__done", done);
    const setup = await context.eval(PRELUDE, { reference: true });
    settle = await setup.apply(undefined, [send, print], {
      result: { reference: true },
    });
    context
      .eval(`${program(code)};undefined`, { timeout, filename: "script.js" })
      .then(() => inFlight === 0 && idle(), problem);
  } catch (error) {
    problem(error);
  }
  const outcome = await finished;
  clearTimeout(timer);
  try {
    if (!isolate.isDisposed) isolate.dispose();
  } catch {}
  return fatal ? { ...outcome, fatal } : outcome;
}
