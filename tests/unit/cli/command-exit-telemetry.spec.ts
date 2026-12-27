import { afterEach, describe, expect, it } from "vitest";
import { _testOnly } from "../../../src/cli/main.js";
import { setActiveCommandResult } from "../../../src/core/extensions/index.js";

describe("command exit telemetry", () => {
  const initialExitCode = process.exitCode;

  afterEach(() => {
    process.exitCode = initialExitCode;
    setActiveCommandResult(undefined);
  });

  it.each([
    [0, "effect"],
    [6, "no_effect"],
    [7, "partial_effect"],
  ])("classifies successful exit %i as successful telemetry", (exitCode, outcome) => {
    process.exitCode = undefined;
    setActiveCommandResult({ exit_code: exitCode, outcome });

    expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
      ok: true,
      exit_code: exitCode,
      command_resolution: "success",
    });
  });

  it.each([
    [1, "unknown", "unknown_failed"],
    [2, "usage", "invalid_usage"],
    [3, "validation", "validation_failed"],
    [4, "conflict", "conflict"],
    [5, "runtime", "runtime_failed"],
  ])("groups a result with exit %i and an error code pm does not know as %s (pm-gh1911)", (exitCode, category, resolution) => {
    process.exitCode = undefined;
    setActiveCommandResult({ exit_code: exitCode, error_code: "package_refusal" });

    expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
      ok: false,
      error_code: "package_refusal",
      error_category: category,
      command_resolution: resolution,
    });
  });
});
