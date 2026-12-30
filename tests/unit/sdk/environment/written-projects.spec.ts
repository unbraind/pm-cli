/** pm-4164wr: the projects an invocation writes to, found by the place the operating system writes to. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandWriteTarget } from "../../../../src/sdk/cli-contracts/command-write-contracts.js";
import { discoverWrittenProjects, followWrittenPath, type InvocationSelection } from "../../../../src/sdk/environment/written-projects.js";

const manifest = (version: string) => JSON.stringify({ devDependencies: { "@unbrained/pm-cli": version } });
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-written-")));
  // Outside a repository only a folder with a manifest governs what lies below it.
  await writeFile(path.join(root, "package.json"), "{}");
  for (const name of ["PM_PATH", "PM_SOURCE_WORKSPACE_ROOT", "PM_SOURCE_PM_PATH"]) vi.stubEnv(name, "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** Create a folder, with a manifest that pins a version when one is given. */
async function folder(name: string, version?: string): Promise<string> {
  const created = path.join(root, name);
  await mkdir(created, { recursive: true });
  if (version !== undefined) await writeFile(path.join(created, "package.json"), manifest(version));
  return created;
}

/** The pins of the written projects, as folder and version. */
function pinsOf(target: CommandWriteTarget, selection: InvocationSelection): string[] {
  return discoverWrittenProjects([target], selection).flatMap(({ pins, projectRoot }) => pins.map((pin) => `${path.relative(root, projectRoot)}@${pin.version}`));
}

describe("a file or folder a command names", () => {
  const write = (cwd: string, target: string) => pinsOf({ kind: "path", path: target }, { cwd });

  it("belongs to the project of its folder, whether or not it exists yet", async () => {
    const [pinned, free] = [await folder("pinned", "2099.1.1"), await folder("free", "2026.1.1")];
    for (const target of [".", "new.md", "docs/deep/new.md", path.join(pinned, "x", "y")]) expect(write(pinned, target), target).toEqual(["pinned@2099.1.1"]);
    expect(write(free, "../pinned/new.md")).toEqual(["pinned@2099.1.1"]);
    expect(write(pinned, "../free/new.md")).toEqual(["free@2026.1.1"]);
  });

  it("counts a pin that only a lockfile holds, also outside a repository", async () => {
    const locked = await folder("locked");
    await writeFile(path.join(locked, "package-lock.json"), JSON.stringify({ packages: { "node_modules/@unbrained/pm-cli": { version: "2099.1.1" } } }));
    expect(write(locked, "report.md")).toEqual(["locked@2099.1.1"]);
  });

  it("is judged by the folder of a link and by the place it leads to, as the operating system follows it", async () => {
    const [pinned, free] = [await folder("pinned", "2099.1.1"), await folder("free", "2026.1.1")];
    await folder("free/sub");
    await symlink(path.join(pinned, "not-there-yet.md"), path.join(free, "report.md"));
    await symlink("../free/sub", path.join(pinned, "link"), "junction");
    expect(write(free, "report.md")).toEqual(["free@2026.1.1", "pinned@2099.1.1"]);
    expect(write(pinned, "link/new.md")).toEqual(["pinned@2099.1.1", "free@2026.1.1"]);
    expect(write(pinned, "link/../new.md")).toEqual(["pinned@2099.1.1", "free@2026.1.1"]);
    expect(write(free, " ../pinned/new.md ")).toEqual(["free@2026.1.1", "pinned@2099.1.1"]);
    // The dots go up from the folder the link leads to, not from the link.
    expect(followWrittenPath(pinned, "link/../proof.json")).toBe(path.join(free, "proof.json"));
    expect(followWrittenPath(pinned, "./a//../b")).toBe(path.join(pinned, "b"));
  });

  it.runIf(process.platform !== "win32")("counts the end of a link whose name a handler shortens before it writes", async () => {
    const [pinned, free, other] = [await folder("pinned", "2099.1.1"), await folder("free", "2026.1.1"), await folder("other/tmp")];
    await symlink(other, path.join(free, "tmp"));
    await symlink(path.join(pinned, "result.json"), path.join(free, "result"));
    expect(write(free, "tmp/../result")).toContain("pinned@2099.1.1");
  });

  it("ends at a loop of links", async () => {
    await symlink("b", path.join(root, "a"));
    await symlink("a", path.join(root, "b"));
    expect(path.dirname(followWrittenPath(root, "a"))).toBe(root);
  });
});

