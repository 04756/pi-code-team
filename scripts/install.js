const fs = require("fs");
const path = require("path");
const os = require("os");

const agentsDir = path.join(os.homedir(), ".pi", "agents");
fs.mkdirSync(agentsDir, { recursive: true });

const srcDir = path.join(__dirname, "..", "agents");
if (!fs.existsSync(srcDir)) {
  console.log("pi-code-team: no agents/ directory, skipping agent installation");
  process.exit(0);
}

const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".md"));
for (const file of files) {
  const src = path.join(srcDir, file);
  const dst = path.join(agentsDir, file);
  fs.copyFileSync(src, dst);
  console.log(`pi-code-team: installed ${file} -> ${dst}`);
}

console.log(`pi-code-team: ${files.length} agents installed`);
