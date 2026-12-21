// Fails if a private term or a personal detail is in this public repository: in a tracked file, in a
// file of any earlier commit, or in a commit's author, committer or message. Prints only where a term
// matched and its number in the list, never the term itself (CI logs are public).
//
// Terms, one per line, case-insensitive, `#` starts a comment:
//   - config/private-terms.txt (gitignored), for the local hooks;
//   - the PRIVATE_TERMS environment variable, for CI (a repository secret).
// Without any terms it still runs the generic checks (home-folder paths, real-looking emails).
//
//   node scripts/check-private.mjs               files at HEAD + every commit's files and metadata
//   node scripts/check-private.mjs --staged      staged files + the identity about to commit (pre-commit)
//   node scripts/check-private.mjs --message F   a commit message file (commit-msg hook)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const staged = args.includes("--staged");
const messageFile = args.includes("--message") ? args[args.indexOf("--message") + 1] : null;
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const parseTerms = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, "").trim().toLowerCase())
    .filter(Boolean);
const terms = [
  ...(existsSync("config/private-terms.txt") ? parseTerms(readFileSync("config/private-terms.txt", "utf8")) : []),
  ...parseTerms(process.env.PRIVATE_TERMS ?? ""),
];

const GENERIC = [
  { name: "a local home-folder path", re: /\b[a-z]:\\users\\(?!public\\)[^\\\s"'`]+|\/(?:users|home)\/(?!runner\b)[a-z0-9._-]+\//i },
  {
    name: "a real-looking email address",
    // noreply@github.com commits GitHub's own merges (also a pull request's test merge in CI).
    re: /\b(?!noreply@github\.com(?![a-z0-9-]|\.[a-z0-9]))[a-z0-9._%+-]+@(?!(?:example\.(?:com|org|net|ch)|[a-z0-9.-]*\.example\.com|[a-z0-9.-]*example\.iam\.gserviceaccount\.com|users\.noreply\.github\.com|anthropic\.com)\b)[a-z0-9.-]+\.[a-z]{2,}\b/i,
  },
];
// Third-party metadata (maintainers' emails) and this script's own patterns skip the generic checks.
const GENERIC_SKIP = new Set(["package-lock.json", "scripts/check-private.mjs"]);
// Binary files can't be scanned (screenshots, PDFs and spreadsheets carry names and metadata), so
// only these may be committed.
const BINARY_OK = /\.(?:ico|png|svg)$/i;

const findings = new Set();
const scan = (where, text, generic) =>
  text.split(/\r?\n/).forEach((line, i) => {
    const lower = line.toLowerCase();
    terms.forEach((t, n) => lower.includes(t) && findings.add(`${where}:${i + 1}: private term #${n + 1}`));
    if (generic) for (const g of GENERIC) if (g.re.test(line)) findings.add(`${where}:${i + 1}: ${g.name}`);
  });
const scanFile = (where, path, text) => {
  scan(`${where} (path)`, path, false);
  if (text.includes("\u0000")) {
    if (!BINARY_OK.test(path)) findings.add(`${where}: a binary file that can't be scanned`);
    return;
  }
  scan(where, text, !GENERIC_SKIP.has(path));
};

let scope;
if (messageFile) {
  scope = "commit message";
  scan("commit message", readFileSync(messageFile, "utf8").replace(/^#.*$/gm, ""), true);
} else if (staged) {
  const files = git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n").filter(Boolean);
  for (const f of files) scanFile(f, f, git("show", `:${f}`));
  // The identity this commit will carry becomes public too.
  for (const v of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) scan(v, git("var", v).replace(/\s\d+\s[+-]\d{4}\s*$/, ""), true);
  scope = `${files.length} staged files + commit identity`;
} else {
  const files = git("ls-files").split("\n").filter(Boolean);
  for (const f of files) scanFile(f, f, existsSync(f) ? readFileSync(f, "utf8") : "");
  // Every earlier commit: its files (a term removed at HEAD is still public in history) and metadata.
  const commits = git("rev-list", "--all").split("\n").filter(Boolean);
  for (const sha of commits) {
    const short = sha.slice(0, 7);
    for (const f of git("ls-tree", "-r", "--name-only", sha).split("\n").filter(Boolean)) scanFile(`${short}:${f}`, f, git("show", `${sha}:${f}`));
    scan(`commit ${short}`, git("show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%B", sha), true);
  }
  // Branch and tag names, and tag messages, are published with a push too.
  scan("refs", git("for-each-ref", "--format=%(refname) %(contents)"), true);
  scope = `${files.length} files + ${commits.length} commits + refs`;
}

console.log(`[check-private] ${scope}, ${terms.length} private terms`);
// On the canonical repository a missing term list must fail, not pass on the generic checks alone.
if (process.env.REQUIRE_TERMS === "true" && terms.length === 0) {
  console.error("[check-private] no private terms: set the PRIVATE_TERMS repository secret.");
  process.exit(1);
}
if (findings.size) {
  for (const f of findings) console.error(`  ${f}`);
  console.error(`[check-private] ${findings.size} finding(s): remove them before this reaches the public repository.`);
  process.exit(1);
}
console.log("[check-private] clean");
