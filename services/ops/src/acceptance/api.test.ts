import { describe, expect, it } from "vitest";
import { ensureSameList, type Listed, wantedStatus } from "./api.ts";

describe("a list of the API", () => {
  const whole = (...ids: string[]): Listed => ({ ids, isWhole: true });
  const cut = (...ids: string[]): Listed => ({ ids, isWhole: false });
  /** Without `now`, the table has everything by now that the API has listed. */
  const compare =
    (listed: Listed, stored: Listed, now = listed) =>
    () =>
      ensureSameList(listed, stored, now, "reports");

  it("may only have newer items than the table had, and only at the start", () => {
    for (const listed of [whole("c", "b", "a"), whole("e", "d", "c", "b", "a")]) {
      expect(compare(listed, whole("c", "b", "a"))).not.toThrow();
    }
    expect(compare(whole(), whole())).not.toThrow();
    expect(compare(whole("a"), whole())).not.toThrow();
    for (const listed of [whole("c", "b"), whole("c", "a"), whole("c", "b", "x", "a"), whole("c", "b", "a", "x")]) {
      expect(compare(listed, whole("c", "b", "a"))).toThrow("reports");
    }
  });

  it("has nothing at the start that doesn't belong there, such as items that a filter should keep out", () => {
    const strangers = "reports: items that don't belong there: got";
    expect(compare(whole("b", "a"), whole("a"), whole("a"))).toThrow(`${strangers} [ 'b' ]`);
    expect(compare(whole("x", "b", "a"), whole("a"), whole("b", "a"))).toThrow(`${strangers} [ 'x' ]`);
    expect(compare(whole("x"), whole(), whole())).toThrow(`${strangers} [ 'x' ]`);
    expect(compare(whole("b", "a"), whole("a"), whole("c", "b", "a"))).not.toThrow();
  });

  it("isn't right if the newest item is missing, or if there is nothing", () => {
    for (const listed of [whole("b", "a"), whole(), cut("x", "y")]) {
      expect(compare(listed, whole("c", "b", "a"))).toThrow("reports: the newest one, c, isn't in the list");
    }
  });

  it("can be longer than what is compared, but it can't end too early", () => {
    expect(compare(cut("d", "c", "b"), cut("c", "b", "a"))).not.toThrow();
    expect(compare(cut("d", "c", "b"), whole("c", "b", "a"))).not.toThrow();
    expect(compare(whole("c", "b", "a", "z"), cut("c", "b", "a"))).not.toThrow();
    // A cursor that ends after the first page.
    expect(compare(whole("d", "c", "b"), cut("c", "b", "a"))).toThrow("reports");
    // A filter that lets others through at the end.
    expect(compare(cut("c", "b", "a", "z"), whole("c", "b", "a"))).toThrow("reports");
  });
});

describe("the status that is wanted", () => {
  const status = (indexer: "ok" | "delayed" | "down", v4IndexPercent: number | null) => ({
    v4IndexPercent,
    services: (["api", "indexer", "reporter"] as const).map((name) => ({
      ...{ name, lastSeen: 1, version: null },
      state: name === "indexer" ? indexer : ("ok" as const),
    })),
  });
  const fine = { v4IndexPercent: 100, states: { api: "ok", indexer: "ok", reporter: "ok" }, overall: "operational" };

  it("has a whole index everywhere but in production", () => {
    for (const env of ["rehearsal", "staging"]) {
      expect(wantedStatus(status("delayed", 99), env)).toEqual(fine);
      expect(wantedStatus(status("ok", 100), env)).toEqual(fine);
    }
  });

  it("can have a part of the index in production, if it says so", () => {
    expect(wantedStatus(status("ok", 99), "production")).toEqual({ ...fine, v4IndexPercent: 99 });
    expect(wantedStatus(status("delayed", 12), "production")).toEqual({
      ...{ v4IndexPercent: 12, overall: "delayed" },
      states: { api: "ok", indexer: "delayed", reporter: "ok" },
    });
    // That's no excuse for anything else.
    expect(wantedStatus(status("delayed", 100), "production")).toEqual(fine);
    expect(wantedStatus(status("down", 50), "production")).toEqual({ ...fine, v4IndexPercent: 50 });
    expect(wantedStatus(status("ok", null), "production")).toEqual(fine);
  });
});
