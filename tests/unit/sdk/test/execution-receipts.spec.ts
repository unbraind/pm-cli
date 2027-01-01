import { describe, expect, it } from "vitest";
import {
  countNameFilteredNodeTests,
  detectEmptyLinkedTestRun,
  findLinkedTestExecutionReceipt,
  renderLinkedTestRestoreCommand,
  resolveLinkedTestRestoreScope,
} from "../../../../src/sdk/test/execution-receipts.js";

describe("restore command scope", () => {
  it("adds --pm-path only for an explicit tracker root and shell-quotes every unsafe path", () => {
    const posix = { platform: "linux" as const };
    expect(renderLinkedTestRestoreCommand("pm-1", posix)).toBe("pm test pm-1 --list");
    expect(renderLinkedTestRestoreCommand("pm-1", { ...posix, trackerPath: "   " })).toBe("pm test pm-1 --list");
    expect(renderLinkedTestRestoreCommand("pm-1", { ...posix, trackerPath: "/srv/repo/.agents/pm" })).toBe(
      "pm test pm-1 --list --pm-path /srv/repo/.agents/pm",
    );
    expect(renderLinkedTestRestoreCommand("pm-1", { ...posix, trackerPath: "/srv/my repo/.agents/pm" })).toBe(
      'pm test pm-1 --list --pm-path "/srv/my repo/.agents/pm"',
    );
    // `$` and backticks are escaped, so copying the command never expands them.
    expect(renderLinkedTestRestoreCommand("pm-1", { ...posix, trackerPath: "/tmp/$HOME/`id`" })).toBe(
      'pm test pm-1 --list --pm-path "/tmp/\\$HOME/\\`id\\`"',
    );
    expect(renderLinkedTestRestoreCommand("pm-1", { platform: "win32", trackerPath: "C:\\my repo\\pm" })).toBe(
      'pm test pm-1 --list --pm-path "C:\\my repo\\pm"',
    );
  });

  it("keeps an explicit or PM_PATH-selected tracker and leaves a discovered one implicit", () => {
    const previous = process.env.PM_PATH;
    try {
      delete process.env.PM_PATH;
      expect(resolveLinkedTestRestoreScope({ path: "/srv/flag", noExtensions: true }, "/srv/root")).toEqual({
        trackerPath: "/srv/flag",
        noExtensions: true,
      });
      expect(resolveLinkedTestRestoreScope({}, "/srv/root").trackerPath).toBeUndefined();
      process.env.PM_PATH = "relative/pm";
      expect(resolveLinkedTestRestoreScope({}, "/srv/root").trackerPath).toBe("/srv/root");
      // A blank --path falls through to PM_PATH, exactly as resolvePmRoot does.
      expect(resolveLinkedTestRestoreScope({ path: "  " }, "/srv/root").trackerPath).toBe("/srv/root");
    } finally {
      if (previous === undefined) delete process.env.PM_PATH;
      else process.env.PM_PATH = previous;
    }
  });

  it("keeps --no-extensions when the narrowed invocation suppressed extensions", () => {
    expect(renderLinkedTestRestoreCommand("pm-1", { platform: "linux", noExtensions: true, trackerPath: "/srv/pm" })).toBe(
      "pm test pm-1 --list --no-extensions --pm-path /srv/pm",
    );
  });
});

