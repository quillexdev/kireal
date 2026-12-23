# Known limits

What doesn't work, or works with a restriction. Each entry says what it is, why, what it means and how to
remove it. The site doesn't promise anything listed here.

## Railway plan

- **What:** the Railway workspace is on the Hobby plan. The specification assumes Pro.
- **Why:** plans are the owner's choice, and this build doesn't change paid plans.
- **Effect:** a replica gets at most 8 GB of memory and a volume holds at most 5 GB. Services are sized to fit. If the
  database ever fills 90% of its volume, new reports stop until there is more room. At 95%, the index stops too, and new
  locks and pools don't show up. What is there already can still be read.
- **Who could cause it:** anybody who pays for enough events. Kireal keeps all events of its contracts, and the cheapest
  one is to offer the same lock to somebody again and again. That takes about 3,300 gas and 400 bytes each time, so
  filling the volume costs about 0.75 ETH at a gas price of 0.02 gwei.
- **Remedy:** move the workspace to Pro, raise the sizes in `scripts/railway.mjs` and run
  `node scripts/railway.mjs setup`. `docs/14` section 2 describes what to do about a full database, and how to get rid of
  such offers.

## Launch curves and Uniswap v2

- **What:** reports only cover Uniswap v3 and v4 pools that hold ETH, WETH or USDG. Tokens that still trade on a
  launchpad's own curve, in a Uniswap v2 pair or against another asset can't be measured there.
- **Why:** docs/04 covers v3 and v4. A reader for launch curves is only allowed if a curve's source is verified and its
  formula matches 200 real trades exactly. The busy launchpads don't pass that test (`reports/run-1/S5.md`).
- **Effect:** such a token gets the message that no v3 or v4 pool was found. If a token has a v3 or v4 pool and also a v2
  pair, the report mentions the pair and how much it holds, but its numbers don't include it.
- **Remedy:** add a v2 pool type to a new file version, `kireal-snapshot,2`, in both engines.

## Hooked pools

- **What:** pools whose hook can change or refuse a swap aren't computed by Kireal's engines. Their numbers come from
  Uniswap's quoter, and only count if a trial sale of the same size at the same block is paid in full.
- **Why:** such a hook can do anything, so no formula can stand for it.
- **Effect:**
  - A hook whose pool holds real money could recognize a trial, pay it, and refuse real sales. The report can't see that.
  - A pool that only accepts certain routers, or that wants extra data with each swap, counts as refusing.
  - A sale is never split between a hooked pool and other pools, so a real sale that is split may get more.
  - Custom amounts aren't available if a token only has hooked pools.
- **Remedy:** none in general. A hook that many tokens use could get an engine of its own once its source is verified.

## Tokens with very many locks

- **What:** a token with roughly 80,000 locks or more can't get new reports.
- **Why:** a report reads every lock of its token from both sources, and has 30 seconds and 400 requests for everything.
  Locks can't be deleted, and anybody can create one, even for a single unit of a token.
- **Effect:** somebody could stop new reports for a token on purpose, with about 800 transactions that need 8 billion gas
  together. The page would say that the token has too many pools or locks to read in one go. Reports that exist already
  stay, and can still be computed again. These numbers are calculated, not tried.
- **Remedy:** take the terms of older locks, which never change, from Kireal's own index, and only compare their sum with
  the contract.

## Pools that one node leaves out

- **What:** the list of Uniswap v4 pools comes from one node. Another one checks it once a day.
- **Why:** Uniswap's contract has no list of its pools, so Kireal has to read every event since it was deployed. Asking two
  nodes for all of them, all the time, is more than public nodes allow.
- **Effect:** if the first node leaves out a pool, reports miss it until the daily check gets to its block. Then an alarm
  names it. The very first check of all blocks takes about three days. Pools of Uniswap v3 are asked for directly, from
  both sources.
- **Remedy:** the two paid nodes that "Public nodes only" describes. They're asked first, and they allow more requests, so
  the check of all blocks is over sooner.

## Another version of the lock contract

- **What:** the indexer, the database, the API and the site know exactly one `KirealLocks` contract.
- **Why:** there is only one, and its locks are told apart by their number alone.
- **Effect:** the contract can't be changed. If a mistake is found in it, a corrected one can't simply stand next to it:
  after changing the address, the site would no longer show the old locks. They'd stay on the chain, and anybody could
  still release them there.
- **Remedy:** tell locks apart by contract and number in all four places before a second contract is deployed.

## Searching by symbol on mainnet

- **What:** on mainnet the search only finds a symbol or a name if somebody has asked for a report on that token before.
- **Why:** Kireal asks the network's explorer for tokens that it doesn't know. The mainnet explorer refuses requests from
  servers. Kireal doesn't work around that.
