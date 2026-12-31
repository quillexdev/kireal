import { ETH } from "@kireal/chain";
import { SIGNATURE_HEADER, sign } from "@kireal/service-shared/signature";
import type { OpsContext } from "../../context.ts";
import { Api } from "../../lib/api.ts";
import { write } from "../../lib/calls.ts";
import { costOf, topUp } from "../../lib/funding.ts";
import { infraAddress } from "../../lib/infra.ts";
import { infraOf, Market, type Position } from "../../lib/market.ts";
import { testTokenAbi } from "../../lib/test-tokens.ts";
import type { Wallet } from "../../lib/wallets.ts";
import type { Playground, Stage } from "./stage.ts";

/** What the wallet of a case may use for gas. A new token with its pools takes most of it. */
const GAS = 40_000_000n;
/** 0.00001 ETH. Small sales of the token below fit into a pool that holds this much, and large ones don't. */
const E = 10n ** 13n;
const SUPPLY = 10n ** 24n;
const TIER = { fee: 3000, spacing: 60 } as const;
const wide = (quote: bigint): readonly Position[] => [
  { from: -6_000, to: 120_000, quote },
  { from: 0, to: 3_000, quote: quote / 2n },
];

/** The stage of the deployed website, with the wallets and the secrets of `ops`. */
export function stageOf(context: OpsContext): Stage {
  const { env, contracts, client, log, life, wallets } = context;
  return {
    env: env.APP_ENV,
    web: env.WEB_URL,
    apiUrl: env.PUBLIC_API_URL,
    api: new Api(context),
    pass: (method, url) => ({ [SIGNATURE_HEADER]: sign(env.INTERNAL_HMAC_SECRET, method, new URL(url).pathname) }),
    contracts,
    client,
    log,
    signal: life.signal,
    // To bring them here: node scripts/ops.mjs <environment> --get pictures <folder>
    pictures: `${env.DATA_DIR}/pictures`,
    secrets: secretsOf(process.env),
    play: env.APP_ENV === "production" || wallets.tests.length === 0 ? null : playground(context),
  };
}

/**
 * What this service keeps to itself: keys also without their "0x", passwords also without the rest of the URL, and the
 * keys in the URLs of nodes. The URL of a node alone isn't a secret, because the website may use the same one.
 */
function secretsOf(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.entries(env)
    .flatMap(([name, value = ""]) => {
      if (/SECRET|KEY|MNEMONIC|PASSWORD|TOKEN|DATABASE_URL/.test(name)) {
        return [value, value.replace(/^0x/, ""), URL.parse(value)?.password ?? ""];
      }
      if (!name.startsWith("RPC_URLS")) return [];
      const urls = value.split(",").flatMap((url) => URL.parse(url.trim()) ?? []);
      return urls.flatMap((url) => [url.password, ...url.pathname.split("/"), ...url.searchParams.values()]);
    })
    .filter((value) => value.length >= 12);
}

function playground(context: OpsContext): Playground {
  const { client, wallets } = context;
  const idle = [...wallets.tests];
  const queue: ((wallet: Wallet) => void)[] = [];
  let payments: Promise<unknown> = Promise.resolve();

  const withWallet: Playground["withWallet"] = async (run) => {
    const wallet = idle.pop() ?? (await new Promise<Wallet>((take) => queue.push(take)));
    try {
      const enough = costOf(GAS, await client.getGasPrice()) + 10n * E;
      // The Treasury makes one payment at a time.
      const payment = payments.then(() => topUp(context, wallet, enough));
      payments = payment.catch(() => undefined);
      await payment;
      return await run(wallet);
    } finally {
      const next = queue.shift();
      if (next) next(wallet);
      else idle.push(wallet);
    }
  };
  return {
    withWallet,
    newToken: () =>
      withWallet(async (wallet) => {
        const market = new Market(context, wallet);
        const { weth, usdg } = market.infra;
        // Worth as much as the ETH, at the prices of the pools.
        const dollars = 10n ** 7n;
        market.wrap(2n * E);
        market.usdg(2n * dollars);
        const token = market.token({ supply: SUPPLY });
        market.v3({ token, quoteToken: weth, ...TIER, positions: wide(E) });
        market.v4({ token, quoteToken: ETH, ...TIER, positions: wide(E) });
        market.v3({ token, quoteToken: usdg, ...TIER, positions: wide(dollars) });
        await market.build();
        return token;
      }),
    async mint(payer, to, amount) {
      const token = infraAddress(infraOf(context).owner, "plainToken");
      await write(client, payer, { address: token, abi: testTokenAbi, functionName: "mint", args: [to, amount] });
      return token;
    },
  };
}
