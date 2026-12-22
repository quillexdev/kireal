import { type Address, type Hex, KirealError } from "@kireal/engine";
import { decodeFunctionData, encodeFunctionResult, type PublicClient, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { limitedCallAbi, multicallAbi } from "./abis.ts";
import { MULTICALL3 } from "./config.ts";
import { type Answer, ask, BlockReader, CALL_GAS, type Call, MOST_GAS, RequestBudget } from "./multicall.ts";
import { burnGas, contract, FakeChain, gasLeft, nodeError, type Question, Revert, useGas } from "./testing.ts";

const abi = parseAbi([
  "function answer(uint256 id, uint256 needs) view returns (uint256)",
  "function refuse(uint256 id, uint256 needs) view returns (uint256)",
  "function burn(uint256 id) view returns (uint256)",
  "function burnInside(uint256 id) view returns (uint256)",
]);
const place = `0x${"ab".repeat(20)}` as Address;
const PLANNED = 300_000;
const REASON = "0xdeadbeef";

const good = (id: number, needs = 100_000) => ask(place, abi, "answer", [BigInt(id), BigInt(needs)], PLANNED);
const refusing = (id: number, needs = 100_000) => ask(place, abi, "refuse", [BigInt(id), BigInt(needs)], PLANNED);
const burner = (id = 0) => ask(place, abi, "burn", [BigInt(id)], PLANNED);

function chain() {
  const fake = new FakeChain();
  fake.contracts.set(
    place,
    contract(abi, {
      answer: (id: bigint, needs: bigint) => {
        useGas(Number(needs));
        return id;
      },
      refuse: (_: bigint, needs: bigint) => {
        useGas(Number(needs));
        throw new Revert(REASON);
      },
      burn: () => burnGas(),
      // A contract behind five others uses up everything. Each of the five keeps 1/64, and can still say something.
      burnInside: () => {
        useGas(Math.floor(gasLeft() * (63 / 64) ** 5));
        throw new Revert(REASON);
      },
    }),
  );
  const sent: (readonly Question[])[] = [];
  fake.before = (_, questions) => void sent.push(questions);
  const reader = (budget?: RequestBudget) => new BlockReader(fake.client, 5n, budget);
  return { fake, sent, limited: (calls: Call<bigint>[]) => reader().limited(fake.limited, calls), reader };
}
/** The first number in a question, which tells them apart. */
const idOf = ({ data }: { readonly data: Hex }) => Number(decodeFunctionData({ abi, data }).args[0]);
const ok = (value: number): Answer<bigint> => ({ ok: true, value: BigInt(value) });
const ranOut: Answer<bigint> = { ok: false, reason: "0x", ranOut: true };
const refused: Answer<bigint> = { ok: false, reason: REASON };
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    (error) => (error instanceof KirealError ? error.code : String(error)),
  );

