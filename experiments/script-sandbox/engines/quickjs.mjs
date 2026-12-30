// QuickJS compiled to WebAssembly, in the current process.
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
} from "quickjs-emscripten-core";
import { PRELUDE, program } from "../guest.mjs";

const PAGE = 64 * 1024;
const yieldToHost = () => new Promise((resolve) => setImmediate(resolve));

export async function run({ code, call, log, limits, onStop }) {
  // A new WebAssembly instance for each script, so one script that breaks the
  // engine cannot affect the next. The memory object has its own hard maximum.
  const wasmMemory = new WebAssembly.Memory({
    initial: 256,
    maximum: Math.max(257, Math.ceil((limits.memoryBytes * 1.5) / PAGE)),
  });
  const quickjs = await newQuickJSWASMModuleFromVariant(
    newVariant(baseVariant, { wasmMemory }),
  );
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(256 * 1024);
  const deadline = Date.now() + limits.timeMs;

  let stop = null;
  let result = null;
  let inFlight = 0;
  let wake = () => {};
  const late = () => {
    if (!stop && Date.now() > deadline) {
      stop = { limit: "time", message: "The script ran out of time." };
    }
    return stop !== null;
  };
  onStop((error) => {
    stop ??= { limit: error.limit, message: error.message };
    wake();
  });
  runtime.setInterruptHandler(late);

  const vm = runtime.newContext();
  const ready = [];
  // Reads a string without copying one that is larger than the script may send.
  const text = (handle, max) => {
    if (vm.typeof(handle) !== "string") return undefined;
    const length = vm.getProp(handle, "length").consume((h) => vm.getNumber(h));
    if (length > max) {
      stop ??= { limit: "output", message: "The script sent too much text." };
      return undefined;
    }
    return vm.getString(handle);
  };

  let crashed = false;
  try {
    const send = vm.newFunction("send", (id, name, json) => {
      const callId = vm.getNumber(id);
      const toolName = text(name, 1000);
      const input = text(json, limits.inputChars);
      if (stop || toolName === undefined || input === undefined) return;
      inFlight++;
      call(toolName, input).then((reply) => {
        inFlight--;
        ready.push([callId, reply]);
        wake();
      });
    });
    const print = vm.newFunction("print", (line) => {
      const value = text(line, limits.outputChars);
      if (value !== undefined) log(value);
    });
    const done = vm.newFunction("__done", (ok, value) => {
      const json = text(value, limits.outputChars);
      if (json !== undefined)
        result ??= { ok: vm.dump(ok) === true, text: json };
    });
    vm.setProp(vm.global, "__done", done);
    const setup = vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js"));
    const settle = vm.unwrapResult(
      vm.callFunction(setup, vm.undefined, send, print),
    );

    const first = vm.evalCode(program(code), "script.js");
    if (first.error) {
      const problem = vm.dump(first.error);
      if (!late())
        result ??= { ok: false, text: String(problem?.message ?? problem) };
    }

    while (!stop && !result) {
      const jobs = runtime.executePendingJobs(500);
      // The first job in a batch that is stopped or throws reports here.
      if (jobs.error && late()) break;
      if (late() || result) break;
      if (runtime.hasPendingJob()) {
        await yieldToHost();
        continue;
      }
      if (ready.length === 0) {
        if (inFlight === 0) {
          stop = { limit: "stuck", message: "The script waits for nothing." };
          break;
        }
        await new Promise((resolve) => {
          const timer = setTimeout(
            resolve,
            Math.max(0, deadline - Date.now()) + 1,
          );
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      while (ready.length > 0 && !stop) {
        const [id, reply] = ready.shift();
        const args = [
          vm.newNumber(id),
          reply.ok ? vm.true : vm.false,
          vm.newString(reply.json),
        ];
        const outcome = vm.callFunction(settle, vm.undefined, ...args);
        outcome.dispose();
        args.forEach((arg) => arg.dispose());
      }
    }
  } catch (error) {
    // An abort inside WebAssembly, or a handle that could not be made because
    // memory ran out. The instance is not used again.
    crashed = true;
    stop ??= {
      limit: "engine",
      message: `The engine stopped: ${error?.message}`,
    };
  }
  // The instance is dropped, not disposed. Disposing would run more code in an
  // engine that may be damaged, and the garbage collector frees the whole memory.
  if (stop)
    return { ok: false, limit: stop.limit, error: stop.message, crashed };
  if (!result.ok) {
    // With no memory left, QuickJS cannot build an error and throws null.
    const full = wasmMemory.buffer.byteLength >= limits.memoryBytes * 0.8;
    if (
      /out of memory/i.test(result.text) ||
      (full && result.text === "null")
    ) {
      return {
        ok: false,
        limit: "memory",
        error: "The script ran out of memory.",
      };
    }
    return { ok: false, error: result.text };
  }
  return { ok: true, json: result.text };
}