describe("linked-test runner receipts", () => {
  it.each([
    ["# tests 3", "reported_tests"],
    ["ℹ pass 2", "reported_passes"],
    ["Tests 4 passed", "tests_passed"],
    ["4 passed in 0.2s", "passed_count"],
    ["Tests: 2 passed, 5 total", "passed_count"],
    [" 2 pass\n 0 fail", "bun_pass_count"],
    ["Ran 3 tests across 1 file. [12ms]", "bun_executed_tests"],
  ])("recognizes the executed count in %s", (output, code) => {
    expect(findLinkedTestExecutionReceipt(output, "")).toEqual({
      code,
      stream: "stdout",
    });
  });

  it("retains Bun's stderr receipt and uses stdout first when both streams report execution", () => {
    expect(findLinkedTestExecutionReceipt("", "2 pass")).toEqual({
      code: "bun_pass_count",
      stream: "stderr",
    });
    expect(findLinkedTestExecutionReceipt("# tests 2", "4 pass")).toEqual({
      code: "reported_tests",
      stream: "stdout",
    });
  });

  it.each([
    ["No projects matched the filters", "no_projects_matched_filters"],
    ["No test files found", "no_test_files_found"],
    ["No tests found", "no_tests_found"],
    ["No matching test", "no_matching_tests"],
    ["collected 0 items", "collected_zero_items"],
    ["Ran 0 tests across 1 file.", "reported_zero_tests"],
    ["# tests 0\n# pass 0", "reported_zero_passes"],
    ["ℹ pass 0\nℹ tests 0", "reported_zero_passes"],
    ["# tests 0", "reported_zero_tests"],
  ])("keeps an explicit empty summary authoritative: %s", (output, code) => {
    expect(detectEmptyLinkedTestRun("Tests 2 passed", output)).toEqual({
      code,
    });
  });

  it.each([
    "",
    "0 pass\n0 fail",
    "tests completed",
    "Ran 0 tests across 0 files.",
  ])(
    "requires positive execution evidence rather than inferring it from %s",
    (output) => {
      expect(findLinkedTestExecutionReceipt(output, "")).toBeUndefined();
    },
  );

  it("does not classify successful nonzero summaries as empty", () => {
    expect(
      detectEmptyLinkedTestRun(
        "# tests 3\n# pass 3",
        "Ran 3 tests across 1 file.",
      ),
    ).toBeNull();
  });
});

