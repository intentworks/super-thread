import { readFileSync, writeFileSync } from "node:fs";

const path = "package-lock.json";
const lock = JSON.parse(readFileSync(path, "utf8"));
for (const entry of Object.values(lock.packages)) {
  if (entry.resolved) {
    entry.resolved = entry.resolved.replace(
      /^https:\/\/(?:registry\.npmmirror\.com\/|mirrors\.cloud\.tencent\.com\/npm\/)/,
      "https://registry.npmjs.org/"
    );
  }
}
writeFileSync(path, JSON.stringify(lock));
