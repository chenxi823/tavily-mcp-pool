import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname } from "node:path";

const output = "out";
mkdirSync(output, { recursive: true });
const bundle = await build({
  entryPoints: ["src/cli.ts"],
  outfile: `${output}/tavily-proxy.cjs`,
  platform: "node",
  target: "node22.13",
  format: "cjs",
  minify: true,
  bundle: true,
  legalComments: "inline",
  metafile: true,
});

const packages = new Set();
for (const file of Object.values(bundle.metafile.outputs)) {
  for (const item of file.imports) {
    if (item.external && !isBuiltin(item.path)) throw new Error(`Missing dependency: ${item.path}`);
  }
  for (const input of Object.keys(file.inputs)) {
    const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match) packages.add(match[1]);
  }
}

const notices = Array.from(packages).sort().map((path) => {
  const { name, version } = JSON.parse(readFileSync(`${path}/package.json`, "utf8"));
  const license = readFileSync(`${path}/LICENSE`, "utf8").trim();
  const notice = `${path}/NOTICE`;
  return [`${name} ${version}`, license, existsSync(notice) ? readFileSync(notice, "utf8") : ""]
    .filter(Boolean).join("\n\n");
});
writeFileSync(`${output}/THIRD_PARTY_NOTICES.txt`, notices.join("\n\n--------------------\n\n") + "\n");

// Keep private data and local settings out of the distribution.
for (const file of [
  ".gitignore", ".gitattributes", ".env.example", "LICENSE", "compose.yaml",
  "docs/deploy-aliyun.md", "docs/operations-guide.md",
  "docs/tailscale-funnel-chatmcp.md", "deploy/nginx.conf.example",
  "release/start.cmd", "release/add-key.cmd", "release/Dockerfile", "release/.dockerignore",
  "release/README.md",
]) {
  const dest = `${output}/${file.replace(/^release\//, "")}`;
  mkdirSync(dirname(dest), { recursive: true });
  if (file === "release/README.md") {
    const readme = readFileSync(file, "utf8")
      .replaceAll("](../docs/", "](docs/").replace("](../LICENSE)", "](LICENSE)")
      .replace("](https://github.com/chenxi823/tavily-mcp-pool/blob/main/THIRD_PARTY_NOTICES.txt)", "](THIRD_PARTY_NOTICES.txt)");
    writeFileSync(dest, readme);
  } else if (dest.endsWith(".cmd")) {
    writeFileSync(dest, readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"));
  } else {
    copyFileSync(file, dest);
  }
}
console.log(`Packaged for Node.js in ${output}/ with ${packages.size} dependency notices.`);
