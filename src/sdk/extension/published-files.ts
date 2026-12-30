/**
 * @module sdk/extension/published-files
 *
 * Asks npm which files of a package folder it would publish, so that an install from the
 * folder and one from its archive give the same managed copy (GH-1883). npm decides it
 * alone: its rules for `files`, ignore files and bundled packages are not repeated here.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { readOptionalRegularFile } from "../../core/fs/fs-utils.js";
import { runNpmCommand } from "./install-sources.js";

const execFileAsync = promisify(execFile);

/** The files of one extension folder that npm publishes, by their path below it with `/` between the names. */
export interface PublishedFiles {
  /** Published files. */
  readonly files: ReadonlySet<string>;
  /** Every folder that holds one of them, at any depth. */
  readonly folders: ReadonlySet<string>;
  /** Packages that npm bundles from the `node_modules` of this folder; those of a package root above it are not in the selection. */
  readonly bundled: readonly string[];
}

/** What npm said about a folder: its files, or a reason why the whole folder is copied. */
export type PublishedFilesAnswer =
  | { readonly published: PublishedFiles }
  | {
      /** `npm_unavailable`: npm gave no usable answer. `required_files`: it leaves out files the extension starts from. */
      readonly whole_folder: "npm_unavailable" | "required_files";
      /** The files npm leaves out although the extension needs them. */
      readonly files: readonly string[];
    };

/** Runs npm in a folder and returns what it prints. */
export type NpmRunner = (args: string[], cwd: string, signal?: AbortSignal) => Promise<string>;

/** A list of 10,000 files takes more than the megabyte that a child process may print by default. */
const MAXIMUM_LIST_BYTES = 64 * 1024 * 1024;
const LIST_TIMEOUT_MS = 60_000;

/** npm's settings that name a workspace. `npm run -w` hands them to pm, and the package is packed as itself. */
const WORKSPACE_SETTING = /^npm_config_(?:workspaces?|include_workspace_root)$/iu;

/** npm as an install runs it, with room for a long list and an end if it hangs. */
const runNpm: NpmRunner = (args, cwd, signal) => runNpmCommand(args, cwd, ((file: string, argv: string[], options: object) =>
  execFileAsync(file, argv, { ...options, maxBuffer: MAXIMUM_LIST_BYTES, timeout: LIST_TIMEOUT_MS, signal, windowsHide: true })) as unknown as typeof execFileAsync,
process.platform, Object.fromEntries(Object.entries(process.env).filter(([name]) => !WORKSPACE_SETTING.test(name))));

/** Read a JSON object from a file; anything else reads as an empty one. */
async function readJsonObject(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await readOptionalRegularFile(file))?.replace(/^\uFEFF/u, "") ?? "{}");
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The files and bundled packages of npm's receipt, an array of one or, since npm 12, an object with one name. */
function readReceipt(stdout: string): { files: string[]; bundled: string[] } | undefined {
  let receipts: unknown[];
  try {
    receipts = Object.values(JSON.parse(stdout) as object);
  } catch {
    return undefined;
  }
  const receipt = receipts.length === 1 ? receipts[0] as { files?: unknown; bundled?: unknown } | null : undefined;
  if (!Array.isArray(receipt?.files)) return undefined;
  const files = receipt.files.map((file: { path?: unknown } | null) => file?.path);
  if (files.length === 0 || !files.every((file): file is string => typeof file === "string" && file.length > 0)) return undefined;
  const bundled = Array.isArray(receipt.bundled) ? receipt.bundled.filter((name): name is string => typeof name === "string") : [];
  return { files, bundled };
}

/** Keep the files below one folder of the package, named from there, with every folder that holds one. */
function selectBelow(files: readonly string[], folder: string, bundled: readonly string[]): PublishedFiles {
  const prefix = folder === "" ? "" : `${folder}/`;
  const selected = new Set(files.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length)));
  const folders = new Set<string>();
  for (const file of selected) {
    for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) folders.add(file.slice(0, end));
  }
  return { files: selected, folders, bundled: folder === "" ? bundled : [] };
}

/** The files an extension starts from: its manifest and the entry it names. */
async function requiredFiles(folder: string): Promise<string[]> {
  const { entry } = await readJsonObject(path.join(folder, "manifest.json"));
  return ["manifest.json", ...(typeof entry === "string" && entry.trim() !== "" ? [path.posix.normalize(entry.trim().replaceAll("\\", "/"))] : [])];
}

/**
 * Ask npm which files of an extension folder a package publishes. Undefined where there is
 * nothing to ask: npm packs only a package with a name and a version, and an extension
 * outside the package folder is not part of it. A list without the manifest or the entry
 * is not used, because the extension works from the folder today and would not from it.
 */
export async function listPublishedFiles(packageRoot: string, extensionFolder: string, signal?: AbortSignal, npm: NpmRunner = runNpm): Promise<PublishedFilesAnswer | undefined> {
  const { name, version } = await readJsonObject(path.join(packageRoot, "package.json"));
  if (typeof name !== "string" || name === "" || typeof version !== "string" || version === "") return undefined;
  const [root, extension] = await Promise.all([packageRoot, extensionFolder].map((folder) => fs.realpath(folder)));
  const folder = path.relative(root!, extension!).split(path.sep).join("/");
  if (folder === ".." || folder.startsWith("../") || path.isAbsolute(folder)) return undefined;
  signal?.throwIfAborted();
  // No script of the package runs, and a folder inside a workspace is packed as itself.
  const answer = await npm(["pack", ".", "--dry-run", "--json", "--ignore-scripts", "--workspaces=false", "--no-update-notifier", "--logs-max=0"], root!, signal).then(readReceipt, () => undefined);
  signal?.throwIfAborted();
  if (answer === undefined) return { whole_folder: "npm_unavailable", files: [] };
  const published = selectBelow(answer.files, folder, answer.bundled);
  const missing = (await requiredFiles(extension!)).filter((file) => !published.files.has(file));
  return missing.length > 0 ? { whole_folder: "required_files", files: missing } : { published };
}

