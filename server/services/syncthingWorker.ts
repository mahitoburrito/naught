// A separate supervisor owns the file engine. If OpenUI crashes or stops
// renewing its permission lease, the engine must not keep old peers connected.
import { spawn } from "child_process";

if (require.main === module) {
  const [binary, ...args] = process.argv.slice(2);
  let until = Date.now() + 15_000, stopping = false;
  const child = spawn(binary, args, { stdio: ["ignore", "inherit", "inherit"] });
  const stop = () => {
    if (stopping) return; stopping = true;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000); timer.unref();
  };
  const timer = setInterval(() => { if (Date.now() >= until) stop(); }, 500);
  process.on("message", message => { if (message === "permissions-current" && !stopping) until = Date.now() + 10_000; });
  process.on("disconnect", stop);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  child.on("error", () => { clearInterval(timer); process.exit(1); });
  child.on("exit", code => { clearInterval(timer); process.exit(code || 0); });
}
