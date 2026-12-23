import { contract, FakeChain, nodeError } from "@kireal/chain/testing";
import type { Address } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { getAddress } from "viem";
import { expect, it } from "vitest";
import type { OpsContext } from "../context.ts";
import { locksBy } from "./own-locks.ts";
import type { Wallet } from "./wallets.ts";

const account = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const [LOCKS, TOKEN, OWN, STRANGER] = [0x10, 0xa1, 0xb1, 0xb2].map(account) as [Address, Address, Address, Address];

it("finds Kireal's own locks among everybody's, however many requests that takes", async () => {
  const chain = new FakeChain();
  const terms = { start: 10n, cliff: 0n, duration: 3_600n, released: 0n };
  chain.contracts.set(
    LOCKS,
    contract(locksAbi, {
      lockCount: () => 450n,
      getLock: (id: bigint) => {
        const creator = getAddress(id % 100n === 7n ? OWN : STRANGER);
        return { ...terms, creator, token: getAddress(TOKEN), beneficiary: STRANGER, transferable: false, total: id };
      },
    }),
  );
  // With this node, every lock needs a request of its own.
  chain.before = (_, calls) => {
    if (calls.length > 1) throw nodeError(-32000, "out of gas");
  };
  const context = { client: chain.client, contracts: { locks: LOCKS } } as unknown as OpsContext;
  const own = await locksBy(context, [{ account: { address: getAddress(OWN) } } as Wallet]);
  expect(own).toEqual([7n, 107n, 207n, 307n, 407n].map((id) => ({ id, token: TOKEN, total: id, ...terms })));
  // More than a report may use.
  expect(chain.requests.length).toBeGreaterThan(450);
});
