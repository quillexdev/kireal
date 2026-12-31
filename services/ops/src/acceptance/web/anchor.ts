import { type Report, reportSchema } from "@kireal/api/schemas";
import type { Address } from "@kireal/engine";
import { reportsAbi } from "@kireal/engine/abi";
import type { Locator, Page, Route } from "@playwright/test";
import { createWalletClient, custom } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Wallet } from "../../lib/wallets.ts";
import { ensure, equal } from "../suite.ts";
import { dayText, shortHex } from "./expected.ts";
import type { Place } from "./pages.ts";
import { type Site, says, settle, textOf, until } from "./site.ts";
import type { Playground, Stage } from "./stage.ts";
import { intercept, section, shownReport } from "./token.ts";
import { TestWallet } from "./wallet.ts";

/** Connects the test wallet through the dialog that everybody uses. The header only offers it on pages about locks. */
export async function connect(page: Page, place: "main" | "banner" = "main"): Promise<void> {
  await page.getByRole(place).getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog", { name: "Connect wallet" }).getByRole("button", { name: "Test wallet" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
}

const ANCHOR = "Anchor on chain";
/** How the site asks a wallet for its address. */
export const CONNECT = "wallet_requestPermissions";
/** A poor connection, where every answer takes longer than a page waits before it asks about its anchor again. */
const SLOW_MS = 4_000;
const slowly = async (route: Route) => {
  await new Promise((next) => setTimeout(next, SLOW_MS));
  await route.continue();
};

/** Opens a page with a report, and the part of it about anchoring. */
async function openAnchor(site: Site, page: Page, path: string): Promise<Locator> {
  await site.open(page, path);
  // The page of a token may start with an older report. Whatever is open there closes when the newest one arrives.
  await settle(page);
  const isUpdating = async () => (await textOf(page.locator("main"))).includes("Updating.");
  await until("The end of the update", async () => !(await isUpdating()), 60);
  const about = section(page, "About this report");
  await about.getByRole("button", { name: ANCHOR }).click();
  await says(about, "This writes the report's hash into a contract, with the time and your address.");
  return about;
}

const anchorsOf = ({ stage: { client, contracts } }: Site, { hash }: Report) => ({
  has: (address: Address) =>
    client.readContract({
      address: contracts.reports,
      abi: reportsAbi,
      functionName: "hasAnchored",
      args: [hash, address],
    }),
  first: () =>
    client.readContract({ address: contracts.reports, abi: reportsAbi, functionName: "firstAnchor", args: [hash] }),
});

/**
 * W9. Writes the hash of the report that a page shows into the contract, where nobody has done that yet. The same page
 * says so soon after, also on a poor connection.
 */
export async function anchors(site: Site, play: Playground, { name, path }: Place): Promise<string> {
  return play.withWallet(async (owner) => {
    const wallet = new TestWallet(owner, site.stage.client);
    const me = wallet.address.toLowerCase();
    return site.visit({ name, wallet }, async (page) => {
      const about = await openAnchor(site, page, path);
      const report = await shownReport(site, page);
      const { hash } = report;
      await connect(page);
      await intercept(page, `/v1/reports/${hash}`, slowly);
      await about.getByRole("button", { name: ANCHOR }).click();
      const steps = about.getByRole("list", { name: "Your transaction" });
      await says(steps, "Checking the transaction Confirm in your wallet Sending");
      await says(steps, "Confirmed");
      await page.getByRole("status").filter({ hasText: "Anchored on chain." }).waitFor();

      const [by, at] = await anchorsOf(site, report).first();
      equal(by.toLowerCase(), me, "who anchored the report, in the contract");
      const started = Date.now();
      const secondsSince = () => `${Math.round((Date.now() - started) / 1_000)} seconds`;
      const { api } = site.stage;
      await until(
        "The anchor in the API",
        async () => (await api.get(`/v1/reports/${hash}`, reportSchema)).anchorCount > 0,
        60,
      );
      const indexed = secondsSince();
      const line = `First anchored ${dayText(Number(at))} by ${shortHex(me)}`;
      await says(about, line).catch(() => {
        throw new Error(
          `The API knew the anchor after ${indexed}, but the open page still doesn't after ${secondsSince()}, ` +
            `with answers that take ${SLOW_MS / 1_000} seconds`,
        );
      });
      const shown = secondsSince();

      // It's still there when somebody comes back, and nobody can do it twice.
      await openAnchor(site, page, `/r/${hash}`);
      await says(about, "You've already anchored this report.");
      await says(about, line).catch(() => {
        throw new Error(`Opened again, the page of the report doesn't say "${line}" any more`);
      });
      equal(
        await about.getByRole("button", { name: ANCHOR }).getAttribute("aria-disabled"),
        "true",
        "whether the button is off",
      );
      equal(wallet.asked, [CONNECT, "eth_sendTransaction"], "what the wallet was asked");
      return (
        `anchored by ${shortHex(me)}. The API knew it after ${indexed}, and the page after ${shown}, ` +
        `with answers that take ${SLOW_MS / 1_000} seconds`
      );
    });
  });
}

