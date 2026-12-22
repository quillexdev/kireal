import type { Address } from "@kireal/engine";
import { getCreate2Address, keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import environments from "../../../../deployments/environments.json" with { type: "json" };
import { type InfraName, infraAddress, mineHookSalt } from "./infra.ts";

describe("test infrastructure", () => {
  it("lands on the addresses that every service already has in its variables", () => {
    for (const { testInfra, uniswap } of [environments.rehearsal, environments.staging]) {
      for (const [name, address] of Object.entries(uniswap)) {
        expect(infraAddress(testInfra as Address, name as InfraName), name).toBe(address);
      }
    }
  });

  it("finds a salt for exactly the permissions that a hook needs", () => {
    const deployer = environments.rehearsal.testInfra as Address;
    const code = "0x6000";
    for (const bits of [1n << 6n, (1n << 6n) | (1n << 2n)]) {
      const { salt, address } = mineHookSalt(deployer, code, bits);
      expect(BigInt(address) & 0x3fffn).toBe(bits);
      const again = getCreate2Address({ from: deployer, salt, bytecodeHash: keccak256(code) });
      expect(again.toLowerCase()).toBe(address);
    }
  });
});
