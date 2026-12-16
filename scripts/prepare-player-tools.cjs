const fs = require("node:fs/promises");
const path = require("node:path");
const {createHash, randomUUID} = require("node:crypto");

const version = "2026.10.26";
const digest = "f5389d3698ecde4ef06f4e6b1ce0294fe9ac1396228c8990b8d3416d6d177a7d";
const destination = path.resolve(__dirname, "../data/player-tools/yt-dlp.exe");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function prepare() {
  try {
    if (hash(await fs.readFile(destination)) === digest) return;
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const response = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/download/${version}/yt-dlp.exe`);
  if (!response.ok) throw new Error(`Downloader setup failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== digest) throw new Error("Downloader checksum mismatch");
  await fs.mkdir(path.dirname(destination), {recursive:true});
  const temporary = destination + "." + randomUUID();
  try {
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, destination);
  } finally { await fs.rm(temporary, {force:true}); }
}
module.exports = prepare;
if (require.main === module) prepare().catch(error => { console.error(error); process.exitCode = 1; });
