import { describe, expect, it } from "vitest";
import { suggestNextLifecycleTransition } from "../../../../src/sdk/lifecycle/lifecycle-transitions.js";
import { resolveRuntimeStatusRegistry, type RuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";

function buildRegistry(openStatus: string, aliases: Record<string, string>, inProgressRole = openStatus): RuntimeStatusRegistry {
  return {
    open_status: openStatus,
    in_progress_status: inProgressRole,
    alias_to_id: new Map(Object.entries(aliases)),
    by_id: new Map(Object.values(aliases).map((id) => [id, { id }])),
    terminal_statuses: new Set<string>(),
    active_statuses: new Set(Object.values(aliases)),
  } as unknown as RuntimeStatusRegistry;
}

const REGISTRY_WITH_IN_PROGRESS = buildRegistry("open", { in_progress: "in_progress" });

describe("suggestNextLifecycleTransition", () => {
  it("suggests claim --start for a workable item in the open status", () => {
    expect(suggestNextLifecycleTransition("pm-a1b2", "Task", "open", REGISTRY_WITH_IN_PROGRESS)).toEqual({
      command: "pm claim pm-a1b2 --start",
      to_status: "in_progress",
    });
  });

  it("returns undefined for scheduling/reference types regardless of status", () => {
    for (const type of ["Event", "meeting", "Reminder", "Milestone", "decision", "ADR"]) {
      expect(suggestNextLifecycleTransition("pm-a1b2", type, "open", REGISTRY_WITH_IN_PROGRESS)).toBeUndefined();
    }
  });

  it("returns undefined when the item is not in the open status", () => {
    expect(
      suggestNextLifecycleTransition("pm-a1b2", "Feature", "in_progress", REGISTRY_WITH_IN_PROGRESS),
    ).toBeUndefined();
  });

  it("returns undefined when the workflow defines no distinct in_progress status", () => {
    const registry = buildRegistry("open", { open: "open" });
    expect(suggestNextLifecycleTransition("pm-a1b2", "Bug", "open", registry)).toBeUndefined();
  });

  it("targets the status claim --start moves to: the workflow's in-progress role when it names a distinct status (pm-bivcrl)", () => {
    // `in_progress` is still registered, but the workflow's role names `working`, which claim --start selects.
    const registry = buildRegistry("open", { in_progress: "in_progress", working: "working", doing: "working" }, "working");
    expect(suggestNextLifecycleTransition("pm-a1b2", "Task", "open", registry)).toEqual({ command: "pm claim pm-a1b2 --start", to_status: "working" });
  });

  it("reports the status the start writes when another status takes over the in-progress status's name (pm-bivcrl)", () => {
    // The role resolves `doing` to `in_progress`, whose own name `building` declares later as an alias; the start's
    // update resolves that name once more and writes `building`, so the hint reports `building`.
    const registry = resolveRuntimeStatusRegistry({
      statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "in_progress", aliases: ["doing"], roles: ["active"] },
        { id: "building", aliases: ["in_progress"], roles: ["active"] },
        { id: "closed", roles: ["terminal_done", "default_close"] },
      ],
      workflow: { open_status: "open", in_progress_status: "doing" },
    } as never);
    expect(suggestNextLifecycleTransition("pm-a1b2", "Task", "open", registry)).toEqual({ command: "pm claim pm-a1b2 --start", to_status: "building" });
  });

  it("returns undefined when in_progress collapses onto the open status", () => {
    const registry = buildRegistry("open", { in_progress: "open" });
    expect(suggestNextLifecycleTransition("pm-a1b2", "Chore", "open", registry)).toBeUndefined();
  });
});
