import { describe, expect, it } from "vitest";
import { summaryOf } from "./summary";

type State = "ok" | "delayed" | "down";
const summary = (api: State, indexer: State, reporter: State) =>
  summaryOf({
    services: Object.entries({ api, indexer, reporter }).map(([name, state]) => ({
      name: name as "api" | "indexer" | "reporter",
      state,
      lastSeen: null,
      version: null,
    })),
  });

describe("summaryOf", () => {
  it("says that everything works only if every service does", () => {
    expect(summary("ok", "ok", "ok").title).toBe("Everything is working.");
    expect(summary("ok", "delayed", "ok").title).toBe("A part of Kireal is delayed.");
    expect(summary("delayed", "delayed", "ok").title).toBe("Parts of Kireal are delayed.");
  });

  it("names the worst first, and what each trouble means", () => {
    expect(summary("ok", "delayed", "down")).toEqual({
      title: "A part of Kireal is down.",
      text: "There are no new reports for now. Earlier ones still work. New locks, anchors and pools take longer to show up.",
    });
    expect(summary("ok", "down", "down").title).toBe("Parts of Kireal are down.");
  });

  it("doesn't speak of parts if nothing works", () => {
    expect(summary("down", "down", "down").title).toBe("Kireal is down.");
  });
});
