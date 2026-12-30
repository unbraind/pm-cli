/**
 * Whether an action call is judged as what its handler really does. Each call runs
 * against a tracker of its own, and a call that changes a file there has to be
 * refused in a project that pins a newer pm (pm-mcp-version-pin).
 */
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PmClient } from "../../../../src/sdk/runtime.js";

type Call = Record<string, unknown>;
/** Values one parameter takes, by its place: beside the options, or in them after a dot. */
type Placements = Readonly<Record<string, readonly unknown[]>>;

const none = undefined;
let root: string;
let template: string;
let count = 0;

const trackerOf = (project: string) => path.join(project, ".agents", "pm");

/** The content of every file a call can change, without the caches of reads. */
async function filesOf(folder: string): Promise<Map<string, string>> {
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)));
  const kept = entries.filter((file) => !/(?:^|[\\/])(?:locks|index|search)[\\/]|context-usage|metadata-cache/u.test(file)).sort();
  return new Map(await Promise.all(kept.map(async (file) => [file, await readFile(path.join(folder, file), "utf8")] as const)));
}

/** Every combination of the placements as one call. */
function combine(fixed: Call, placements: Placements): Call[] {
  let calls: Array<[string, unknown][]> = [[]];
  for (const [name, values] of Object.entries(placements)) calls = calls.flatMap((call) => values.map((value) => [...call, [name, value] as [string, unknown]]));
  return calls.map((entries) => {
    const given = entries.filter(([, value]) => value !== undefined);
    const options = Object.fromEntries(given.filter(([name]) => name.startsWith(".")).map(([name, value]) => [name.slice(1), value]));
    return { ...fixed, ...Object.fromEntries(given.filter(([name]) => !name.startsWith("."))), options: { ...(fixed.options as Call | undefined), ...options } };
  });
}

