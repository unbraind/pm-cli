/**
 * pm-gh1960: Node's runner reports a file without a matching test as one passed
 * test. Driven through the real runner, because the rule reads what it prints.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runLinkedTests } from "../../../src/sdk/test/execution.js";

let root = "";
const quote = (value: string): string => JSON.stringify(value);

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "pm-name-filter-"));
  await mkdir(path.join(root, "test"));
  const file = (name: string, body: string) => writeFile(path.join(root, "test", name), `import test, { describe } from "node:test";\n${body}\n`);
  await Promise.all([
    file("a.test.mjs", 'test("adds numbers", () => {});'),
    file("b.test.mjs", 'describe("group", () => { test("subtracts numbers", () => {}); });'),
    file("paths.test.mjs", 'describe("fixtures/x.js", () => { test("parses inner", () => {}); });\ntest("fixtures/y.js", () => {});'),
    file("marked.test.mjs", 'import { appendFileSync } from "node:fs";\nconst mark = (name) => test(name, () => appendFileSync(process.env.PM_TEST_MARKS, `${name}\\n`));\nmark("report.js");\nmark("test/fixture.js");'),
    file("skipped.test.mjs", 'test.skip("adds later", () => {});'),
    writeFile(path.join(root, "test", "script.mjs"), 'console.log("checked");\n'),
  ]);
});
afterAll(async () => rm(root, { recursive: true, force: true }));

async function run(files: string[], flags: string, options: Parameters<typeof runLinkedTests>[2] = {}) {
  const command = `node --test ${flags} ${files.map((name) => quote(path.join(root, "test", name))).join(" ")}`;
  const [result] = await runLinkedTests([{ command, scope: "project" }], 60, options);
  return result!;
}

describe.each(["spec", "tap"])("a name filter of node --test, %s report", (reporter) => {
  const filter = (pattern: string) => `--test-reporter=${reporter} --test-name-pattern=${quote(pattern)}`;

  it("is an empty run when it matches nothing, in one file and in several", async () => {
    for (const files of [["a.test.mjs"], ["a.test.mjs", "b.test.mjs"]]) {
      const result = await run(files, filter("multiplies numbers"));
      expect(result).toMatchObject({ status: "failed", failure_category: "empty_run", error: expect.stringContaining("name_filter_matched_no_test"), execution_receipt: { code: "reported_tests", executed_tests: 0 } });
    }
  }, 60_000);

  it("counts only the tests that ran when one file matches and another does not", async () => {
    expect(await run(["a.test.mjs", "b.test.mjs"], filter("adds numbers"))).toMatchObject({ status: "passed", execution_receipt: { code: "reported_tests", executed_tests: 1 } });
    expect(await run(["a.test.mjs", "b.test.mjs"], filter("numbers"))).toMatchObject({ status: "passed", execution_receipt: { executed_tests: 2 } });
  }, 60_000);

  it("counts a test and a suite that are named like a script", async () => {
    expect(await run(["paths.test.mjs"], filter("/^fixtures.y/"))).toMatchObject({ status: "passed", execution_receipt: { executed_tests: 1 } });
    expect(await run(["paths.test.mjs"], filter("parses inner"))).toMatchObject({ status: "passed", execution_receipt: { executed_tests: 1 } });
  }, 60_000);

  it("passes with no executed test when the only match is skipped, and reads a run on the error stream", async () => {
    expect(await run(["skipped.test.mjs"], filter("adds later"))).toMatchObject({ status: "passed", execution_receipt: { executed_tests: 0 } });
    const at = (name: string) => quote(path.join(root, "test", name));
    const [both] = await runLinkedTests([{ command: `node --test ${filter("adds numbers")} ${at("b.test.mjs")} && node --test ${filter("adds numbers")} ${at("a.test.mjs")} 1>&2`, scope: "project" }], 60);
    // The report does not tell two runs apart, so there is no count, but the test on the error stream keeps them from being empty.
    expect(both).toMatchObject({ status: "passed", execution_receipt: { code: "reported_tests" } });
    expect(both!.execution_receipt).not.toHaveProperty("executed_tests");
  }, 60_000);

  it("never calls several runs empty because a test that ran is named like a script (GH-1964)", async () => {
    const marks = path.join(root, `marks-${reporter}.log`);
    const at = (name: string) => quote(path.join(root, "test", name));
    const node = `node --test --test-reporter=${reporter}`;
    const both = `node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=stdout`;
    const combine = async (command: string) => {
      await writeFile(marks, "");
      const [result] = await runLinkedTests([{ command, scope: "project", env_set: { PM_TEST_MARKS: marks } }], 60);
      return { result: result!, marks: (await readFile(marks, "utf8")).trim().split("\n").filter(Boolean) };
    };
    for (const [command, ran] of [
      [`${node} --test-name-pattern=missing ${at("a.test.mjs")} && ${node} --test-skip-pattern=fixture ${at("marked.test.mjs")}`, ["report.js"]],
      [`${node} --test-name-pattern=fixture ${at("marked.test.mjs")} && ${node} --test-name-pattern=missing ${at("a.test.mjs")}`, ["test/fixture.js"]],
      // A condition of a Unix shell, whose command never started.
      ...(process.platform === "win32" ? [] : [[`${node} --test-skip-pattern=fixture ${at("marked.test.mjs")} || if true; then ${node} --test-name-pattern=missing ${at("a.test.mjs")}; fi`, ["report.js"]]] as const),
      [`${both} --test-name-pattern=report ${at("marked.test.mjs")} && ${node} --test-name-pattern=missing ${at("a.test.mjs")}`, ["report.js"]],
    ] as const) {
      const { result, marks: bodies } = await combine(command);
      expect(bodies, command).toEqual(ran);
      expect(result, command).toMatchObject({ status: "passed", execution_receipt: { code: "reported_tests" } });
      expect(result.execution_receipt, command).not.toHaveProperty("executed_tests");
    }
    const none = await combine(`${node} --test-name-pattern=missing ${at("a.test.mjs")} && ${node} --test-name-pattern=missing ${at("marked.test.mjs")}`);
    expect(none.marks).toEqual([]);
    expect(none.result).toMatchObject({ status: "failed", failure_category: "empty_run", execution_receipt: { executed_tests: 0 } });
  }, 60_000);

  it("leaves a command without a name filter as it was", async () => {
    const result = await run(["script.mjs"], `--test-reporter=${reporter}`, { failOnEmptyTestRun: true });
    expect(result).toMatchObject({ status: "passed", execution_receipt: { code: "reported_tests" } });
    expect(result.execution_receipt).not.toHaveProperty("executed_tests");
  }, 60_000);
});
