import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
// All export harnesses share one process-lifetime lock. A crash may leave a stale
// lock: inspect its PID and remove it only after confirming no benchmark is running.
const path = resolve(".rendrix-benchmark.lock");
const fd = openSync(path, "wx");
writeFileSync(fd, String(process.pid));
closeSync(fd);
process.on("exit", () => unlinkSync(path));
