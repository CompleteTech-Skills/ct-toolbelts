import { run } from "./quickjs.mjs";
import { call, serve, write } from "./worker-io.mjs";

serve(({ code, limits }) =>
  run({
    code,
    limits,
    call,
    log: (text) => write({ type: "log", text }),
    onStop: () => {},
  }),
);
