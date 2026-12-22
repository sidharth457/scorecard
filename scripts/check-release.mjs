// Fails if anything private is about to be published: data files, secrets, or a
// term from .release-denylist (one per line, git-ignored, never committed).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
if (!existsSync(".release-denylist")) {
  console.error("Missing .release-denylist: add one private term per line.");
  process.exit(1);
}
const terms = readFileSync(".release-denylist", "utf8").split("\n").map((t) => t.trim().toLowerCase()).filter(Boolean);
const secrets = [
  /sk-(ant|proj|svcacct)-[\w-]{16,}/, /\bsp_[\w-]{43}\b/, /\bgh[pousr]_\w{30,}/, /github_pat_\w{30,}/,
  /AKIA[0-9A-Z]{16}/, /vercel_blob_rw_\w+/, /-----BEGIN [A-Z ]*PRIVATE KEY/,
];
const problems = new Set();
const scan = (where, text) => {
  const lower = text.toLowerCase();
  // Terms are not echoed, so this output is safe to share.
  terms.forEach((t, i) => lower.includes(t) && problems.add(`${where}: denylist term #${i + 1}`));
  secrets.forEach((s) => s.test(text) && problems.add(`${where}: looks like a secret`));
};

// All of history, not just the latest files: a pushed commit exposes every version.
const commits = git("rev-list", "--all").split("\n").filter(Boolean);
const seen = new Set();
for (const commit of commits) {
  scan(`commit ${commit.slice(0, 8)}`, git("show", "-s", "--format=%an %ae %cn %ce %B", commit));
  for (const line of git("ls-tree", "-r", commit).split("\n").filter(Boolean)) {
    const [meta, file] = line.split("\t");
    const blob = meta.split(" ")[2];
    if (seen.has(blob + file)) continue;
    seen.add(blob + file);
    if (!["public/sample-ledger.csv", "public/sample-past-deals.csv"].includes(file) && /\.(pdf|csv|xlsx?|docx?|png|jpe?g|zip)$/i.test(file) || /(^|\/)\.env(?!\.example$)/.test(file)) {
      problems.add(`${file}: file type is not allowed`);
    }
    scan(file, `${file}\n${git("cat-file", "blob", blob)}`);
  }
}
if (problems.size > 0) {
  console.error([...problems].join("\n"));
  process.exit(1);
}
console.log(`Clean: ${commits.length} commit(s), ${seen.size} file version(s).`);
