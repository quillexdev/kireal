import { type EngineCode, KirealError, MATH_CALLS } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import verdict from "../../../../engine/verdict.json" with { type: "json" };
import { MATH_FUNCTIONS } from "./math-functions";

describe("the texts of the Math explorer", () => {
  it("cover every function of KirealMath, with all of its inputs and outputs", () => {
    const shape = MATH_FUNCTIONS.map(({ call, inputs, outputs }) => [call.name, inputs.length, outputs.length]);
    const real = MATH_CALLS.map(({ name, inputs, outputs }) => [name, inputs.length, outputs.length]);
    expect(shape).toEqual(real);
    for (const { call, inputs } of MATH_FUNCTIONS) {
      const choices = inputs.map(({ choices }) => choices !== undefined);
      expect([call.name, choices]).toEqual([call.name, call.inputs.map(({ type }) => type === "bool")]);
    }
  });

  it("only name statements that the second engine makes", () => {
    const known = verdict.properties.map(({ id }) => id);
    for (const { properties } of MATH_FUNCTIONS) expect(known).toEqual(expect.arrayContaining([...properties]));
  });

  it("say for every function how it was checked", () => {
    expect(MATH_FUNCTIONS.filter(({ properties }) => properties.length === 0).map(({ call }) => call.name)).toEqual([]);
  });

  it("explain every refusal", () => {
    // Numbers at the edges of every type, in every combination that one function can get.
    const edges = [0n, 1n, 10_001n, 1_000_000n, 1n << 96n, (1n << 128n) - 1n, (1n << 160n) - 1n, (1n << 256n) - 1n];
    const seen = MATH_FUNCTIONS.map(({ call }) => {
      const found = new Set<EngineCode>();
      const largest = call.inputs.map(({ type }) =>
        type === "bool" ? 1n : type === "int24" ? 8_388_607n : (1n << BigInt(type.slice(4))) - 1n,
      );
      const tryAll = (values: readonly bigint[]) => {
        if (values.length < call.inputs.length) {
          const most = largest[values.length] ?? 0n;
          for (const edge of new Set(edges.map((n) => (n > most ? most : n)))) tryAll([...values, edge]);
          return;
        }
        try {
          call.run(values.map((value, i) => (call.inputs[i]?.type === "bool" ? value === 1n : value)));
        } catch (error) {
          if (!(error instanceof KirealError)) throw error;
          found.add(error.code as EngineCode);
        }
      };
      tryAll([]);
      return [call.name, [...found].sort()];
    });
    expect(seen).toEqual(MATH_FUNCTIONS.map(({ call, refusals }) => [call.name, Object.keys(refusals).sort()]));
  });
});
