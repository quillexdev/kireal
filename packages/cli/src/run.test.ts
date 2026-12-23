import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "./testing.ts";

const vector = (name: string) => fileURLToPath(new URL(`../../../engine/vectors/${name}`, import.meta.url));
const hashes = JSON.parse(readFileSync(vector("hashes.json"), "utf8")) as Record<string, string>;

describe("recompute", () => {
  let api = "";
  const wrong = `0x${"ab".repeat(32)}`;
  let isBusy = false;
  const server = createServer((request, response) => {
    const hash = /^\/v1\/reports\/(0x[0-9a-f]{64})\/snapshot$/.exec(request.url ?? "")?.[1];
    const name = Object.keys(hashes).find((key) => hashes[key] === hash) ?? (hash === wrong ? "S2" : undefined);
    response.statusCode = isBusy ? 429 : name ? 200 : 404;
    response.end(name ? readFileSync(vector(`${name}.snapshot`)) : "");
  });
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(() => server.close());

  it("prints the hash of a file", async () => {
    expect(await call("recompute", vector("S1.snapshot"))).toEqual({ code: 0, out: `${hashes.S1}\n`, err: "" });
  });
  it("downloads a report and confirms its hash", async () => {
    expect(await call("recompute", hashes.S5 ?? "", "--api", api)).toEqual({ code: 0, out: `${hashes.S5}\n`, err: "" });
  });
  it("fails when the snapshot belongs to another report", async () => {
    const { code, err } = await call("recompute", wrong, "--api", api);
    expect(code).toBe(1);
    expect(err).toContain(wrong);
  });
  it("fails when the report doesn't exist", async () => {
    const unknown = `0x${"cd".repeat(32)}`;
    const none = { code: 1, out: "", err: "Kireal has no report with this hash.\n" };
    expect(await call("recompute", unknown, "--api", api)).toEqual(none);
    expect((await call("recompute", "no-such-file.snapshot")).code).toBe(1);
    // Nothing listens on this port, so nobody knows whether the report exists.
    const silent = await call("recompute", unknown, "--api", "http://127.0.0.1:9");
    expect(silent).toEqual({ code: 69, out: "", err: "http://127.0.0.1:9 doesn't answer.\n" });
    isBusy = true;
    const busy = await call("recompute", unknown, "--api", api);
    isBusy = false;
    expect([busy.code, busy.err]).toEqual([69, expect.stringContaining("takes no more requests for now.")]);
  });
  it("uses the format's exit codes and prints nothing to stdout", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kireal-")), "broken.snapshot");
    writeFileSync(file, readFileSync(vector("S1.snapshot"), "utf8").replace("end,2", "end,3"));
    expect(await call("recompute", file)).toEqual({ code: 2, out: "", err: "BAD_END\n" });
    writeFileSync(file, readFileSync(vector("S1.snapshot"), "utf8").replace(/supply,\d+/, "supply,0"));
    expect(await call("recompute", file)).toEqual({ code: 4, out: "", err: "NOTHING_SELLABLE\n" });
  });
});

describe("math", () => {
  it("runs a formula", async () => {
    expect((await call("math", "mulDivUp", "1", "1", "3")).out).toBe("1\n");
    expect((await call("math", "sqrtPriceAtTick", "-1")).out).toBe("79224201403219477170569942574\n");
    expect((await call("math", "mulDiv", "0x10", "3", "2")).out).toBe("24\n");
    expect((await call("math", "swapStep", "1", "2", "1", "1", "0")).out).toMatch(
      /^next \d+\namountIn \d+\namountOut \d+\nfee \d+\n$/,
    );
  });
  it("reports engine errors with their exit code", async () => {
    expect(await call("math", "mulDiv", "1", "1", "0")).toEqual({ code: 3, out: "", err: "DIV_ZERO\n" });
    expect(await call("math", "sqrtPriceAtTick", "887273")).toEqual({ code: 2, out: "", err: "BAD_TICK\n" });
  });
  it("explains wrong usage", async () => {
    expect((await call("math", "mulDiv", "1")).err).toContain("mulDiv takes <a: uint256> <b: uint256> <d: uint256>");
    expect((await call("math", "mulDiv", "1", "2", "x")).code).toBe(64);
    expect((await call("math", "amount0Delta", "1", "2", "3", "yes")).err).toContain(`"yes" isn't a bool`);
    expect((await call("nothing")).code).toBe(64);
    expect((await call()).code).toBe(64);
    expect((await call("help")).code).toBe(0);
    expect((await call("recompute", "--what", "x")).code).toBe(64);
    expect((await call("recompute", `0x${"ab".repeat(32)}`, "--api", "ftp://x")).err).toContain(
      `"ftp://x" isn't a web address`,
    );
  });
});
