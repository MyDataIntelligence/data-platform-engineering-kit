// Fails when a vitest JSON report holds tests without a result. vitest calls a file "passed" when none of its tests failed,
// also when some of its tests have no result (the cause is not known): a green run that tested less than it says.
// usage: node scripts/check-all-ran.mjs   (npm test writes the report and runs this after a green run)
import { readFileSync } from "node:fs";
import { relative } from "node:path";

const stop = (line) => {
  console.error(line);
  process.exit(1);
};

// The report npm test writes (--outputFile.json of the test script in package.json), in the folder npm runs both scripts in.
// A fixed name and no argument: the check reads that one report and no file a caller names.
const file = "node_modules/.dpek/test-report.json";
if (process.argv.length > 2) stop(`usage: node scripts/check-all-ran.mjs (no arguments: it reads ${file}, which npm test writes)`);
let report;
try {
  report = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  stop(`the test report ${file} could not be read (${e.code ?? e.message}): whether every test ran is not known; run the tests again`);
}
if (!Array.isArray(report?.testResults)) stop(`${file} is not a vitest JSON report (no testResults): whether every test ran is not known`);

// "pending" is the reporter's word for a test that had to run and has no result; a skipped test is "skipped", a todo is "todo"
const lost = [];
let ran = 0;
let skipped = 0;
for (const f of report.testResults) {
  const tests = f.assertionResults ?? [];
  const pending = tests.filter((t) => t.status === "pending").length;
  ran += tests.filter((t) => t.status === "passed" || t.status === "failed").length;
  skipped += tests.filter((t) => t.status === "skipped" || t.status === "todo").length;
  if (pending) lost.push(`${relative(process.cwd(), f.name).replace(/\\/g, "/")}: ${pending} of ${tests.length} tests have no result (vitest calls the file ${f.status})`);
}
if (lost.length) {
  stop(`${lost.length} test file(s) have tests without a result, so this run tested less than it says:\n  ${lost.join("\n  ")}\nrun each of them alone to see why: npx vitest run <file>`);
}
console.log(`every test has a result: ${ran} ran${skipped ? `, ${skipped} skipped` : ""}, in ${report.testResults.length} file(s)`);