- **Effect:** a search for another token ends with `No token found. Try its address.` An address always works.
- **Remedy:** an API key from the explorer's operator, or a list of tokens that Kireal gathers itself from the pool index.

## Wallets on phones

- **What:** WalletConnect isn't built in. Kireal works with browser extensions, and with the browser inside a wallet app.
- **Why:** its current version has a license of its own, and it needs an account that belongs to the owner.
- **Effect:** in Safari or Chrome on a phone, `Connect wallet` says that no wallet was found, and how to go on.
- **Remedy:** accept that license, create a project ID, and add the connector in `apps/web/lib/wagmi.ts`.

## Public nodes only

- **What:** both sources of every report are public nodes. Nobody has a contract with their operators.
- **Why:** paid nodes need an account that belongs to the owner.
- **Effect:** if all nodes of a source are down or limit Kireal, reports take longer, name only one source, or fail with a
  message. The nodes forget old blocks after minutes. So `Check the inputs too` on `/verify` only works for new
  reports, unless somebody enters the address of an archive node. Recomputing a report always works.
- **Remedy:** put two paid nodes of different providers into `owner.env` as `RPC_URL_PRIMARY` and `RPC_URL_SECONDARY`,
  run `node scripts/railway.mjs variables production api indexer reporter ops --from <the copy that is deployed>`, and
  deploy these services again.

## Uniswap on the testnet

- **What:** `staging` uses copies of Uniswap's contracts that Kireal deploys from the official bytecode.
- **Why:** Uniswap has no official deployment on Robinhood Chain Testnet, only copies by strangers.
- **Effect:** reports on the testnet only see pools in Kireal's own copies. Mainnet uses Uniswap's own contracts.
- **Remedy:** enter the official addresses in `deployments/environments.json` once they exist.

## Backups and alarms

- **What:** the daily backups lie on a volume of the same provider as the database, and nobody gets a message when an
  alarm is raised.
- **Why:** storage at another provider and a webhook both need an account that belongs to the owner.
- **Effect:** losing the database would lose the reports since the last backup, so up to one day of them. Losing the whole
  Railway project would lose the backups too, and every report that nobody kept. Locks and anchors are on the chain and
  would be read again from there. The volume holds 5 GB: seven backups while a compressed one is smaller than about
  700 MB, then fewer. The daily test that restores a backup works up to a database of about 1.75 GB. Alarms are in the
  database and in the logs.
- **Remedy:** copy `/data/backups` of the service `ops` to another place now and then. Put `ALERT_WEBHOOK_URL` into
  `owner.env`, run `node scripts/railway.mjs variables production indexer reporter ops --from <the copy that is
  deployed>`, and deploy them again.

## Browsers

- **What:** the acceptance suites run in Chromium. Firefox and WebKit, the engine of Safari, are checked with
  `scripts/browsers.mjs`: every page and the main flows, on a computer, a phone and a tablet.
- **Effect:** each engine was only tested in its newest version, and on emulated phones. Edge has Chromium's engine and
  wasn't tested by itself. No real phone, wallet extension or screen reader was used.
- **Remedy:** try the site once on the phones and with the wallets that matter most.

## Domains

- **What:** the site and the API run under the free addresses of Vercel and Railway.
- **Why:** this build doesn't buy domains.
- **Effect:** share links keep working only as long as these addresses belong to the projects.
- **Remedy:** put `CUSTOM_DOMAIN` into `owner.env` and start the coding agent with `PROMPT.md` again. `docs/11` section 5
  describes what it does then.

## Legal pages

- **What:** `/terms` and `/privacy` are written in plain English and haven't been read by a lawyer.
- **Effect:** they describe the service correctly but may miss something a jurisdiction requires.
- **Remedy:** have both pages reviewed before promoting the site widely.

## Second engine

- **What:** the second engine is written in Rust. The two Rattle levels of `docs/05` don't exist.
- **Why:** building the Rattle compiler takes 32 GiB of memory and 12 cores. A Railway replica on this plan has 8 GiB and
  8 cores, and no other machine was available.
- **Effect:** two independent engines still have to agree on every report, and Uniswap's quoter is asked about every sale.
  Nothing is formally proved, and the site doesn't say that it is.
- **Remedy:** run `services/rattle-forge/forge.sh` on a Linux machine with 32 GiB and 12 cores. It builds Rattle's
  compiler, and that's as far as the script goes. Then `engine/rust` has to be built with this compiler, pass the
  comparison in `docs/05` section 8, be published as level `rattle-safe`, and be deployed with `reporter`. Nobody has
  done these steps yet, and the source may need changes for them. `docs/05` section 5 describes the proofs beyond that.