/** Run a call in a project of its own, and tell whether it changed a file and whether it was refused for the pin. */
async function run(action: string, call: Call, pin: boolean): Promise<{ changed: boolean; refused: boolean; ran: boolean }> {
  count += 1;
  const project = path.join(root, `case-${count}`);
  await cp(template, project, { recursive: true });
  await writeFile(path.join(project, "package.json"), pin ? JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }) : "{}");
  const before = await filesOf(project);
  const failure = await new PmClient({ pmRoot: trackerOf(project), noExtensions: true }).run(action as never, call as never).then(() => undefined, (error: unknown) => error as { context?: { code?: string } });
  const after = await filesOf(project);
  await rm(project, { recursive: true, force: true });
  return { changed: JSON.stringify([...before]) !== JSON.stringify([...after]), refused: failure?.context?.code === "project_runtime_stale_mutation", ran: failure === undefined };
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-action-command-")));
  template = path.join(root, "template");
  await mkdir(template);
  await writeFile(path.join(template, "package.json"), "{}");
  vi.stubEnv("PM_PATH", "");
  vi.stubEnv("PM_GLOBAL_PATH", path.join(root, "global"));
  const client = new PmClient({ pmRoot: trackerOf(template), cwd: template });
  await client.init("t", { defaults: true, agentGuidance: "skip", mergeFence: false } as never);
  for (const [id, title] of [["one", "Spike: one"], ["two", "Spike: two"]]) await client.create({ type: "Task", title, id, description: "It is about package.json." } as never);
  await client.focus("t-one");
  const extension = path.join(trackerOf(template), "extensions", "probe");
  await mkdir(extension, { recursive: true });
  await writeFile(path.join(extension, "manifest.json"), JSON.stringify({ name: "probe", version: "0.1.0", entry: "index.mjs", priority: 10, capabilities: [] }));
  await writeFile(path.join(extension, "index.mjs"), "export default { activate() {} };\n");
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const name of ["PM_PATH", "PM_ALLOW_STALE_CLI", "PM_SOURCE_WORKSPACE_ROOT", "PM_SOURCE_PM_PATH"]) vi.stubEnv(name, "");
  vi.stubEnv("PM_GLOBAL_PATH", path.join(root, "global"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const switches = [none, true, false] as const;

describe("an action call is judged as what its handler does", () => {
  it.each<[string, Call, Placements, number]>([
    ["workspace", { subcommand: "snapshot", name: "new" }, { snapshotAction: [none, "", "list", "create"], ".snapshotAction": [none, "", "list", "create"], snapshot_action: [none, "create"], ".dryRun": [none, true] }, 10],
    ["schema", { name: "Hello", options: { minCount: 1 } }, { subcommand: ["list", "add-type"], ".subcommand": [none, "list"], infer: [none, true], ".infer": [none, true, "true"], apply: [none, true], ".apply": [none, false] }, 20],
    ["focus", {}, { id: [none, "", "t-two"], clear: switches, ".clear": switches, ".id": [none, "t-two"] }, 20],
    ["config", { value: "u-" }, { scope: [none, "project", "global"], ".scope": [none, "global"], configAction: [none, "get", "set"], ".configAction": [none, "get"], ".action": [none, "set"], key: ["id-prefix"] }, 10],
    ["delete", { id: "t-one" }, { dryRun: switches, dry_run: [none, true], ".dryRun": [none, false], ".dry_run": [none, true] }, 4],
    ["comments", { id: "t-one" }, { text: [none, "", "x"], ".text": [none, "x"], ".add": [none, "x"], add: [none, "x"] }, 10],
    ["stats", {}, { observe: [none, ["latency=1"]], ".observe": [none, [], ["latency=1"], "latency=1"], ".analytics": [none, { observe: ["latency=1"] }] }, 3],
    ["profile", { name: "agile" }, { subcommand: [none, "list", "apply"], ".subcommand": [none, "list", "apply"], dryRun: [none, true], ".dryRun": [none, false] }, 4],
    ["plan", { title: "x" }, { subcommand: [none, "show", "create"], ".subcommand": [none, "show", "create"], ".title": [none, "x"] }, 3],
    ["graph", { subcommand: "audit" }, { saveBaseline: [none, true, "false"], ".saveBaseline": [none, true, false, "false"], ".save_baseline": [none, true] }, 3],
    ["test", { id: "t-one" }, { background: [none, true], ".background": [none, true], add: [none, ["command=node -v"]], ".add": [none, []], ".list": [none, true] }, 4],
    ["notes", { id: "t-one" }, { ".body": [none, "x"], ".note": [none, "x"], ".stdin": [none, false], ".add": [none, "x"], ".addJson": [none, '{"text":"x"}'] }, 4],
    ["files", { id: "t-one" }, { add: [none, ["path=a.md"]], ".add": [none, ["path=a.md"]], ".discover": [none, true], ".apply": [none, true], ".lookupPath": [none, ["a.md"]] }, 4],
    ["package", { target: "probe" }, { ".deactivate": [none, true], ".scope": [none, "project", "global"], ".global": [none, true, false], global: [none, true] }, 2],
  ])("for contradictory places of the parameters of %s", async (action, fixed, placements, writes) => {
    const calls = combine(fixed, placements);
    let changing = 0;
    const missed: string[] = [];
    const overdone: string[] = [];
    for (let start = 0; start < calls.length; start += 12) {
      await Promise.all(calls.slice(start, start + 12).map(async (call) => {
        const free = await run(action, call, false);
        const pinned = await run(action, call, true);
        if (free.changed) changing += 1;
        if (pinned.changed || (free.changed && !pinned.refused)) missed.push(JSON.stringify(call));
        if (free.ran && !free.changed && pinned.refused) overdone.push(JSON.stringify(call));
      }));
    }
    expect(missed).toEqual([]);
    expect(overdone).toEqual([]);
    expect(changing, "the calls have to reach the writes").toBeGreaterThanOrEqual(writes);
  }, 120_000);

  it("judges a new tracker and a merged file by the place the handler takes, not by a parameter it ignores", async () => {
    const [free, pinned] = [path.join(root, "place-free"), path.join(root, "place-pinned")];
    for (const folder of [free, pinned]) await mkdir(folder);
    await writeFile(path.join(free, "package.json"), "{}");
    await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }));
    for (const [name, text] of [["base", "{}"], ["ours", "{}"], ["theirs", '{"x":1}']]) await writeFile(path.join(pinned, name!), text!);
    const refusal = { context: { code: "project_runtime_stale_mutation" } };
    // A folder beside the options is not read by init, which then creates the tracker where it runs.
    await expect(new PmClient({ cwd: pinned }).run("init", { prefix: "p", workspace: free, options: { defaults: true, agentGuidance: "skip", mergeFence: false } } as never)).rejects.toMatchObject(refusal);
    const driver = (more: Call) => new PmClient({ cwd: free, pmRoot: trackerOf(template) }).run("merge", { subcommand: "driver", artifact: "json", basePath: path.join(pinned, "base"), oursPath: path.join(pinned, "ours"), theirsPath: path.join(pinned, "theirs"), ...more } as never);
    // The repository around a folder of its own version gets the merge drivers, unless init is told not to install them.
    await mkdir(path.join(pinned, ".git"));
    const inner = path.join(pinned, "inner");
    await mkdir(inner);
    await writeFile(path.join(inner, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2020.1.1" } }));
    await expect(new PmClient({ cwd: inner }).run("init", { prefix: "p", options: { defaults: true, agentGuidance: "skip", noMergeFence: true } } as never)).rejects.toMatchObject(refusal);
    // Without an output the driver writes to its own side; a blank one counts as none.
    await expect(driver({ output: "" })).rejects.toMatchObject(refusal);
    await expect(driver({ options: { outputPath: path.join(pinned, "result") } })).rejects.toMatchObject(refusal);
    expect(await readFile(path.join(pinned, "ours"), "utf8")).toBe("{}");
    // The driver shortens a name before it follows the link at its end.
    if (process.platform !== "win32") {
      const aside = path.join(root, "aside", "tmp");
      await mkdir(aside, { recursive: true });
      await symlink(aside, path.join(free, "tmp"));
      await symlink(path.join(pinned, "result.json"), path.join(free, "linked"));
      await expect(driver({ outputPath: `${free}/tmp/../linked` })).rejects.toMatchObject(refusal);
    }
    // The folder a relative place starts from is the one the request names, also where that name leads through a link.
    if (process.platform !== "win32") {
      const [named, physical] = [path.join(root, "named"), path.join(root, "physical")];
      for (const folder of [named, path.join(physical, "work"), path.join(physical, "beside")]) await mkdir(folder, { recursive: true });
      await symlink(path.join(physical, "work"), path.join(named, "work"));
      await cp(pinned, path.join(named, "beside"), { recursive: true });
      await expect(new PmClient({ cwd: path.join(named, "work") }).init("p", { workspace: "../beside", defaults: true, agentGuidance: "skip", mergeFence: false } as never)).rejects.toMatchObject(refusal);
    }
    await driver({ output: path.join(pinned, "ignored"), options: { outputPath: path.join(free, "result") } });
    expect(JSON.parse(await readFile(path.join(free, "result"), "utf8"))).toEqual({ x: 1 });
  });
});
