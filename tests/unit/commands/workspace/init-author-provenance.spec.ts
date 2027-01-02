import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCreate } from "../../../../src/cli/commands/lifecycle/create.js";
import { runInit } from "../../../../src/cli/commands/workspace/init.js";
import { runWithHarnessDetectionSignals } from "../../../../src/core/shared/author.js";
import { readSettings } from "../../../../src/core/store/settings.js";

const originalPmAuthor = process.env.PM_AUTHOR;

afterEach(() => {
  if (originalPmAuthor === undefined) {
    delete process.env.PM_AUTHOR;
  } else {
    process.env.PM_AUTHOR = originalPmAuthor;
  }
});

describe("initialized workspace author provenance", () => {
  it("notes what a repeated call found only for a known author where the tracker asks for one", async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "pm-init-repeated-"));
    const pmRoot = path.join(workspace, ".agents", "pm");
    const settingsPath = path.join(pmRoot, "settings.json");
    delete process.env.PM_AUTHOR;
    const init = (env: Record<string, string>, agentGuidance?: string) => runWithHarnessDetectionSignals({ env, argv: [] }, () => runInit(undefined, {}, { workspace, defaults: true, mergeFence: false, ...(agentGuidance === undefined ? {} : { agentGuidance }) }));
    try {
      await init({}, "add");
      // The guidance was declined once and is there now, which the settings do not say yet.
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { agent_guidance: object; mutation_guard: object };
      const unnoted = { ...settings, mutation_guard: { ...settings.mutation_guard, require_attributed_author: true }, agent_guidance: { ...settings.agent_guidance, prompt_completed: true, declined: true, declined_at: "2026-12-01T00:00:00.000Z" } };
      await writeFile(settingsPath, `${JSON.stringify(unnoted, null, 2)}\n`);
      // The history starts again with the settings as this spec wrote them.
      await rm(path.join(pmRoot, "history", "_workspace.jsonl"), { force: true });
      const before = await readFile(settingsPath, "utf8");
      const refused = await init({});
      expect(refused.warnings).toContain("agent_guidance:not_recorded:author_required");
      expect(await readFile(settingsPath, "utf8")).toBe(before);
      // The result tells what is stored.
      expect(refused.settings.agent_guidance).toEqual((JSON.parse(before) as typeof settings).agent_guidance);
      await writeFile(settingsPath, before.replace('"author_default": ""', '"author_default": "Unknown"'));
      expect((await init({})).warnings).toContain("agent_guidance:not_recorded:author_required");
      await writeFile(settingsPath, before);
      expect((await init({ CODEX_CI: "1", CODEX_MODEL: "gpt-codex" })).warnings.join()).not.toContain("not_recorded");
      expect(await readFile(settingsPath, "utf8")).not.toBe(before);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("keeps detected harness identity invocation-local across agents", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-agent-provenance-"),
    );
    delete process.env.PM_AUTHOR;
    try {
      await runWithHarnessDetectionSignals(
        { env: { CODEX_CI: "1", CODEX_MODEL: "gpt-codex" } },
        () =>
          runInit(
            "pm",
            { path: tempRoot },
            { defaults: true, agentGuidance: "skip" },
          ),
      );

      expect((await readSettings(tempRoot)).author_default).toBe("");

      const codexItem = await runWithHarnessDetectionSignals(
        { env: { CODEX_CI: "1", CODEX_MODEL: "gpt-codex" } },
        () =>
          runCreate(
            { title: "Codex-owned work", type: "Task" },
            { path: tempRoot },
          ),
      );
      const claudeItem = await runWithHarnessDetectionSignals(
        { env: { CLAUDE_CODE: "1", CLAUDE_MODEL: "claude-next" } },
        () =>
          runCreate(
            { title: "Claude-owned work", type: "Task" },
            { path: tempRoot },
          ),
      );

      expect(codexItem.item.author).toBe("harness:codex");
      expect(claudeItem.item.author).toBe("harness:claude-code");
      expect((await readSettings(tempRoot)).author_default).toBe("");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
