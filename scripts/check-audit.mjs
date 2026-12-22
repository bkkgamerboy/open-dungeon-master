// Dependency advisories with a decision on each (audit S4). Runs `npm audit`
// and fails on any high or critical advisory that scripts/audit-exceptions.json
// does not list with a reason, or lists past its expiry date. Run with
// `npm run audit:check`; the dependency-audit workflow runs it weekly and on
// every lockfile change, and the Android voice APK workflow runs it before
// every build (build 46), on this server and on the app around it:
//   node scripts/check-audit.mjs [folder ...] [--shipped folder ...]
// A folder after --shipped is scanned for the packages it ships only, not
// the tools that build it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const here = path.join(import.meta.dirname, "..");
const folders = [];
let shippedOnly = false;
for (const arg of process.argv.slice(2)) {
  if (arg === "--shipped") shippedOnly = true;
  else folders.push({ root: path.resolve(arg), shippedOnly });
}
if (!folders.length) folders.push({ root: here, shippedOnly: false });
const { exceptions } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "audit-exceptions.json"), "utf8"));
const today = new Date().toISOString().slice(0, 10);

function auditOf({ root, shippedOnly }) {
  let report;
  try {
    report = execFileSync("npm", ["audit", "--json", ...(shippedOnly ? ["--omit=dev"] : [])], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    // npm audit exits non-zero whenever it finds anything; the JSON is still on stdout.
    report = error.stdout;
  }
  // An audit that never reached the registry also answers in JSON, with no
  // counts in it. That is no scan at all, and must not read as a clean one.
  let audit = null;
  try {
    audit = JSON.parse(report);
  } catch {
    // Said below.
  }
  if (!audit?.metadata?.vulnerabilities) {
    console.error(`audit: npm audit gave no answer for ${root}; nothing was checked. ${String(report ?? "").slice(0, 300)}`);
    process.exit(1);
  }
  return audit;
}

const advisories = new Map();
for (const folder of folders) {
  for (const [name, entry] of Object.entries(auditOf(folder).vulnerabilities ?? {})) {
    for (const via of entry.via ?? []) {
      if (typeof via === "object" && via.url) {
        const id = via.url.split("/").pop();
        advisories.set(id, { id, package: via.name ?? name, severity: via.severity, title: via.title, url: via.url });
      }
    }
  }
}

const problems = [];
for (const advisory of advisories.values()) {
  if (advisory.severity !== "high" && advisory.severity !== "critical") {
    console.log(`note: ${advisory.severity} ${advisory.id} in ${advisory.package}: ${advisory.title}`);
    continue;
  }
  const accepted = exceptions.find((entry) => entry.advisory === advisory.id);
  if (!accepted) {
    problems.push(`${advisory.severity} ${advisory.id} in ${advisory.package}: ${advisory.title} (${advisory.url}) has no decision in scripts/audit-exceptions.json`);
  } else if (accepted.expires < today) {
    problems.push(`${advisory.id} in ${advisory.package}: the exception expired on ${accepted.expires}; look at it again`);
  }
}
for (const entry of exceptions) {
  if (!advisories.has(entry.advisory)) {
    console.log(`note: ${entry.advisory} (${entry.package}) is no longer reported; its exception can go.`);
  }
}

console.log(`${advisories.size} advisories reported, ${exceptions.length} accepted with a reason.`);
if (problems.length) {
  for (const problem of problems) console.error(`audit: ${problem}`);
  process.exit(1);
}
