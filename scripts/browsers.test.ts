import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HASH = `0x${"ab".repeat(32)}`;
const TOKEN = `0x${"cd".repeat(20)}`;
const SCRIPT = fileURLToPath(new URL("browsers.mjs", import.meta.url));

/** A small website with its API. Every page has a heading, also one that answers with an error. */
let server: Server;
let origin = "";
let pictures = "";
let opened: string[] = [];
/** What a page answers, if it isn't 200. */
let states: Record<string, number> = {};
beforeEach(async () => {
  [opened, states] = [[], {}];
  pictures = mkdtempSync(join(tmpdir(), "kireal-browsers-"));
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", origin);
    const json: Record<string, unknown> = {
      "/v1/config": {},
      "/v1/reports": { items: [{ hash: HASH, token: { address: TOKEN, symbol: null } }] },
      "/v1/locks": { items: [] },
    };
    // The first page is there twice, so that a browser opens one that it knows already.
    const listed = ["/", "/docs", "/"].map((path) => `<url><loc>${origin}${path}</loc></url>`).join("");
    if (pathname in json) response.end(JSON.stringify(json[pathname]));
    else if (pathname === "/sitemap.xml") response.end(`<urlset>${listed}</urlset>`);
    else if (pathname === "/favicon.ico") response.writeHead(204).end();
    else {
      opened.push(pathname);
      const isKnown = request.headers["if-none-match"] === '"one"';
      response.writeHead(isKnown ? 304 : (states[pathname] ?? 200), {
        "content-type": "text/html",
        "cache-control": "max-age=0, must-revalidate",
        etag: '"one"',
      });
      response.end(isKnown ? undefined : "<!doctype html><title>Page</title><h1>A page</h1>");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.close();
  rmSync(pictures, { recursive: true, force: true });
});

/** Opens every page of the website above in Firefox. */
const look = (environment: string) =>
  new Promise<{ code: unknown; lines: string[] }>((done) => {
    const env = { ...process.env, WEB_URL: origin, API_URL: origin, DATA_DIR: pictures };
    execFile(process.execPath, [SCRIPT, environment, "firefox", "pages"], { env }, (error, stdout, stderr) =>
      done({ code: error?.code ?? 0, lines: `${stdout}${stderr}`.split("\n") }),
    );
  });

describe("a look at the website in another browser", () => {
  it("opens every page, also one that it knows, and leaves out /launch in production", async () => {
    const { code, lines } = await look("production");
    expect(lines).toContain("Everything works.");
    expect(code).toBe(0);
    expect(opened).toEqual(["/", "/docs", "/", `/r/${HASH}`, `/t/${TOKEN}`]);
    expect(readdirSync(join(pictures, "browsers/production"))).toContain("docs-firefox.png");
  });

  it("fails for a page that answers with an error, even if it looks like the others", async () => {
    states = { "/docs": 404, [`/r/${HASH}`]: 500 };
    const { code, lines } = await look("rehearsal");
    expect(lines.filter((line) => line.startsWith("FAIL")).map((line) => line.replaceAll(/\s+/g, " "))).toEqual([
      "FAIL /docs The page answers 404.",
      `FAIL /r/${HASH} The page answers 500.`,
    ]);
    expect(lines).toContain("2 failed.");
    expect(code).toBe(1);
    expect(opened).toContain("/launch");
  });
});
