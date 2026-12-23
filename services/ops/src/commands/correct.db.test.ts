import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { correct } from "./correct.ts";

/** Report 7 is at block 7. */
const hashOf = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const TEXT = "The value of the whole supply is up to 2% too high";

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  await database.pool.query(`
    insert into reports (hash, token, quote, block_number, block_time, snapshot_hash, snapshot_gzip, result_gzip,
        raw_bytes, sellable, face, exit_full, exit_full_known, chain_check, checks, meta)
      select '0x' || lpad(to_hex(n), 64, '0'), 'token', 'ETH', n, n, 'snapshot', sha256(n::text::bytea), '\\x00ff0a', 3,
        2::numeric ^ 256 - n, 0, 1, true, 'match', '[{"a": 1.10}, null]', '{"b": 1}'
        from generate_series(1, 20) n`);
});
afterEach(async () => {
  test.close();
  await database.close();
});

const run = async (...args: string[]) => (await correct(test.context, args)).summary;
/** The reports with a correction, by their number. */
async function corrected(): Promise<Record<number, string>> {
  const { rows } = await database.pool.query<{ n: number; correction: string }>(
    "select block_number::int as n, correction from reports where correction is not null",
  );
  return Object.fromEntries(rows.map(({ n, correction }) => [n, correction]));
}
/** Everything else that the table holds. */
const others = async () =>
  (
    await database.pool.query(
      "select md5(string_agg((to_jsonb(r) - 'correction')::text, '' order by hash)) from reports r",
    )
  ).rows;
const file = (name: string, content: string) => {
  mkdirSync(join(test.folder, "wrong"), { recursive: true });
  writeFileSync(join(test.folder, name), content);
};

describe("a correction", () => {
  it("stands next to one report, some blocks or a list of reports, and changes nothing else", async () => {
    const before = await others();
    expect(await run(hashOf(3), TEXT)).toMatchObject({ reports: 1, changed: 1 });
    expect(await run("18-30", TEXT)).toMatchObject({ reports: 3, changed: 3 });
    file("wrong/one.txt", `${hashOf(5)}\r\n\n  ${hashOf(6).toUpperCase().replace("0X", "0x")}\n${hashOf(5)}\n`);
    expect(await run("wrong/one.txt", ...TEXT.split(" "))).toMatchObject({ reports: 2, changed: 2 });
    file("absolute.txt", hashOf(7));
    expect(await run(join(test.folder, "absolute.txt"), "Another mistake")).toMatchObject({ changed: 1 });
    const same = Object.fromEntries([3, 5, 6, 18, 19, 20].map((n) => [n, TEXT]));
    expect(await corrected()).toEqual({ ...same, 7: "Another mistake" });
    expect(await others()).toEqual(before);
  });

  it("can be changed and taken away again", async () => {
    await run("1-4", TEXT);
    expect(await run("3-6", "It was only 1%")).toMatchObject({ reports: 4, changed: 4 });
    // Those that say the same already don't count.
    expect(await run("1-6", "It was only 1%")).toMatchObject({ reports: 6, changed: 2 });
    expect(await run("2-20", "--clear")).toMatchObject({ reports: 19, changed: 5, correction: null });
    expect(await corrected()).toEqual({ 1: "It was only 1%" });
  });

  it("is only counted in a dry run", async () => {
    await run("1-2", TEXT);
    const before = await corrected();
    expect(await run("1-10", "--dry-run", TEXT)).toMatchObject({ reports: 10, wouldChange: 8 });
    expect(await run("1-10", "--clear", "--dry-run")).toMatchObject({ reports: 10, wouldChange: 2 });
    expect(await corrected()).toEqual(before);
    expect(await run("1-10", TEXT)).toMatchObject({ reports: 10, changed: 8 });
  });

  it("isn't written anywhere if one of the hashes doesn't belong to a report", async () => {
    await expect(run(hashOf(99), TEXT)).rejects.toThrow(`1 of 1 hashes aren't reports: ${hashOf(99)}`);
    file("some.txt", [1, 2, 98, 99].map(hashOf).join("\n"));
    await expect(run("some.txt", TEXT)).rejects.toThrow("2 of 4 hashes aren't reports");
    await expect(run("30-40", TEXT)).rejects.toThrow("no report at the blocks 30-40");
    await expect(run("9-8", TEXT)).rejects.toThrow("comes after the last one");
    expect(await corrected()).toEqual({});
  });

  it("only reads lists on the volume, and doesn't repeat what else is in a file", async () => {
    await expect(run("../../etc/hostname", TEXT)).rejects.toThrow(`The file has to be in ${test.folder}`);
    await expect(run("/etc/hostname", TEXT)).rejects.toThrow(`The file has to be in ${test.folder}`);
    file("other.txt", `${hashOf(1)}\nsomething that nobody should see`);
    const error = await run("other.txt", TEXT).catch((error: Error) => error.message);
    expect(error).toContain("Line 2 of");
    expect(error).not.toContain("nobody should see");
    // The first one is a sentence without a place, the second one is a folder.
    for (const args of [
      ["The", "value", "is", "wrong"],
      ["wrong", TEXT],
    ]) {
      await expect(run(...args)).rejects.toThrow(`no list of reports at ${join(test.folder, args[0] ?? "")}. Usage:`);
    }
    file("empty.txt", "\n");
    await expect(run("empty.txt", TEXT)).rejects.toThrow("is empty");
    expect(await corrected()).toEqual({});
  });

  it("needs a place and a text that everybody can read", async () => {
    // One digit is missing, so this isn't a file either.
    for (const args of [[], [hashOf(1)], [hashOf(1).slice(0, -1), TEXT], ["", TEXT], [hashOf(1), "--claer"]]) {
      await expect(run(...args)).rejects.toThrow("Usage: correct <where>");
    }
    await expect(run(hashOf(1), "First\nSecond")).rejects.toThrow("line break");
    await expect(run(hashOf(1), "x".repeat(301))).rejects.toThrow("301 characters");
    expect(await corrected()).toEqual({});
  });
});