describe("a checkout around a tracker", () => {
  /** A repository that pins one version, with a package below it that pins another. */
  async function nested(): Promise<{ repository: string; pmRoot: string }> {
    const repository = await folder("repo", "2099.1.1");
    await mkdir(path.join(repository, ".git"));
    const pmRoot = path.join(await folder("repo/sub", "2026.1.1"), ".agents", "pm");
    await mkdir(pmRoot, { recursive: true });
    return { repository, pmRoot };
  }
  const both = ["repo/sub@2026.1.1", "repo@2099.1.1"].map((entry) => path.normalize(entry));

  it("counts beside the tracker when merge drivers are installed", async () => {
    const { repository, pmRoot } = await nested();
    expect(pinsOf({ kind: "tracker" }, { cwd: repository, path: pmRoot })).toEqual(both.slice(0, 1));
    expect(pinsOf({ kind: "checkout" }, { cwd: repository, path: pmRoot })).toEqual(both);
    expect(pinsOf({ kind: "checkout" }, { cwd: repository })).toEqual(both.slice(1));
  });

  it("counts for a new tracker that gets them, and not for one that exists", async () => {
    const { repository, pmRoot } = await nested();
    const init = (mergeFence: boolean) => pinsOf({ kind: "init", operand: "t", workspace: "sub", mergeFence, workspaceFiles: true }, { cwd: repository });
    expect(init(true)).toEqual(both);
    expect(init(false)).toEqual(both.slice(0, 1));
    // Without a workspace folder of its own, a tracker gets the files of the workspace at the root of the checkout.
    const custom = (workspaceFiles: boolean) => pinsOf({ kind: "init", operand: "./sub/custom", mergeFence: false, workspaceFiles }, { cwd: repository });
    expect(custom(true)).toEqual(both);
    expect(custom(false)).toEqual(both.slice(0, 1));
    await writeFile(path.join(pmRoot, "settings.json"), "{}");
    expect(init(true)).toEqual(both.slice(0, 1));
  });

  it("counts where the index or the merge receipts of the clone change", async () => {
    const { repository, pmRoot } = await nested();
    const sub = path.join(repository, "sub");
    expect(pinsOf({ kind: "repository" }, { cwd: root, pmRoot })).toEqual(both.slice(1));
    // The item path arrives as Git writes it, with quotes and either separator. Without a clone there is no receipt.
    const receipt = (cwd: string, itemPath: string) => pinsOf({ kind: "merge-receipt", itemPath }, { cwd });
    for (const itemPath of ["tasks/t-1.toon", ' "tasks/t-1.toon" ', "tasks\\t-1.toon"]) expect(receipt(sub, itemPath), itemPath).toEqual([...both].reverse());
    expect(receipt(root, "repo/sub/tasks/t-1.toon")).toEqual([]);
  });

  it("counts for a change of the item types only where they are installed", async () => {
    const { repository, pmRoot } = await nested();
    const fence = () => pinsOf({ kind: "merge-fence" }, { cwd: repository, pmRoot });
    expect(fence()).toEqual([]);
    // Attributes that cannot be read stop no command.
    await mkdir(path.join(repository, ".gitattributes"));
    expect(fence()).toEqual([]);
    await rm(path.join(repository, ".gitattributes"), { recursive: true });
    await writeFile(path.join(repository, ".gitattributes"), "# pm-cli:merge-drivers:disabled\n");
    expect(fence()).toEqual([]);
    await writeFile(path.join(repository, ".gitattributes"), "# pm-cli:merge-drivers:v2:start\n");
    expect(fence()).toEqual(both.slice(1));
    // Outside a repository there is no checkout.
    expect(pinsOf({ kind: "merge-fence" }, { cwd: root, path: await folder("alone", "2026.1.1") })).toEqual([]);
  });
});
