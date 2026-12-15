#!/usr/bin/env node
import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
        dependencies: {
          "@roboco-io/actorport":
            "https://github.com/roboco-io/actorport/releases/download/v0.1.0/roboco-io-actorport-0.1.0.tgz",
        },
      },
      null,
      2,
    ),
  );
  console.log("Created " + dir + " with actor.ts");
}
if (require.main === module) create(process.argv[2]);
