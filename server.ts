import "dotenv/config";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";

const root = process.env.APP_ROOT ? resolve(process.env.APP_ROOT) : process.cwd();
process.env.APP_ROOT = root;
const builtDist = join(root, "dist");
process.env.DIST_DIR ??= existsSync(join(builtDist, "index.html")) ? builtDist : join(root, "apps", "web", "dist");
process.env.PORT ??= "3000";
process.env.HOST ??= "0.0.0.0";

await import("./server.mjs");
