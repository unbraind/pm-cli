/**
 * The packaged CLI in a project that pins a newer pm: which command it refuses
 * (pm-1o4d8t, pm-4164wr), what a read leaves alone (pm-cqbh53), and what a
 * refusal offers (GH-1938).
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = path.resolve("dist/cli.js");
let root: string;
let pinned: string;
let free: string;

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the built CLI in a folder. */
function pm(cwd: string, args: readonly string[], environment: NodeJS.ProcessEnv = {}): Promise<CliRun> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd, encoding: "utf8", env: { ...process.env, PM_PATH: "", PM_SOURCE_WORKSPACE_ROOT: "", PM_SOURCE_PM_PATH: "", PM_GLOBAL_PATH: path.join(root, "global"), ...environment } }, (error, stdout, stderr) =>
      resolve({ code: error === null ? 0 : Number(error.code), stdout, stderr }),
    );
  });
}

/** Every file of a folder with its content, without the caches that every read may refresh. */
async function filesOf(folder: string): Promise<Record<string, string>> {
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  const kept = entries.map((file) => path.relative(folder, file)).filter((file) => !/(?:^|[\\/])(?:\.git|runtime|index|locks|search)[\\/]/u.test(file)).sort();
  return Object.fromEntries(await Promise.all(kept.map(async (file) => [file, await readFile(path.join(folder, file), "utf8")])));
}

const trackerOf = (project: string) => path.join(project, ".agents", "pm");

