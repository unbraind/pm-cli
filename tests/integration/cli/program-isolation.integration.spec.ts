/** The bundled programs keep their state apart from the SDK an extension imports (pm-package-size-room). */
import { spawn } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const root = path.resolve(import.meta.dirname, "../../..");

/** An extension that uses the published SDK and CLI entries at the two moments a shared state would show. */
async function installProbe(context: TempPmContext): Promise<void> {
  const folder = path.join(context.pmPath, "extensions", "probe");
  await mkdir(path.join(folder, "node_modules", "@unbrained"), { recursive: true });
  await symlink(root, path.join(folder, "node_modules", "@unbrained", "pm-cli"), "junction");
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "probe", version: "1.0.0", entry: "./index.mjs", capabilities: ["commands", "hooks"] }));
  await writeFile(path.join(folder, "index.mjs"), `
    import { runPmCli } from "@unbrained/pm-cli/cli";
    import { runAction } from "@unbrained/pm-cli/sdk/runtime";
    export async function activate(api) {
      if (process.env.PROBE === "activate") await runAction({ action: "contracts", noExtensions: true });
      api.registerCommand({ name: "probe hi", read_only: true, run: () => ({ reached: "handler" }) });
      if (process.env.PROBE !== "hooks") return;
      api.hooks.beforeCommand(async () => {
        const { write } = process.stdout;
        process.stdout.write = () => true;
        try { await runPmCli(["--no-extensions", "contracts", "--json"]); } finally { process.stdout.write = write; }
      });
      api.hooks.afterCommand(() => { console.error("the outer command ended"); });
    }`);
}

/** Run a program of the build to its end; a hang ends it and the test. */
function runProgram(context: TempPmContext, program: string, args: string[], probe: string, input = ""): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, "dist", program), ...args], { cwd: context.tempRoot, env: { ...context.env, PROBE: probe, PM_MCP_PROFILE: "full" }, timeout: 40_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${program} ended with ${code}: ${stderr}`))));
    child.stdin.end(input);
  });
}

it("lets an extension call the SDK while the MCP server activates it", async () => {
  await withTempPmPath(async (context) => {
    await installProbe(context);
    const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_run", arguments: { action: "probe-hi", cwd: context.tempRoot, path: context.pmPath } } };
    const { stdout } = await runProgram(context, "mcp/server.js", [], "activate", `${JSON.stringify(request)}\n`);
    expect(JSON.parse(stdout.trim())).toMatchObject({ result: { structuredContent: { result: { reached: "handler" } } } });
  });
}, 60_000);

it("keeps the hooks of a command through a CLI run embedded in one of them", async () => {
  await withTempPmPath(async (context) => {
    await installProbe(context);
    const { stderr } = await runProgram(context, "cli.js", ["--path", context.pmPath, "probe", "hi", "--json"], "hooks");
    expect(stderr).toContain("the outer command ended");
  });
}, 60_000);
