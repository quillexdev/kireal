import { type Report, reportSchema } from "@kireal/api/schemas";
import { reportsAbi } from "@kireal/engine/abi";
import type { Page } from "@playwright/test";
import { createWalletClient, custom } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ensure, equal } from "../suite.ts";
import { dayText, shortHex } from "./expected.ts";
import { type Site, says, textOf, until } from "./site.ts";
import type { Playground } from "./stage.ts";
import { section } from "./token.ts";
import { TestWallet } from "./wallet.ts";

/** Connects the test wallet through the dialog that everybody uses. The page has to offer it in its main part. */
export async function connect(page: Page): Promise<void> {
  await page.locator("main").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog", { name: "Connect wallet" }).getByRole("button", { name: "Test wallet" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
}

const ANCHOR = "Anchor on chain";
/** How the site asks a wallet for its address. */
const CONNECT = "wallet_requestPermissions";
/** Opens a report and its part about anchoring. */
async function openAnchor(site: Site, page: Page, hash: string) {
  await site.open(page, `/r/${hash}`);
  const about = section(page, "About this report");
  await about.getByRole("button", { name: ANCHOR }).click();
  await says(about, "This writes the report's hash into a contract, with the time and your address.");
  return about;
}

const anchorsOf = ({ stage: { client, contracts } }: Site, { hash }: Report) => ({
  has: (address: `0x${string}`) =>
    client.readContract({
      address: contracts.reports,
      abi: reportsAbi,
      functionName: "hasAnchored",
      args: [hash, address],
    }),
  first: () =>
    client.readContract({ address: contracts.reports, abi: reportsAbi, functionName: "firstAnchor", args: [hash] }),
});

/** W9. Writes the hash of a report that nobody has anchored into the contract, and finds it on the report's page. */
export async function anchors(site: Site, play: Playground, report: Report): Promise<string> {
  const { hash } = report;
  return play.withWallet(async (owner) => {
    const wallet = new TestWallet(owner, site.stage.client);
    const me = wallet.address.toLowerCase();
    return site.visit({ name: "W9", wallet }, async (page) => {
      const about = await openAnchor(site, page, hash);
      await connect(page);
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
          `The API knew the anchor after ${indexed}, but the open page still doesn't after ${secondsSince()}`,
        );
      });
      const shown = secondsSince();

      // It's still there when somebody comes back, and nobody can do it twice.
      await openAnchor(site, page, hash);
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
      return `anchored by ${shortHex(me)}. The API knew it after ${indexed}, and the page after ${shown}`;
    });
  });
}

/** W11, for anchoring: whatever goes wrong in a wallet is explained, and nothing reaches the chain. */
export async function walletTrouble(site: Site, play: Playground, report: Report): Promise<string> {
  const { client } = site.stage;
  const { hash } = report;
  const untouched = async ({ address }: TestWallet) =>
    ensure(!(await anchorsOf(site, report).has(address)), "Something was anchored after all");

  return play.withWallet(async (owner) => {
    const wallet = new TestWallet(owner, client);
    await site.visit({ name: "W11-declined", wallet }, async (page) => {
      const about = await openAnchor(site, page, hash);
      await connect(page);
      wallet.declines = true;
      await about.getByRole("button", { name: ANCHOR }).click();
      await says(about.getByRole("alert"), "You declined the request. Nothing was sent.");
      await untouched(wallet);
    });

    const abroad = new TestWallet(owner, client, 1);
    await site.visit({ name: "W11-network", wallet: abroad }, async (page) => {
      const about = await openAnchor(site, page, hash);
      await connect(page);
      await says(about, "Switch to Robinhood Chain Testnet to continue.");
      equal(await about.getByRole("button", { name: ANCHOR }).count(), 0, "buttons to anchor on another network");
      await about.getByRole("button", { name: "Switch network" }).click();
      await about.getByRole("button", { name: ANCHOR }).waitFor();
      equal(abroad.asked, [CONNECT, "wallet_switchEthereumChain"], "what the wallet was asked");
    });

    // A new account, which has nothing.
    const account = privateKeyToAccount(generatePrivateKey());
    const poor = new TestWallet(createWalletClient({ account, chain: owner.chain, transport: custom(client) }), client);
    const said = await site.visit({ name: "W11-gas", wallet: poor }, async (page) => {
      const about = await openAnchor(site, page, hash);
      await connect(page);
      await about.getByRole("button", { name: ANCHOR }).click();
      const text = await textOf(about.getByRole("alert"));
      ensure(/^You need about 0\.\d+ ETH for gas\.$/.test(text), `Without ETH the page says "${text}"`);
      equal(poor.asked, [CONNECT], "what the wallet was asked");
      await untouched(poor);
      return text;
    });
    return `declined, on another network, and without ETH: "${said}"`;
  });
}
