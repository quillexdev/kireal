import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { curveBuy, curveSell, vested } from "./index.ts";

describe("launch curve", () => {
  it("keeps C1, C2 and C3 over 20,000 random sequences", () => {
    for (let seed = 1; seed <= 20_000; seed++) {
      const r = random(seed);
      const x0 = r.sized(80, 10);
      const y0 = r.sized(110, 10);
      const k = x0 * y0;
      const feeBps = BigInt(r.pick([0, 30, 100, 250, 10_000]));
      let state = { x: x0, y: y0 };
      let circulating = 0n;
      let stored = 0n;
      const sell = (amount: bigint) => {
        const t = curveSell({ ...state, k, feeBps, x0 }, amount);
        stored -= t.fee + t.out;
        circulating -= amount;
        state = { x: t.x, y: t.y };
      };
      for (let i = r.int(1, 8); i > 0; i--) {
        if (circulating > 0n && r.chance(0.4)) sell(r.below(circulating + 1n));
        else {
          const ethIn = r.sized(82);
          const t = curveBuy({ ...state, k, feeBps }, ethIn);
          stored += ethIn - t.fee;
          circulating += t.out;
          state = { x: t.x, y: t.y };
        }
        if (state.x * state.y < k) expect.fail(`C1 fails for seed ${seed}`);
        if (state.x - x0 !== stored) expect.fail(`C2 fails for seed ${seed}`);
      }
      if (state.y + circulating !== y0) expect.fail(`tokens don't add up for seed ${seed}`);
      sell(circulating);
      if (state.x !== x0 || stored !== 0n) expect.fail(`C3 fails for seed ${seed}`);
    }
  });
});

describe("vesting", () => {
  it("keeps V1 and V2 over 20,000 random schedules", () => {
    for (let seed = 1; seed <= 20_000; seed++) {
      const r = random(seed);
      const total = r.sized(256);
      const start = BigInt(r.int(0, 2 ** 40));
      const duration = BigInt(r.int(1, 2 ** 29));
      const cliff = start + BigInt(r.int(0, Number(duration)));
      const times = Array.from({ length: 12 }, () => start + BigInt(r.int(-10, Number(duration) + 10)));
      times.push(start, cliff - 1n, cliff, start + duration - 1n, start + duration);
      times.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      let last = 0n;
      for (const t of times) {
        const now = vested(total, start, cliff, duration, t);
        if (now < last || now > total) expect.fail(`V1 or V2 fails for seed ${seed}`);
        if (t < cliff && now !== 0n) expect.fail(`tokens vest before the cliff for seed ${seed}`);
        if (t >= start + duration && now !== total) expect.fail(`V2 fails at the end for seed ${seed}`);
        last = now;
      }
    }
  });
});
