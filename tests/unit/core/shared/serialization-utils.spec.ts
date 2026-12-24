import { describe, expect, it } from "vitest";
import { copyParsedJson, orderObject, sha256Hex, stableStringify, stableValueEquals } from "../../../../src/core/shared/serialization.js";

class ToJsonValue {
  public readonly marker = "ignored";

  toJSON(): unknown {
    return {
      b: 2,
      a: 1,
      at: new Date("2026-02-19T00:00:00.000Z"),
    };
  }
}

class ToJsonSelf {
  public readonly b = 2;
  public readonly a = 1;

  toJSON(): unknown {
    return this;
  }
}

function namedFallback(): void {
  // no-op
}

describe("core/shared/serialization", () => {
  it("stableStringify deterministically sorts nested object keys and drops undefined object fields", () => {
    const serialized = stableStringify({
      z: 1,
      nested: {
        b: 2,
        a: 1,
        skip: undefined,
      },
      drop: undefined,
    });
    expect(serialized).toBe('{"nested":{"a":1,"b":2},"z":1}');
  });

  it("stableStringify handles primitive, array, and fallback coercion branches", () => {
    expect(stableStringify(null)).toBe("null");
    expect(stableStringify(true)).toBe("true");
    expect(stableStringify(7)).toBe("7");
    expect(stableStringify(7n)).toBe('"7"');
    expect(stableStringify("value")).toBe('"value"');
    expect(stableStringify([1, undefined, { b: 2, a: 1 }])).toBe('[1,"undefined",{"a":1,"b":2}]');
    expect(stableStringify(Symbol.for("serialization"))).toBe('"Symbol(serialization)"');
    expect(stableStringify(namedFallback)).toBe('"[function:namedFallback]"');
    expect(stableStringify(function () {})).toBe('"[function:anonymous]"');
  });

  it("stableStringify normalizes Date and toJSON objects deterministically", () => {
    const fromDate = stableStringify({
      at: new Date("2026-02-19T00:00:00.000Z"),
    });
    expect(fromDate).toBe('{"at":"2026-02-19T00:00:00.000Z"}');

    const fromToJsonValue = stableStringify(new ToJsonValue());
    expect(fromToJsonValue).toBe('{"a":1,"at":"2026-02-19T00:00:00.000Z","b":2}');

    const fromToJsonSelf = stableStringify(new ToJsonSelf());
    expect(fromToJsonSelf).toBe('{"a":1,"b":2}');
  });

  it("stableValueEquals uses primitive identity before stable object comparison", () => {
    expect(stableValueEquals("value", "value")).toBe(true);
    expect(stableValueEquals(undefined, "undefined")).toBe(false);
    expect(stableValueEquals({ b: 2, a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(stableValueEquals(/abc/i, /abc/i)).toBe(true);
    expect(stableValueEquals(/abc/i, /def/i)).toBe(false);
    expect(stableValueEquals(new Date("2026-01-01T00:00:00.000Z"), new Date("2026-01-01T00:00:00.000Z"))).toBe(true);
    expect(stableValueEquals(new Date("2026-01-01T00:00:00.000Z"), new Date("2026-01-02T00:00:00.000Z"))).toBe(false);
    expect(stableValueEquals(new Date("2026-01-01T00:00:00.000Z"), {})).toBe(false);
    expect(stableValueEquals(new Set([{ b: 2, a: 1 }, "x"]), new Set(["x", { a: 1, b: 2 }]))).toBe(true);
    expect(stableValueEquals(new Set(["x"]), new Set(["y"]))).toBe(false);
    expect(stableValueEquals(new Set(["x"]), ["x"])).toBe(false);
    expect(stableValueEquals(new Set(["x", "y"]), new Set(["x"]))).toBe(false);
    expect(stableValueEquals(new Set([{ a: 1 }, { a: 1 }]), new Set([{ a: 1 }, { a: 1 }]))).toBe(true);
    expect(stableValueEquals(new Map([[{ b: 2, a: 1 }, "x"]]), new Map([[{ a: 1, b: 2 }, "x"]]))).toBe(true);
    expect(stableValueEquals(new Map([["x", 1]]), new Map([["x", 2]]))).toBe(false);
    expect(stableValueEquals(new Map([["x", 1]]), { x: 1 })).toBe(false);
    expect(stableValueEquals(new Map([["x", 1], ["y", 2]]), new Map([["x", 1]]))).toBe(false);
    expect(stableValueEquals(new Map([[{ a: 1 }, 1], [{ a: 1 }, 1]]), new Map([[{ a: 1 }, 1], [{ a: 1 }, 1]]))).toBe(true);
    expect(stableValueEquals({ nested: /abc/i }, { nested: /abc/i })).toBe(true);
    expect(stableValueEquals({ nested: /abc/i }, { nested: /def/i })).toBe(false);
    expect(stableValueEquals({ nested: /abc/i }, { nested: {} })).toBe(false);
    expect(stableValueEquals({ nested: new Set([/abc/i]) }, { nested: new Set([/def/i]) })).toBe(false);
    expect(stableValueEquals(["x"], { 0: "x" })).toBe(false);
    expect(stableValueEquals(["x"], ["x", "y"])).toBe(false);
    expect(stableValueEquals(["x"], ["y"])).toBe(false);
    expect(stableValueEquals({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(stableValueEquals({ a: 1 }, { b: 1 })).toBe(false);
    expect(stableValueEquals({ a: 1 }, { a: 2 })).toBe(false);
    expect(
      stableValueEquals(
        { nested: new Map([[{ key: /abc/i }, new Set([new Date("2026-01-01T00:00:00.000Z")])]]) },
        { nested: new Map([[{ key: /abc/i }, new Set([new Date("2026-01-01T00:00:00.000Z")])]]) },
      ),
    ).toBe(true);
    expect(
      stableValueEquals(
        { nested: new Map([[{ key: /abc/i }, new Set([new Date("2026-01-01T00:00:00.000Z")])]]) },
        { nested: new Map([[{ key: /abc/i }, new Set([new Date("2026-01-02T00:00:00.000Z")])]]) },
      ),
    ).toBe(false);
  });

  it("orderObject keeps known keys first, sorts unknown keys, and skips undefined values", () => {
    const ordered = orderObject(
      {
        z: 26,
        b: 2,
        keep: "x",
        omit: undefined,
        a: 1,
      },
      ["keep", "a"],
    );
    expect(ordered).toEqual({
      keep: "x",
      a: 1,
      b: 2,
      z: 26,
    });
    expect(Object.keys(ordered)).toEqual(["keep", "a", "b", "z"]);
  });

  it("copies parsed JSON at any depth, with every number and key it holds", () => {
    const parsed = JSON.parse('{"list":[1,{"a":-0,"b":1e400}],"none":null,"__proto__":{"own":true}}') as Record<string, unknown>;
    const copy = copyParsedJson(parsed);
    expect(copy).toEqual(parsed);
    expect(Object.keys(copy)).toEqual(["list", "none", "__proto__"]);
    expect(copy.list).toEqual([1, { a: -0, b: Number.POSITIVE_INFINITY }]);
    ((copy.list as unknown[])[1] as { a: number }).a = 5;
    (copy.__proto__ as { own: boolean }).own = false;
    expect(parsed).toEqual(JSON.parse('{"list":[1,{"a":-0,"b":1e400}],"none":null,"__proto__":{"own":true}}'));
    for (const scalar of ["text", 0, null, true]) expect(copyParsedJson(scalar)).toBe(scalar);
    const depth = 100_000;
    let level: unknown = copyParsedJson(JSON.parse("[".repeat(depth) + "]".repeat(depth)));
    let levels = 0;
    for (; Array.isArray(level); level = level[0]) levels += 1;
    expect(levels).toBe(depth);
  });

  it("sha256Hex is deterministic and returns lowercase hex", () => {
    const one = sha256Hex("stable-input");
    const two = sha256Hex("stable-input");
    const different = sha256Hex("stable-input-2");

    expect(one).toBe(two);
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(one).not.toBe(different);
  });
});