describe("questions with a gas limit", () => {
  it("get their answers in order, at the reader's block", async () => {
    const { fake, sent, limited } = chain();
    expect(await limited([good(1), refusing(2), good(3)])).toStrictEqual([ok(1), refused, ok(3)]);
    expect(fake.requests).toEqual([{ method: "eth_call", block: 5n, calls: 3 }]);
    // Each one gets three times what was planned for it.
    expect(sent[0]?.map(({ limit }) => limit)).toEqual(Array(3).fill(3 * PLANNED));
    expect(await limited([])).toEqual([]);
    expect(fake.requests).toHaveLength(1);
  });

  it("aren't lost when one next to them uses up everything", async () => {
    const { fake, limited } = chain();
    const calls = Array.from({ length: 80 }, (_, i) => (i === 7 ? burner() : good(i)));
    expect(await limited(calls)).toStrictEqual(calls.map((_, i) => (i === 7 ? ranOut : ok(i))));
    // Only the burner is asked again.
    expect(fake.requests.map(({ calls }) => calls)).toEqual([80, 1]);
  });

  it("aren't lost either when all others use up everything", async () => {
    const { limited } = chain();
    for (const at of [0, 40, 79]) {
      const calls = Array.from({ length: 80 }, (_, i) => (i === at ? good(i) : burner(i)));
      expect(await limited(calls)).toStrictEqual(calls.map((_, i) => (i === at ? ok(i) : ranOut)));
    }
  });

  it("are asked once when a contract refuses, and its reason stays", async () => {
    const { fake, limited } = chain();
    // Close to its limit, a refusal can't be told apart from a lack of gas. Below that it can.
    expect(await limited([refusing(1, 0), refusing(2, 600_000), good(3)])).toStrictEqual([refused, refused, ok(3)]);
    expect(fake.requests).toHaveLength(1);
    // Here it had to be asked again, and then it had used little of its new limit.
    expect(await limited([refusing(1, 800_000)])).toStrictEqual([refused]);
    expect(fake.requests).toHaveLength(3);
  });

  it("get nearly a whole request each in the second round", async () => {
    const { sent, limited } = chain();
    const [much, tooMuch] = [MOST_GAS - 1_000, MOST_GAS + 1];
    expect(await limited([good(1, much), good(2, much), good(3, tooMuch)])).toStrictEqual([ok(1), ok(2), ranOut]);
    const limits = sent.map((questions) => questions.map(({ limit }) => limit));
    expect(limits).toEqual([Array(3).fill(3 * PLANNED), [MOST_GAS], [MOST_GAS], [MOST_GAS]]);
    // Nothing is planned with more than that, however much a question seems to need.
    expect(await limited([{ ...good(4), gas: 30_000_000 }])).toStrictEqual([ok(4)]);
    expect(sent.at(-1)?.map(({ limit }) => limit)).toEqual([MOST_GAS]);
  });

  it("count as out of gas also when a contract on the way still says something", async () => {
    const { limited } = chain();
    const inside = ask(place, abi, "burnInside", [1n], PLANNED);
    expect(await limited([inside, good(2)])).toStrictEqual([{ ok: false, reason: REASON, ranOut: true }, ok(2)]);
  });

  it("take at most one more request each, however bad the contracts are", async () => {
    const { sent, limited } = chain();
    const calls = Array.from({ length: 200 }, (_, i) => burner(i));
    expect(await limited(calls)).toStrictEqual(calls.map(() => ranOut));
    // At first as many as can be planned with half of the gas of a request.
    const first = Math.ceil(200 / Math.floor(Number(CALL_GAS) / 2 / PLANNED));
    expect(sent).toHaveLength(first + 200);
    const second = sent.slice(first).map((questions) => questions.map(idOf));
    expect(second.every((names) => names.length === 1)).toBe(true);
    expect(new Set(second.flat()).size).toBe(200);
  });

  it("are asked again one by one when a request fails as a whole", async () => {
    const { fake, sent, limited } = chain();
    fake.before = (_, questions) => {
      sent.push(questions);
      if (questions.length > 1 || questions.some((question) => idOf(question) === 3)) {
        throw nodeError(-32000, "out of gas");
      }
    };
    expect(await limited([good(1), refusing(2), good(3), good(4)])).toStrictEqual([ok(1), refused, ranOut, ok(4)]);
    expect(sent.map((questions) => questions.length)).toEqual([4, 1, 1, 1, 1]);
  });

  it("have no answer if it isn't the kind that was asked for, or if nobody is there", async () => {
    const { fake, limited } = chain();
    const empty = `0x${"cd".repeat(20)}` as Address;
    fake.contracts.set(place, () => "0x1234");
    const nobody = ask(empty, abi, "burn", [1n], PLANNED);
    expect(await limited([good(1), nobody])).toStrictEqual(Array(2).fill({ ok: false, reason: "0x" }));
    expect(fake.requests).toHaveLength(1);
  });

  it("never make a request larger than what an RPC takes", async () => {
    // The fake node refuses a body of more than 256 KB, as one of the real ones does.
    const { fake, limited, reader } = chain();
    const calls = Array.from({ length: 30 }, (_, i): Call<bigint> => {
      const call = good(i);
      return { ...call, data: `${call.data}${"00".repeat(20_000)}` };
    });
    expect(await limited(calls)).toEqual(calls.map((_, i) => ok(i)));
    expect(await reader().settle(calls)).toEqual(calls.map((_, i) => ok(i)));
    // At least five of them fit.
    expect(fake.requests.length).toBeLessThanOrEqual(12);
  });

  it("aren't believed when the multicall leaves out an answer", async () => {
    const none = {
      [MULTICALL3]: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: [] }),
      [place]: encodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", result: [1n, []] }),
    };
    const client = { call: async ({ to }: { to: Address }) => ({ data: none[to] }) } as unknown as PublicClient;
    const reader = new BlockReader(client, 1n);
    await expect(reader.limited(place, [good(1)])).rejects.toThrow("left out an answer");
    await expect(reader.settle([good(1)])).rejects.toThrow("left out an answer");
  });

  it("fail together with the node, because that says nothing about the contracts", async () => {
    for (const message of [
      "header not found",
      "missing trie node 12ab (path )",
      "historical state 0xab is not available",
    ]) {
      const { fake, limited } = chain();
      fake.before = () => {
        throw nodeError(-32000, message);
      };
      await expect(limited([good(1)])).rejects.toThrow(message);
    }
  });

  it("count towards the limits of a report", async () => {
    const { fake, reader } = chain();
    const calls = [burner(1), burner(2), good(3)];
    expect(await codeOf(reader(new RequestBudget(3)).limited(fake.limited, calls))).toBe("no error");
    expect(await codeOf(reader(new RequestBudget(2)).limited(fake.limited, calls))).toBe("TOO_MANY_CALLS");
    const late = new RequestBudget(400, Date.now() - 1);
    expect(await codeOf(reader(late).limited(fake.limited, calls))).toBe("REPORT_TIMEOUT");
  });

  it("get the truth in any company, as long as a request is enough", async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = random(seed);
      const { sent, limited } = chain();
      const wanted: Answer<bigint>[] = [];
      const calls = Array.from({ length: r.int(1, 120) }, (_, id) => {
        // Often little, sometimes about as much as there is, and sometimes too much. The answer itself takes 3 gas.
        const most = MOST_GAS - 3;
        const needs = r.pick([r.int(0, 900_000), r.int(0, most), most - r.int(0, 10), most + r.int(1, 1_000_000)]);
        const refuses = r.chance(0.3);
        if (needs > most) wanted.push(ranOut);
        else if (!refuses) wanted.push(ok(id));
        else wanted.push(needs < MOST_GAS * 0.75 ? refused : { ...refused, ranOut: true });
        return { ...(refuses ? refusing(id, needs) : good(id, needs)), gas: r.int(1, 2_000_000) };
      });
      expect(await limited(calls), `seed ${seed}`).toStrictEqual(wanted);
      const planned = calls.reduce((sum, { gas }) => sum + gas, 0);
      // Two groups in a row always need more than half of the gas, or they'd be one.
      const first = 2 * Math.ceil(planned / (Number(CALL_GAS) / 2));
      expect(sent.length, `seed ${seed}`).toBeLessThanOrEqual(first + calls.length);
    }
  });
});

describe("the budget of a report", () => {
  it("is one for all of its parts, and a part can be over before the rest", () => {
    const spend = (budget: RequestBudget) => {
      try {
        budget.spend();
        return "fine";
      } catch (error) {
        return error instanceof KirealError ? error.code : String(error);
      }
    };
    const whole = new RequestBudget(5);
    const [a, b] = [whole.part(), whole.part()];
    expect([a, a, b, whole].map(spend)).toEqual(["fine", "fine", "fine", "fine"]);
    expect([whole.used, a.used, b.used]).toEqual([4, 2, 1]);
    a.close();
    // What is over uses nothing any more, and the others don't notice.
    expect(spend(a)).toBe("REPORT_TIMEOUT");
    expect([whole.used, a.used]).toEqual([4, 2]);
    expect([b, b].map(spend)).toEqual(["fine", "TOO_MANY_CALLS"]);
    expect(spend(new RequestBudget(5, Date.now() - 1).part())).toBe("REPORT_TIMEOUT");
  });
});
