#!/usr/bin/env node
import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const pkg = require("../package.json");
export function create(dir: string) {
  if (!dir) throw Error("Provide a new directory name");
  mkdirSync(dir);
  copyFileSync(join(__dirname, "../examples/actor.ts"), join(dir, "actor.ts"));
  writeFileSync(join(dir, ".gitignore"), ".actorport/\nnode_modules/\n*.pem\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "actorport-app",
        private: true,
        dependencies: { [pkg.name]: pkg.version },
      },
      null,
      2,
    ),
  );
  console.log("Created " + dir + " with actor.ts");
}
if (require.main === module) create(process.argv[2]);
