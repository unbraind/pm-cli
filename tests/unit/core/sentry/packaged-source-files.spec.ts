/** An error of an installed pm names its source file, and nothing of the folders above it (pm-sentry-symbolication). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defaultStackParser } from "@sentry/node";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as packageRoot from "../../../../src/core/packages/root.js";
import { _testOnly, ensureSentryInit } from "../../../../src/core/sentry/instrument.js";

const temporary = mkdtempSync(path.join(os.tmpdir(), "pm-sentry-files-"));
/** An installed package with the files a report may name. */
function installed(folder: string): string {
  const packageFolder = path.join(temporary, folder, "node_modules", "@unbrained", "pm-cli");
  for (const file of ["dist/a.js", "dist/cli-bundle/chunks/chunk-A.js", "dist/caf\u00e9 plans/x.js", "node_modules/yaml/index.js", "notes/private.js"]) {
    mkdirSync(path.dirname(path.join(packageFolder, file)), { recursive: true });
    writeFileSync(path.join(packageFolder, file), "");
  }
  vi.spyOn(packageRoot, "findPmPackageRootFromPath").mockReturnValue(packageFolder);
  return packageFolder;
}
/** What the stack parser of Sentry makes of the file of a frame. */
const parsed = (file: string) => defaultStackParser(`Error: x\n    at run (${file}:1:2)`)[0]!.filename!;

const outside = path.join(os.homedir(), "customer-project", "extension.js");

type Frame = Record<string, unknown>;
interface SentryEvent { exception: { values: Array<{ stacktrace: { frames: Frame[] } }> }; debug_meta?: { images?: Frame[] } }

/** The event hook pm registers, called the way the Sentry client calls it. */
async function sentEvent(event: SentryEvent): Promise<SentryEvent> {
  let hook: ((event: SentryEvent, hint: object) => SentryEvent) | undefined;
  const loaded = { init: (options: { beforeSend: typeof hook }) => { hook = options.beforeSend; }, withStreamedSpan: (span: unknown) => span, extraErrorDataIntegration: vi.fn(), captureConsoleIntegration: vi.fn(), getClient: () => undefined };
  for (const name of ["VITEST", "VITEST_WORKER_ID", "PM_SENTRY_DISABLED", "PM_TELEMETRY_DISABLED", "PM_NO_TELEMETRY", "DO_NOT_TRACK", "NODE_ENV"]) vi.stubEnv(name, undefined);
  _testOnly.resetSentryStateForTests();
  _testOnly.setSentryLoaderForTests(() => loaded as never);
  await ensureSentryInit();
  return hook!(event, {});
}

afterAll(() => rmSync(temporary, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  _testOnly.setSentryLoaderForTests();
  _testOnly.resetSentryStateForTests();
});

