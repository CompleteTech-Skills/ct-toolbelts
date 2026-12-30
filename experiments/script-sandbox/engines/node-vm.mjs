// The control. node:vm is not a sandbox, so the escape attempts must succeed
// here. If they do not, the attempts are broken and prove nothing elsewhere.
import vm from "node:vm";

export async function run({ code, call, log, limits }) {
  const tools = {};
  for (const name of ["echo", "slow", "fail", "big"]) {
    tools[name] = async (input) => {
      const reply = await call(name, JSON.stringify(input ?? null));
      if (!reply.ok) throw new Error(JSON.parse(reply.json));
      return JSON.parse(reply.json);
    };
  }
  const context = vm.createContext({ tools, console: { log } });
  try {
    const value = await vm.runInContext(
      `(async () => {\n${code}\n})()`,
      context,
      {
        timeout: limits.timeMs,
      },
    );
    return { ok: true, json: JSON.stringify(value ?? null) };
  } catch (error) {
    const limit =
      error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? "time" : undefined;
    return { ok: false, limit, error: String(error?.message ?? error) };
  }
}
