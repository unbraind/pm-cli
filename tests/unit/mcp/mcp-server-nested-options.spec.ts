import { describe, expect, it, vi } from "vitest";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

/**
 * pm-upi0: nested `options` keys absent from the invoked action's contract are
 * silently dropped before dispatch, so the MCP server must surface the same
 * non-breaking warnings the pm-qxwu top-level detection produces.
 */
describe("mcp nested option-key validation (pm-upi0)", () => {
  it("returns an expected usage refusal for an impossible relationship context budget", async () => {
    const server = await import("../../../src/mcp/server.js");
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        [
          "create",
          "--create-mode",
          "progressive",
          "--title",
          "Bounded relationship context",
          "--type",
          "Task",
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;
      const request = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "pm_deps",
          arguments: {
            id,
            path: context.pmPath,
            options: { format: "context", tokenBudget: 1 },
          },
        },
      };
      const writeSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);
      let response: unknown;
      try {
        await server.processRpcLine(JSON.stringify(request));
        response = JSON.parse(
          writeSpy.mock.calls.map(([chunk]) => String(chunk)).join(""),
        );
      } finally {
        writeSpy.mockRestore();
      }
      expect(response).toMatchObject({
        result: {
          isError: true,
          structuredContent: {
            result: null,
            code: 2,
            details: {
              code: "invalid_argument_value",
              field: "tokenBudget",
              recovery: {
                suggested_flags: ["--token-budget"],
                token_budget: {
                  requested_tokens: 1,
                  feasible_tokens: expect.any(Number),
                  basis: "canonical_retry",
                },
              },
            },
          },
        },
      });
    });
  });

  it("uses the transport-neutral accounting receipt for MCP content", async () => {
    const server = await import("../../../src/mcp/server.js");
    const result = { items: [{ id: "pm-one" }], hints: ["continue"] };
    const baseline = server._testOnly.resultContent(result);
    const accounted = server._testOnly.resultContent(result, [], true) as {
      content: Array<{ text: string }>;
      structuredContent: {
        result: {
          token_accounting: {
            total_bytes: number;
            accounting_receipt_bytes: number;
          };
        };
      };
    };
    const baselineText = (baseline.content as Array<{ text: string }>)[0].text;
    const receipt = accounted.structuredContent.result.token_accounting;

    expect(receipt.total_bytes).toBe(Buffer.byteLength(baselineText, "utf8"));
    expect(receipt.accounting_receipt_bytes).toBe(
      Buffer.byteLength(accounted.content[0].text, "utf8") -
        receipt.total_bytes,
    );
  });

  it("flags mutation-shaped options on read tools without rejecting the call", async () => {
    const server = await import("../../../src/mcp/server.js");
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        [
          "create",
          "--json",
          "--title",
          "Nested options",
          "--description",
          "pm-upi0 fixture",
          "--type",
          "Task",
          "--status",
          "open",
          "--author",
          "upi0-spec",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item: { id: string } }).item.id;

      const accountedRead = (await server.handleRequest({
        jsonrpc: "2.0",
        id: 0,
        method: "tools/call",
        params: {
          name: "pm_get",
          arguments: { id, path: context.pmPath, tokenAccounting: true },
        },
      })) as {
        structuredContent: {
          result: { token_accounting: { total_bytes: number } };
        };
      };
      expect(
        accountedRead.structuredContent.result.token_accounting.total_bytes,
      ).toBeGreaterThan(0);

      const response = (await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "pm_deps",
          arguments: {
            id,
            path: context.pmPath,
            options: { dep: `id=${id},kind=related` },
          },
        },
      })) as {
        structuredContent: { result: unknown; warnings?: string[] };
        isError?: boolean;
      };
      // The call still succeeds — detection is warn-only — but the silent
      // no-op is now explicit in the envelope.
      expect(response.isError).toBeUndefined();
      expect(response.structuredContent.result).toBeTruthy();
      expect(
        response.structuredContent.warnings!.some((warning) =>
          warning.includes('Unknown option "dep" for pm_deps action "deps"'),
        ),
      ).toBe(true);

      // pm_run resolves the action from its arguments and gets the same
      // nested-option validation for contract-described actions.
      const passthrough = (await server.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "pm_run",
          arguments: {
            action: "deps",
            id,
            path: context.pmPath,
            options: { dep: `id=${id},kind=related` },
          },
        },
      })) as { structuredContent: { warnings?: string[] } };
      expect(
        passthrough.structuredContent.warnings!.some((warning) =>
          warning.includes('Unknown option "dep" for pm_run action "deps"'),
        ),
      ).toBe(true);

      // A pm_run call without a string action has no resolvable contract; the
      // missing-action failure itself still comes from the runtime.
      await expect(
        server.handleRequest({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "pm_run",
            arguments: { path: context.pmPath, options: { dep: "id=x" } },
          },
        }),
      ).rejects.toThrow(/action/);
    });
  });

  it("never reflects history-redact matcher material through MCP", async () => {
    const server = await import("../../../src/mcp/server.js");
    await withTempPmPath(async (context) => {
      const canary = "mcp-redaction-canary-864";
      const created = context.runCli(
        [
          "create",
          "--json",
          "--title",
          `MCP ${canary}`,
          "--description",
          "MCP redaction disclosure fixture",
          "--type",
          "Task",
          "--status",
          "open",
          "--author",
          "mcp-redaction-spec",
        ],
        { expectJson: true },
      );
      const id = (created.json as { item: { id: string } }).item.id;
      const response = await server.handleRequest({
        jsonrpc: "2.0",
        id: 864,
        method: "tools/call",
        params: {
          name: "pm_run",
          arguments: {
            action: "history-redact",
            id,
            path: context.pmPath,
            options: {
              literal: [canary],
              replacement: "[removed]",
              dryRun: true,
            },
          },
        },
      });
      const serialized = JSON.stringify(response);
      expect(serialized).not.toContain(canary);
      expect(serialized).not.toContain("[removed]");
      expect(response).toMatchObject({
        structuredContent: {
          result: {
            changed: true,
            patterns: {
              literal_count: 1,
              regex_count: 0,
              total_count: 1,
              replacement_is_default: false,
            },
          },
        },
      });
    });
  });

  it("resolves contract keys per action and skips unknown or extension actions", async () => {
    const server = await import("../../../src/mcp/server.js");
    const detect = server._testOnly.detectUnexpectedOptionKeys;
    expect(
      detect("pm_deps", "deps", {
        options: { format: "tree", maxDepth: 2, json: true },
      }),
    ).toEqual([]);
    const suggested = detect("pm_deps", "deps", { options: { formt: "tree" } });
    expect(suggested).toHaveLength(1);
    expect(suggested[0]).toContain('did you mean "format"');
    const flagged = detect("pm_deps", "deps", { options: { dep: "id=x" } });
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toContain("has no effect");
    // pm-yjjo4l: a lifecycle alias honours the snake_case spelling of each published key, so it is not called ineffective.
    expect(detect("pm_run", "package-manage", { options: { fix_managed_state: false, runtime_probe: true } })).toEqual([]);
    expect(detect("pm_run", "package-manage", { options: { fix_manged_state: false } })).toHaveLength(1);
    // An alias overridden to another verb honours that verb's keys and its family's selectors, as dispatch runs it.
    expect(detect("pm_run", "extension-doctor", { options: { doctor: false, manage: true, offline: true, outputLimit: 1, outputRowContract: true } })).toEqual([]);
    expect(detect("pm_run", "extension-doctor", { options: { outputLimit: 1 } })).toHaveLength(1);
    expect(detect("pm_run", "extension-doctor", { options: { doctor: false, manage: true, ofline: true } })).toHaveLength(1);
    // A root lifecycle call honours the keys of the verb it dispatches; one that dispatches explore is still warned.
    expect(detect("pm_run", "package", { options: { manage: true, outputLimit: 1 } })).toEqual([]);
    expect(detect("pm_run", "package", { target: "catalog", options: { outputLimit: 1 } })).toEqual([]);
    expect(detect("pm_run", "package", { options: { outputLimit: 1 } })).toEqual([expect.stringContaining('"outputLimit"')]);
    expect(detect("pm_run", "list", { options: { manage: true } })).toHaveLength(1);
    // Only the selector flags join from the family root: keys the dispatched verb ignores are still warned.
    expect(detect("pm_run", "package-catalog", { options: { github: "example/extension", ref: "dev", outputLimit: 1 } })).toEqual([
      expect.stringContaining('"github"'),
      expect.stringContaining('"ref"'),
    ]);
    expect(detect("pm_run", "package-catalog", { options: { catalog: true, migrate: false, outputLimit: 1 } })).toEqual([]);
    // Only the invoked alias's snake_case spellings are renamed by dispatch, so another verb's are still warned.
    expect(detect("pm_run", "package-explore", { options: { explore: false, manage: true, fix_managed_state: true } })).toEqual([expect.stringContaining('"fix_managed_state"')]);
    expect(detect("pm_run", "package-explore", { options: { explore: false, manage: true, fixManagedState: true } })).toEqual([]);
    // A verb with no alias contract (migrate) honours the family root's keys, such as its dryRun preview guard.
    expect(detect("pm_run", "package-explore", { options: { explore: false, migrate: true, dryRun: true } })).toEqual([]);
    // A key the dispatched verb's alias publishes but the SDK handler never reads is not inherited, so a describe
    // call through another alias is still told its file flags have no effect (Codex review round 41 of PR #1815).
    expect(detect("pm_run", "package-explore", { options: { explore: false, describe: true, target: "pkg", markdown: true, output: "d.md" } })).toEqual([
      expect.stringContaining('"markdown"'),
      expect.stringContaining('"output"'),
    ]);
    expect(detect("pm_run", "package-explore", { options: { explore: false, doctor: true, strictExit: true, failOnWarn: true, detail: true } })).toEqual([
      expect.stringContaining('"strictExit"'),
      expect.stringContaining('"failOnWarn"'),
    ]);
    // ...but not a root key migration never reads (Greptile review of PR #1815).
    expect(detect("pm_run", "package-explore", { options: { explore: false, migrate: true, ref: "dev" } })).toEqual([expect.stringContaining('Unknown option "ref"')]);
    // The handler reads gh as github wherever github is honoured.
    expect(detect("pm_run", "package-install", { options: { gh: "owner/repo" } })).toEqual([]);
    expect(detect("pm_run", "package-catalog", { options: { gh: "owner/repo" } })).toEqual([expect.stringContaining('"gh"')]);
    // Dispatch reads a nested target as the operand, so it is never called ineffective.
    expect(detect("pm_run", "package-explore", { options: { explore: false, target: "manage", offline: true, outputRowContract: true } })).toEqual([]);
    // A blank top-level target falls back to the nested one, as dispatch reads it.
    expect(detect("pm_run", "package", { target: " ", options: { target: "manage", outputRowContract: true } })).toEqual([]);
    // A positional target selects the verb when no selector does, as dispatch resolves it.
    expect(detect("pm_run", "extension-doctor", { target: "manage", options: { doctor: false, outputLimit: 1 } })).toEqual([]);
    // An ambiguous selection dispatches no verb, and a verb with no alias contract adds no keys.
    expect(detect("pm_run", "extension-doctor", { options: { doctor: true, manage: true, outputLimit: 1 } })).toEqual([expect.stringContaining('"outputLimit"')]);
    expect(detect("pm_run", "extension-doctor", { options: { doctor: false, migrate: true, outputLimit: 1 } })).toContainEqual(expect.stringContaining('"outputLimit"'));
    // Dispatch reads the snake_case spelling for deps, and not for graph (pm-flat-read-parameters).
    expect(detect("pm_run", "deps", { options: { max_depth: 2 } })).toEqual([]);
    expect(detect("pm_run", "comments", { options: { if_absent: true } })).toEqual([]);
    expect(detect("pm_run", "graph", { options: { max_depth: 2 } })).toHaveLength(1);
    // Every read takes its output controls in both spellings, and a write takes none.
    for (const action of ["history", "list"]) expect(detect("pm_run", action, { options: { output_limit: 1, output_row_contract: true } })).toEqual([]);
    expect(detect("pm_run", "history", { options: { output_limits: 1 } })).toHaveLength(1);
    // Mutation projection keys stay legal inside options for mutation actions.
    expect(
      detect("pm_update", "update", {
        options: {
          fullChangedFields: true,
          dep: "id=x,kind=related",
        },
      }),
    ).toEqual([]);
    expect(detect("pm_deps", "deps", {})).toEqual([]);
    expect(detect("pm_deps", "deps", { options: null })).toEqual([]);
    expect(detect("pm_deps", "deps", { options: ["x"] })).toEqual([]);
    expect(detect("pm_run", undefined, { options: { anything: 1 } })).toEqual(
      [],
    );
    // Runtime-consumed nested compatibility grammar is action-scoped: bulk
    // wrappers/aliases and managed lifecycle scope aliases are valid, but the
    // same key on an unrelated read action remains an explicit no-op warning.
    expect(
      detect("pm_run", "update-many", {
        options: {
          list: { tag: "sdk" },
          update: { priority: "1" },
          checkpoint: false,
          dry_run: true,
        },
      }),
    ).toEqual([]);
    expect(
      detect("pm_run", "close-many", {
        options: {
          list: { tag: "sdk" },
          expected_result: "closed",
          validate_close: "warn",
          no_checkpoint: true,
        },
      }),
    ).toEqual([]);
    expect(
      detect("pm_run", "extension-reload", {
        options: { project: true },
      }),
    ).toEqual([]);
    expect(detect("pm_deps", "deps", { options: { list: {} } })).toHaveLength(
      1,
    );
    // Extension- and package-owned actions have no contract table entry and
    // keep arbitrary passthrough options.
    expect(
      detect("pm_run", "custom-extension-action", {
        options: { anything: 1 },
      }),
    ).toEqual([]);
  });
});