describe("the files an error report names", () => {
  it("are named by their place in the package, the same in the frames and in the debug images", async () => {
    const root = installed("plain");
    const bundled = path.join(root, "dist", "cli-bundle", "chunks", "chunk-A.js");
    const dependency = path.join(root, "node_modules", "yaml", "index.js");
    const { debug_meta, exception } = await sentEvent({
      exception: { values: [{ stacktrace: { frames: [
        { filename: bundled, abs_path: pathToFileURL(bundled).href, module: "chunks:chunk-A" },
        { filename: dependency, absPath: dependency },
        { filename: outside, abs_path: pathToFileURL(outside).href },
        { filename: path.join(root, "notes", "private.js") },
        { filename: `${root}/dist/../notes/private.js` },
        { filename: path.join(root, "dist", "CustomerX", "private.js") },
        { filename: "node:internal/process/task_queues" },
        { filename: "file://other-host/share/x.js" },
        // What an importer puts behind the address of a module can name a project.
        { filename: `${bundled}?workspace=/Users/alice/Acme`, abs_path: `${pathToFileURL(bundled).href}#C:/Users/alice`, module: "chunks:chunk-A.js?workspace=C:/Users/alice/Acme" },
        // A network share after Sentry has taken file:// off, and names without a folder.
        { filename: "filesrv/share/Alice/project/node_modules/@unbrained/pm-cli/dist/cli-bundle/sdk.js" },
        { filename: "[eval]" },
        { filename: "C:/Users/Alice/Acme%231/node_modules/@unbrained/pm-cli/dist/cli-bundle/sdk.js" },
        { filename: path.join(root, "dist", "caf\u00e9 plans", "x.js") },
        {},
      ] } }] },
      debug_meta: { images: [{ type: "sourcemap", code_file: bundled, debug_id: "a" }, { type: "sourcemap", code_file: outside, debug_id: "b" }, { type: "other" }] },
    });
    const chunk = "app:///dist/cli-bundle/chunks/chunk-A.js";
    expect(exception.values[0]!.stacktrace.frames).toEqual([
      { filename: chunk, abs_path: chunk, module: "chunks:chunk-A" },
      { filename: "app:///node_modules/yaml/index.js", absPath: "app:///node_modules/yaml/index.js" },
      { filename: "[scrubbed_path]", abs_path: "[scrubbed_path]" },
      { filename: "[scrubbed_path]" },
      { filename: "[scrubbed_path]" },
      { filename: "[scrubbed_path]" },
      { filename: "node:internal/process/task_queues" },
      { filename: "[scrubbed_path]" },
      { filename: chunk, abs_path: chunk, module: "chunks:chunk-A.js" },
      { filename: "[scrubbed_path]" },
      { filename: "[eval]" },
      { filename: "[scrubbed_path]" },
      { filename: "[scrubbed_path]" },
      {},
    ]);
    expect(debug_meta!.images).toEqual([{ type: "sourcemap", code_file: chunk, debug_id: "a" }, { type: "sourcemap", code_file: "[scrubbed_path]", debug_id: "b" }, { type: "other" }]);
    expect(JSON.stringify([exception, debug_meta])).not.toContain(path.basename(os.homedir()));
  });

  it("are scrubbed where an application bundles the SDK, which has no package of pm around it", async () => {
    vi.spyOn(packageRoot, "findPmPackageRootFromPath").mockReturnValueOnce(undefined).mockImplementationOnce(() => { throw new TypeError("not a file address"); });
    const { exception } = await sentEvent({ exception: { values: [{ stacktrace: { frames: Array(2).fill(0).map(() => ({ filename: path.join(temporary, "dist", "services", "Acme", "index.js") })) } }] } });
    expect(exception.values[0]!.stacktrace.frames).toEqual([{ filename: "[scrubbed_path]" }, { filename: "[scrubbed_path]" }]);
  });

  it.each(["Team Space", "case#1", ...(process.platform === "win32" ? [] : ["what?"]), "100%", "Team%20Space", "Stra\u00dfe & Co; +1"])("are found below a folder named %s, as an address and as a path", async (folder) => {
    const root = installed(folder);
    const other = path.join(temporary, folder.includes("%20") ? "Team Space" : "Team%20Space", "node_modules", "@unbrained", "pm-cli", "dist", "CustomerX", "private.js");
    const file = path.join(root, "dist", "a.js");
    const names = [parsed(pathToFileURL(file).href), parsed(file), file, pathToFileURL(file).href, `${file}?token=a#b`, other, parsed(other), parsed(pathToFileURL(other).href)];
    const { exception } = await sentEvent({ exception: { values: [{ stacktrace: { frames: names.map((filename) => ({ filename })) } }] } });
    expect(exception.values[0]!.stacktrace.frames.map(({ filename }) => filename)).toEqual([...Array(5).fill("app:///dist/a.js"), ...Array(3).fill("[scrubbed_path]")]);
  });

  it("tell a drive from a scheme in free text", () => {
    const { scrubString } = _testOnly;
    expect(scrubString("open C:/Users/Alice/x.json or D:\\data\\y.json")).toBe("open [scrubbed_path] or [scrubbed_path]");
    expect(scrubString("see https://example.com/a and app:///dist/x.js")).toBe("see https://example.com/a and app:///dist/x.js");
  });

  it("may be absent", async () => {
    expect((await sentEvent({ exception: { values: [] }, debug_meta: {} })).debug_meta).toEqual({});
    expect(await sentEvent({ exception: { values: [] } })).not.toHaveProperty("debug_meta");
  });
});