/** A package with a pending migration, a command that writes to the current folder, and one declared and one undeclared report. */
const PROBE = `import { writeFileSync } from "node:fs";
export default { activate(api) {
  api.registerMigration({ id: "pending", description: "Synthetic", mandatory: true, run: ({ pm_root }) => writeFileSync(pm_root + "/migrated", "x") });
  api.registerCommand({ name: "changelog generate", description: "Write the changelog", run: () => { writeFileSync("CHANGELOG.md", "x"); return { ok: true }; } });
  api.registerCommand({ name: "probe declared", description: "Report", read_only: true, run: () => ({ ok: true }) });
  api.registerCommand({ name: "probe undeclared", description: "Report", run: () => ({ ok: true }) });
} };
`;

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-version-pin-")));
  [pinned, free] = [path.join(root, "pinned"), path.join(root, "free")];
  await mkdir(free);
  await new Promise((resolve) => execFile("git", ["init", "-q"], { cwd: free }, resolve));
  const setup = await pm(free, ["init", "t", "--defaults", "--agent-guidance", "skip", "--no-merge-fence"]);
  expect(setup.stderr).toBe("");
  await pm(free, ["create", "Task", "First item", "--id", "one", "--description", "d"]);
  const extension = path.join(trackerOf(free), "extensions", "probe");
  await mkdir(extension, { recursive: true });
  await writeFile(path.join(extension, "manifest.json"), JSON.stringify({ name: "probe", version: "0.1.0", entry: "index.mjs", priority: 10, capabilities: ["commands", "schema"] }));
  await writeFile(path.join(extension, "index.mjs"), PROBE);
  await cp(free, pinned, { recursive: true });
  await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }));
  // The history of the item is missing, which a read completes with an empty stream elsewhere.
  await rm(path.join(trackerOf(pinned), "history", "t-one.jsonl"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("each command is judged by the pins of the folders it writes to (pm-4164wr)", () => {
  // The project counts that is written to: the selected tracker, or the folder the command runs in.
  it.each<[string, "tracker" | "folder", string[]]>([
    ["project settings", "tracker", ["config", "set", "id-prefix", "t-"]],
    ["project settings under their noun", "tracker", ["workspace", "config", "project", "set", "id-prefix", "t-"]],
    ["a package of the project", "tracker", ["package", "deactivate", "probe", "--project"]],
    ["the changelog", "folder", ["changelog", "generate"]],
    ["a new package", "folder", ["package", "init", "starter"]],
    ["the merge drivers of the checkout", "folder", ["merge", "install"]],
  ])("refuses %s only where the %s is pinned", async (_, decides, args) => {
    const before = await filesOf(pinned);
    const work = path.join(root, `work-${args.join("-")}`);
    await cp(free, work, { recursive: true });
    const [cwdRefused, trackerRefused] = decides === "tracker" ? [work, pinned] : [pinned, work];
    // merge install follows an explicit tracker to its checkout, so the tracker is selected by the environment. It
    // refuses a tracker outside the checkout, so the run that is allowed gets its own.
    const select = (project: string) => ({ PM_PATH: trackerOf(args[0] === "merge" ? work : project) });
    const [refused, allowed] = [await pm(cwdRefused, ["--json", ...args], select(trackerRefused)), await pm(trackerRefused, ["--json", ...args], select(cwdRefused))];
    expect(JSON.parse(refused.stderr)).toMatchObject({ code: "project_runtime_stale_mutation", required: expect.stringContaining(`Change the project in ${pinned} only`) });
    expect(refused.code).toBe(4);
    expect(allowed.stderr).not.toContain("project_runtime_stale_mutation");
    expect(allowed.code, allowed.stderr).toBe(0);
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("refuses a write to global settings for no project", async () => {
    for (const args of [["config", "global", "set", "id-prefix", "g-"], ["config", "set", "telemetry-tracking", "off"], ["telemetry", "clear"]]) {
      const run = await pm(pinned, args);
      expect(run.code, run.stderr).toBe(0);
    }
  });
});

describe("an older pm in a pinned project", () => {
  it.each<[string, string[]]>([
    ["a noun-first name", ["workspace", "schema", "add-type", "Hello"]],
    ["text behind the item id", ["item", "comments", "t-one", "text"]],
    ["a value that looks like an operand", ["schema", "--description", "list", "add-type", "Hello"]],
    ["a preview its handler ignores", ["workspace", "snapshot", "create", "x", "--dry-run"]],
    ["an extension command without a declaration", ["probe", "undeclared"]],
  ])("refuses a write under %s", async (_, args) => {
    const before = await filesOf(pinned);
    const refused = await pm(pinned, args);
    expect(refused.stderr).toContain("cannot mutate a project pinned to newer pm 2099.1.1");
    expect(refused.code).toBe(4);
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("changes no file with a read, and names the migration it left pending (pm-cqbh53)", async () => {
    const before = await filesOf(pinned);
    expect(Object.keys(before)).not.toContain(path.join(".agents", "pm", "history", "t-one.jsonl"));
    const reads = [["list"], ["get", "t-one"], ["history", "t-one"], ["activity"], ["stats"], ["health"], ["context", "--depth", "full"], ["delete", "t-one", "--dry-run"], ["package", "migrate", "--dry-run"], ["probe", "declared"]];
    for (const args of reads) {
      const [text, json] = await Promise.all([pm(pinned, args), pm(pinned, [...args, "--json"])]);
      expect(text.code, `${args.join(" ")}: ${text.stderr}`).toBe(0);
      expect(text.stderr, args.join(" ")).toContain("project_runtime_stale_read");
      expect(text.stderr, args.join(" ")).toContain("extension_migrations_left_pending:project:probe:pending");
      const warnings = json.stderr.trim().split("\n").map((line) => JSON.parse(line) as { code?: string; warnings?: string[] });
      expect(warnings, args.join(" ")).toContainEqual(expect.objectContaining({ code: "project_runtime_stale_read" }));
      expect(warnings.flatMap((warning) => warning.warnings ?? []), args.join(" ")).toContain("extension_migrations_left_pending:project:probe:pending");
    }
    expect(await filesOf(pinned)).toEqual(before);
  });

  it("runs the migration again with a pm that may write there", async () => {
    const work = path.join(root, "migrated");
    await cp(pinned, work, { recursive: true });
    const run = await pm(work, ["list"], { PM_ALLOW_STALE_CLI: "1" });
    expect(run.stderr).not.toContain("extension_migrations_left_pending");
    expect(Object.keys(await filesOf(trackerOf(work)))).toEqual(expect.arrayContaining(["extension-migrations.json", "migrated"]));
  });

  it("runs pm health, and names a preview that works where the command has one (GH-1938)", async () => {
    const health = await pm(pinned, ["health", "--json"]);
    expect(health.code, health.stderr).toBe(0);
    expect(JSON.parse(health.stdout)).toHaveProperty("checks");
    const refused = JSON.parse((await pm(pinned, ["gc", "--json"])).stderr) as { next_steps: string[] };
    expect(refused.next_steps.slice(0, 3)).toEqual([expect.stringContaining("installed @unbrained/pm-cli 2099.1.1"), expect.stringContaining("run it again with --dry-run"), expect.stringContaining("such as pm health")]);
    expect((await pm(pinned, ["gc", "--json", "--dry-run"])).code).toBe(0);
  });
});