describe("tests a name filter of Node selected (pm-gh1960)", () => {
  const spec = (names: string[], tests = names.length) => `${names.map((name) => `✔ ${name} (1.5ms)`).join("\n")}\nℹ tests ${tests}\nℹ pass ${tests}\n`;
  const tap = (names: string[]) => `${names.map((name, index) => `# Subtest: ${name}\nok ${index + 1} - ${name}\n  ---\n  ...`).join("\n")}\n# tests ${names.length}\n`;

  it("needs a name pattern and a summary of Node", () => {
    expect(countNameFilteredNodeTests("node --test a.test.js", spec(["a.test.js"]))).toBeUndefined();
    expect(countNameFilteredNodeTests("vitest -t selected", spec(["a.test.js"]))).toBeUndefined();
    expect(countNameFilteredNodeTests("node --test --test-name-pattern=x a.test.js", "1 passed")).toBeUndefined();
    // Node refuses this pattern and ends with an error, so there is nothing to count.
    expect(countNameFilteredNodeTests("node --test --test-name-pattern=( a.test.js", spec(["a.test.js"]))).toBeUndefined();
  });

  const selected = (command: string, output: string) => countNameFilteredNodeTests(command, output)?.selected;

  it.each([
    ["node --test --test-name-pattern=never a.test.js", ["a.test.js"], 0],
    ["node --test --test-name-pattern never ./test/a.test.mjs", ["test/a.test.mjs"], 0],
    ["node --test --test-name-pattern 'never match' \"sp ace/a.test.ts\"", ["sp ace/a.test.ts"], 0],
    ["node --test --test-name-pattern=never\\ match a.test.js", ["a.test.js"], 0],
    // The filter fits the path as well, but the runner ran it as a file: named, by a glob, or found by itself.
    ["node --test --test-name-pattern=parse test/parse.test.js", ["test/parse.test.js"], 0],
    ["node --test --test-name-pattern=parse 'test/**/*.test.{js,mjs}'", ["test/unit/parse.test.js"], 0],
    ["node --test --test-name-pattern=parse \"$PWD/test/parse.mjs\"", ["/work/test/parse.mjs"], 0],
    ["node --test --test-name-pattern=parse test//sub/../parse.js", ["test/parse.js"], 0],
    ["node --test --test-name-pattern=parse 'specs/*.spec.mjs'", ["specs/parse.spec.mjs"], 0],
    ["node --test --test-reporter-destination report.js --test-coverage-include src/parse.js --test-name-pattern=parse", ["test/parse.test.js"], 0],
    ["node --test --test-coverage-exclude 'vendor/**' --test-name-pattern=parse", ["test/parse.test.js"], 0],
    ["node --test --test-name-pattern=parse /work/test/*.js", ["/work/test/parse.js"], 0],
    ["node --test --test-name-pattern=parse", ["test/parse.test.js", "src/parse-test.mjs", "test/deep/parse.cts", "test-parse.js"], 0],
    ["npm test -- --test-name-pattern=parse", ["parse_test.ts"], 0],
    ["node --import ./setup.mjs --test --test-name-pattern=parse", ["parse.test.js"], 0],
    ["node --test --test-name-pattern=never run--test-name-pattern.test.js", ["run--test-name-pattern.test.js"], 0],
    ["sh -c 'node --test --test-name-pattern=missing test/a.test.js'", ["test/a.test.js"], 0],
    // Another command of the line names other files.
    ["node build.js && node --test --test-name-pattern=parse", ["parse.test.js"], 0],
    // Tests that are named like a script.
    ["node --test --test-name-pattern=fixture", ["fixtures/a.js", "fixtures/b.js"], 2],
    ["node --test --test-name-pattern fixtures/y.js test/paths.test.mjs", ["fixtures/y.js"], 1],
    ["node --test --test-name-pattern=fixture 'test/*.mjs'", ["fixtures/a.js"], 1],
    ["node --test --test-name-pattern=fixture '**/*.test.{js,mjs}'", ["fixtures/a.js"], 1],
    ["node --test --test-name-pattern=fixture test/run.test.js", ["test/fixtures/a.js"], 1],
    ["node --test --test-name-pattern=/fixture/g", ["fixtures/a.js", "fixtures/b.js", "fixtures/c.js"], 3],
    ["node --test --test-name-pattern=parses", ["parses.spec.js"], 1],
    ["node --test --test-name-pattern=parses test/a.test.js", ["parses ✔ sample.js"], 1],
    // What the shell fills in cannot prove that a name does not match.
    ["node --test --test-name-pattern=\"$CASE\" test/paths.test.mjs", ["fixtures/y.js"], 1],
    ["node --test --test-name-pattern=\"$CASE\" test/paths.test.mjs", ["test/paths.test.mjs"], 0],
    ["node --test --test-name-pattern='^fixtures/y.js$' test/paths.test.mjs", ["fixtures/y.js"], 1],
    ["node --test --test-name-pattern=/NEVER/i", ["never", "test/b.test.cjs"], 1],
    ["node --test --test-name-pattern=never --test-name-pattern=adds", ["adds numbers", "test/b.test.tsx"], 1],
  ])("%s", (command, names, expected) => {
    expect(selected(command, spec(names))).toBe(expected);
    expect(selected(command, tap(names))).toBe(expected);
  });

  it("finds several runs empty together and never goes below zero", () => {
    const command = "node --test --test-name-pattern=never a.js && node --test --test-name-pattern=never b.js";
    expect(selected(command, `${spec(["a.js"])}${spec(["b.js"])}`)).toBe(0);
    expect(selected(command, `${spec(["a.js"])}${spec(["never say never"])}`)).toBeUndefined();
    // One of them printed no summary, so nothing is known about it.
    expect(selected(command, spec(["a.js", "b.js"], 1))).toBeUndefined();
    expect(selected("node --test --test-name-pattern=never && node --test --test-name-pattern=missing", `${spec(["test/a.js"])}${spec(["test/parse.js"])}`)).toBe(0);
    for (const other of ["--test-reporter=junit", "--test-reporter=spec --test-reporter-destination=out.txt"]) {
      expect(selected(`node --test --test-name-pattern=never a.js && node --test ${other} --test-name-pattern=adds a.js`, spec(["a.js"]))).toBeUndefined();
    }
  });

  it("knows nothing about a run that may not have started, and about one a shell runs without a filter", () => {
    for (const first of ["npm test", "sh -c 'node --test b.js'", "node --test --test-name-pattern=report b.js"]) {
      expect(selected(`${first} || node --test --test-name-pattern=never a.js`, spec(["report.js"])), first).toBeUndefined();
    }
    expect(selected("npm test || sh -c 'node --test --test-name-pattern=never a.js'", spec(["report.js"]))).toBeUndefined();
    expect(selected("node --test --test-name-pattern=never a.js && sh -c 'node --test b.js'", `${spec(["a.js"])}`)).toBeUndefined();
    // It is the first one that may fail here.
    expect(selected("node --test --test-name-pattern=never a.js || true", spec(["a.js"]))).toBe(0);
    // What follows the fallback does run.
    for (const first of ["cd app || exit 1;", "cd app || exit 1\n"]) expect(selected(`${first} node --test --test-name-pattern=never a.js`, spec(["a.js"])), first).toBe(0);
    // Behind `||` nothing is certain to have run, also not in a group or on the next line.
    for (const [first, last] of [["npm test || (echo retry &&", ")"], ["npm test || { echo retry;", "; }"], ["npm test ||\n", ""], ["npm test || \n", ""], ["npm test || cat |\n", ""], ["npm test || true &&\n", ""]]) {
      expect(selected(`${first} node --test --test-name-pattern=never a.js ${last}`, spec(["a.js"])), first).toBeUndefined();
    }
  });

  it("tells a test file with a blank in its name from a command, and a file that runs its own tests from a filtered run", () => {
    expect(selected('node --test --test-name-pattern=fixture "my tests/cli--test.test.mjs"', spec(["test/fixture.js"]))).toBe(1);
    expect(selected('node --test --test-name-pattern=fixture "my --test.test.mjs"', spec(["test/fixture.js"]))).toBe(1);
    for (const skip of ["--test-skip-pattern='skip --test'", "--test-skip-pattern 'skip --test'"]) expect(selected(`node --test --test-name-pattern=missing ${skip} a.test.mjs`, spec(["a.test.mjs"])), skip).toBe(0);
    expect(selected('echo "$(node --test --test-name-pattern=report a.mjs)" && node --test --test-name-pattern=missing b.mjs >/dev/null', spec(["report.js"]))).toBeUndefined();
    // The shell runs nothing inside single quotes or behind a backslash, and tests are often named with backticks.
    for (const pattern of ["'renders `draft` for $(x)'", '"renders \\`draft\\`"', "renders\\ \\`draft\\`"]) expect(selected(`node --test --test-name-pattern=${pattern} a.test.mjs`, spec(["a.test.mjs"])), pattern).toBe(0);
    expect(selected(`node --test --test-name-pattern=missing --test-skip-pattern "it's $(node --test b.mjs)" a.mjs # it's`, spec(["report.js"]))).toBeUndefined();
    expect(selected('echo "cost $\\\\(USD)" && node --test --test-name-pattern=missing a.test.mjs', spec(["a.test.mjs"]))).toBe(0);
    // A report that is sent away is not the one that was read.
    const filtered = "node --test --test-reporter=spec --test-name-pattern=missing a.mjs";
    for (const command of [
      `node b.mjs && echo 'node --test --test-name-pattern=report b.mjs' && ${filtered} >/dev/null`,
      `sh -c "printf '%s' \\$(node b.mjs >&2)" && ${filtered} > out.txt`,
      `npm test && ${filtered} 1>>out.txt`,
    ]) expect(selected(command, spec(["report.js"])), command).toBeUndefined();
    for (const stream of ["1>&2", ">&2", "2>/dev/null", "2>&1 | tee out.txt"]) expect(selected(`${filtered} ${stream}`, spec(["a.mjs"])), stream).toBe(0);
    // What only a shell follows leaves every count open, also when the line is a plain run otherwise.
    for (const command of [
      "npm test || if true; then node --test --test-name-pattern=missing a.mjs; fi",
      "for file in a.mjs b.mjs; do node --test --test-name-pattern=missing $file; done",
      'node --test --test-name-pattern=missing --test-skip-pattern "$(node --test b.mjs >&2; printf never)" a.mjs >/dev/null',
      "node --test --test-name-pattern=missing `git ls-files`",
    ]) expect(selected(command, spec(["report.js"])), command).toBeUndefined();
    // Without `--test` a file can run its tests itself, and this reporter prints no summary of them.
    expect(selected("node --test --test-name-pattern=missing a.mjs && node --test-reporter=dot b.test.mjs", spec(["a.mjs"]))).toBeUndefined();
  });

  it("reads a Windows path and the escapes of TAP", () => {
    expect(selected("node --test --test-name-pattern=never test/a.test.js", tap(["test\\\\a.test.js"]))).toBe(0);
  });

  it("never takes a test that prints the lines of another runner for none", () => {
    expect(selected("node --test --test-name-pattern=adds a.test.js", spec(["inner.test.js", "adds numbers"], 1))).toBe(1);
  });

  it("counts one run that two reporters write once", () => {
    const command = "node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter tap --test-reporter-destination stderr --test-name-pattern=adds a.test.js b.test.js";
    expect(selected(command, `${spec(["adds numbers", "b.test.js"])}${tap(["adds numbers", "b.test.js"])}`)).toBe(1);
  });

  it("gives no count for several runs once any test ran", () => {
    expect(countNameFilteredNodeTests("node --test --test-name-pattern=slow a.test.js && node --test --test-name-pattern=slow b.test.js", "# tests 1\n# skipped 1\n# tests 1\n# skipped 1\n")).toEqual({ selected: 2, executed: 0 });
    // One run only skipped, the other ran a test: whichever report comes first, there is no count.
    const skipped = ["ℹ tests 1", "ℹ skipped 1", ""].join("\n");
    expect(countNameFilteredNodeTests("node --test --test-name-pattern=adds a.test.js", skipped)).toEqual({ selected: 1, executed: 0 });
    expect(selected("node --test --test-name-pattern=adds a.test.js && node --test --test-name-pattern=adds b.test.js", `${skipped}${tap(["adds lists"])}`)).toBeUndefined();
    expect(selected("node --test --test-name-pattern=adds a.test.js && node --test --test-reporter=tap --test-name-pattern=adds b.test.js", `${spec(["adds numbers"])}${tap(["adds lists"])}`)).toBeUndefined();
    expect(selected("node --test --test-name-pattern=adds a.test.js && node --test b.test.js", spec(["adds numbers", "other"]))).toBeUndefined();
    expect(selected("sh -c 'node --test --test-name-pattern=adds a.test.js; node --test b.test.js'", spec(["adds numbers", "other"]))).toBeUndefined();
    // The report does not tell which of the two started.
    expect(selected("node --test --test-name-pattern=missing test/a.test.mjs || node --test test/b.test.mjs", spec(["test/a.test.mjs"]))).toBeUndefined();
  });

  it.each([
    // Of an unfiltered run, of a run that leaves the search to Node, and of one that names another file (GH-1964).
    ["node --test --test-name-pattern=missing a.test.mjs && node --test b.test.mjs", ["a.test.mjs", "report.js"]],
    ["node --test --test-name-pattern=fixture outer.test.mjs && node --test --test-name-pattern=missing", ["test/fixture.js"]],
    ["node --test --test-name-pattern=missing; node --test --test-name-pattern=parse", ["test/a.js", "test/parse.js"]],
  ])("takes a test named like a script for a test when several runs are in one report: %s", (command, names) => {
    expect(countNameFilteredNodeTests(command, spec(names))).toBeUndefined();
    expect(countNameFilteredNodeTests(command, tap(names))).toBeUndefined();
    expect(countNameFilteredNodeTests(command, `${spec(names)}${tap(names)}`)).toBeUndefined();
  });

  it("counts a single run beside commands that run no tests, and none beside a script that reports a run of its own", () => {
    for (const other of ["echo --test", "echo node --test", "printf '%s\\n' --test", "grep -- --test README.md", "node build.js"]) {
      expect(countNameFilteredNodeTests(`${other} && node --test --test-name-pattern=never a.js`, spec(["a.js"])), other).toEqual({ selected: 0, executed: 0 });
    }
    // `npm test` can start the runner too, and its report holds a test named like a script.
    expect(countNameFilteredNodeTests("npm test && node --test --test-name-pattern=never a.js", `${spec(["report.js"])}${spec(["a.js"])}`)).toBeUndefined();
    for (const runner of ["/usr/bin/node", "node.exe --no-warnings", '"$NODE"', "npx tsx", "(node"]) {
      expect(countNameFilteredNodeTests(`node --test --test-name-pattern=never a.js && ${runner} --test b.js`, spec(["a.js", "b.js"])), runner).toBeUndefined();
    }
    // A test of another run can have the name of the file as well.
    expect(countNameFilteredNodeTests("node --test --test-name-pattern=never a.js && node --test b.js", spec(["a.js", "a.js"]))).toBeUndefined();
  });

  it("expects one summary of a run, or one for each reporter that prints one", () => {
    const count = (flags: string, output: string) => countNameFilteredNodeTests(`node --test --test-name-pattern=never ${flags} a.js`, output);
    const none = { selected: 0, executed: 0 };
    const twice = "--test-reporter=spec --test-reporter-destination=stdout --test-reporter=spec --test-reporter-destination=stderr";
    expect(count(twice, `${spec(["a.js"])}${spec(["a.js"])}`)).toEqual(none);
    expect(count("--test-reporter spec", spec(["a.js"]))).toEqual(none);
    expect(count("--test-reporter=tap --test-reporter-destination=/dev/stdout", tap(["a.js"]))).toEqual(none);
    // Only the first one prints, so the second summary is of another run.
    const toFile = "--test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=out.tap";
    expect(count(toFile, spec(["a.js"]))).toEqual(none);
    expect(count(toFile, `${spec(["a.js"])}${tap(["report.js"])}`)).toBeUndefined();
    expect(count("--test-reporter=./own.mjs", spec(["a.js"]))).toBeUndefined();
    expect(count("", `${spec(["a.js"])}${tap(["report.js"])}`)).toBeUndefined();
  });

  it("finds a file behind a line that another file left open", () => {
    expect(selected("node --test --test-name-pattern=missing test/a.test.js", "loading fixtures...✔ test/a.test.js (25ms)\nℹ tests 1\n")).toBe(0);
  });

  it("leaves skipped tests out of those that ran", () => {
    const command = "node --test --test-name-pattern=adds a.test.js";
    expect(countNameFilteredNodeTests(command, "﹣ adds later (1ms) # SKIP\n✔ adds now (1ms)\nℹ tests 2\nℹ skipped 1\n")).toEqual({ selected: 2, executed: 1 });
    expect(countNameFilteredNodeTests(command, "ok 1 - adds later # SKIP\n# tests 1\n# skipped 1\n")).toEqual({ selected: 1, executed: 0 });
  });

  it("counts an entry with children as what it is", () => {
    const children = "▶ fixtures/x.js\n  ✔ adds inner (1ms)\n✔ fixtures/x.js (4ms)\nℹ tests 1\n";
    expect(selected("node --test --test-name-pattern=adds", children)).toBe(1);
  });
});