/** Something that a page asks a wallet for. */
export interface Deed {
  /** Names the pictures of failed visits. */
  readonly name: string;
  /** The button that asks the wallet. */
  readonly button: string | RegExp;
  /** Opens the page, connects the wallet and gets everything ready. Gives back the part that has the button. */
  open(page: Page): Promise<Locator>;
  /** Fails if something has reached the chain in the name of this address. */
  untouched(address: Address): Promise<void>;
}
export const DECLINED = "You declined the request. Nothing was sent.";

/** A wallet that nobody has used before. It has nothing at all, and its key is forgotten with it. */
export function emptyWallet({ client }: Stage, chain: Wallet["chain"]): TestWallet {
  const account = privateKeyToAccount(generatePrivateKey());
  return new TestWallet(createWalletClient({ account, chain, transport: custom(client) }), client);
}

/**
 * W11. Whatever goes wrong in a wallet is explained, and nothing reaches the chain: its owner says no, it's on another
 * network, or it has no ETH.
 */
export async function troubleWith(site: Site, owner: Wallet, poor: TestWallet, deed: Deed): Promise<string> {
  const { client } = site.stage;
  const { name, button, open, untouched } = deed;
  const wallet = new TestWallet(owner, client);
  await site.visit({ name: `${name}-declined`, wallet, signed: true }, async (page) => {
    const part = await open(page);
    wallet.declines = true;
    await part.getByRole("button", { name: button }).click();
    await says(part.getByRole("alert"), DECLINED);
    equal([wallet.asked.at(-1), wallet.sent], ["eth_sendTransaction", []], "what the wallet was asked and has sent");
    await untouched(wallet.address);
  });

  const abroad = new TestWallet(owner, client, 1);
  await site.visit({ name: `${name}-network`, wallet: abroad, signed: true }, async (page) => {
    const part = await open(page);
    await says(part, "Switch to Robinhood Chain Testnet to continue.");
    equal(await part.getByRole("button", { name: button }).count(), 0, "buttons that work on another network");
    await part.getByRole("button", { name: "Switch network" }).click();
    await part.getByRole("button", { name: button }).waitFor();
    equal(abroad.asked, [CONNECT, "wallet_switchEthereumChain"], "what the wallet was asked");
  });

  const said = await site.visit({ name: `${name}-gas`, wallet: poor, signed: true }, async (page) => {
    const part = await open(page);
    await part.getByRole("button", { name: button }).click();
    const text = await textOf(part.getByRole("alert"));
    ensure(/^You need about (0\.\d+|<0\.000001) ETH for gas\.$/.test(text), `Without ETH the page says "${text}"`);
    equal(poor.asked, [CONNECT], "what the wallet was asked");
    await untouched(poor.address);
    return text;
  });
  return `declined, on another network, and without ETH: "${said}"`;
}

/** W11, for anchoring. */
export function anchorTrouble(site: Site, play: Playground, report: Report): Promise<string> {
  return play.withWallet((owner) =>
    troubleWith(site, owner, emptyWallet(site.stage, owner.chain), {
      name: "W11",
      button: ANCHOR,
      open: async (page) => {
        const about = await openAnchor(site, page, `/r/${report.hash}`);
        await connect(page);
        return about;
      },
      untouched: async (address) =>
        ensure(!(await anchorsOf(site, report).has(address)), "Something was anchored after all"),
    }),
  );
}
