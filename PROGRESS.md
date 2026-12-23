# Progress

Run 1. This file is enough for a new session to continue. Details per step are in `reports/run-1/`.

## Now

- **Step:** S8, the website
- **Done in this session, all pushed:** the repairs that came out of a first pass of S11 over all documents
  (`reports/run-1/trace/`) in the services, the jobs, the autopilot, the commands and the contracts. Each group had an
  author and a fresh reviewer, and was checked alone on the pushed version (D-95 to D-111)
- **Contracts:** `create` refuses a token that the contract already has too little of, and a release has to take tokens
  out of it (D-100). Before that, somebody could record locks that nobody had paid for, and other people's tokens would
  have paid them. The code ends with a hash of its source (D-101), and `contracts/code.json` has the hashes of the code
  that was tested. After the deployment nothing in `contracts/src` may change, not even a comment
- **At work in the background:** the workflow `website-findings` changes `apps/web` and
  `services/ops/src/acceptance/{web,content}` without committing. Each of its groups has an author and a fresh reviewer.
  If it was interrupted, `git status` shows what is there, and it has to be reviewed before it's committed
- **Next action:** integrate the website in small commits, add `covered` (does the lock contract have what its locks are
  owed?), run every suite on a temporary system, look at every picture, write `reports/run-1/S8.md`
- **Before S11 can pass:** `reports/run-1/S11.md` has to name what nobody independent has tried. Two of the three
  reviewers of the contracts (theft, and tokens that get trapped) were stopped by Anthropic's safeguards for cyber
  security before they could report, and they aren't started again in other words. The auditor and the judge finished
- **Held back:** deployments. In this session `railway up` and production deployments on Vercel need the owner's own word,
  so the deployed rehearsal is older than `main`, and the suites of `main` can't pass against it. Everything is checked on
  temporary systems instead (D-85). S9 to S12 need the deployments

## Steps

| Step                         | State       | Evidence                                       |
| ---------------------------- | ----------- | ---------------------------------------------- |
| S0 Foundation                | Passed      | `reports/run-1/S0.md`                          |
| S1 Workbench and chain facts | Passed      | `reports/run-1/S1.md`                          |
| S2 Engine                    | Passed      | `reports/run-1/S2.md`                          |
| S3 Contracts                 | Passed      | `reports/run-1/S3.md`                          |
| S4 Second engine             | Passed      | `reports/run-1/S4.md`, release `engine-v1.0.0` |
| S5 Data and indexer          | Passed      | `reports/run-1/S5.md`                          |
| S6 Reporter                  | Passed      | `reports/run-1/S6.md`                          |
| S7 API                       | Passed      | `reports/run-1/S7.md`                          |
| S8 Web                       | In progress |                                                |
| S9 to S13                    | Not started |                                                |

## Environment facts

| Item                 | Value                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub               | `quillexdev/kireal`, public. Commits use the GitHub noreply address                                                                                                                                                                                                                                                                                                                           |
| Railway              | Project `46142c2d-4c88-4e1d-ad3e-34aa581cfbe8`, region iad. Plan **Hobby**: 8 GB of memory per replica, 5 GB per volume, 10 volumes per project. The folder is linked to `production`, so always pass `--environment`                                                                                                                                                                         |
| Railway environments | production `9494a88f-15b7-4201-b30a-a4bc17346544`, rehearsal `ae91486c-2837-4fda-aecd-e0eebb42aaa1`, staging `03446bb1-8313-4ae3-8ac3-26cf1afefafa`                                                                                                                                                                                                                                           |
| Railway services     | Postgres `cc75d14c-3250-44c5-b482-5e643de65fb0`, api `976e08e3-786a-43b3-a9f2-ac658dec195a`, indexer `aecb95c6-0539-488b-9e1d-22bb74e7605f`, reporter `7b502775-29e8-4ce3-934e-f2f49154e1d0`, ops `df5b4c25-e7a1-459f-9637-dd5e59db0cf2`, workbench `5b6b7d82-a3de-4ab2-9faf-6d7cf2293df8`, rattle-forge `3177fe51-fc67-4a76-b962-72dfa5941a04`, chain `bf906ccc-bffc-4f90-b2eb-439967987038` |
| Deployed             | production: `api` (closed), `indexer`, `ops`, all older than S6. rehearsal: `api` and `ops` at `768829b`, `reporter` at `ebc9f3e`, `indexer` at `0d90694`, `chain`, and the website at `fc1d720`. staging: only Postgres                                                                                                                                                                      |
| Addresses            | <https://kireal-api.up.railway.app>, <https://kireal-api-staging.up.railway.app>, <https://kireal-api-rehearsal.up.railway.app>, <https://kireal-chain-rehearsal.up.railway.app>                                                                                                                                                                                                              |
| Vercel               | Team `quillexdev`, plan Pro, root `apps/web`, Node 24: kireal `prj_9FFzEk12tR6EhikpFkdlTlaCj6AN`, kireal-staging `prj_lQZkGJg1XSwHzmx4scGKpw1XztA1`, kireal-rehearsal `prj_Ht3mC8xM1Bk3l9XdfEA9Lb9hG8m8`. Production's address is `kireal-app.vercel.app`                                                                                                                                     |
| RPC 4663             | A `https://rpc.mainnet.chain.robinhood.com,https://robinhood.drpc.org`, B `https://robinhood-rpc.publicnode.com,https://robinhood.daybreak-rpc.network,https://robinhood.api.pocket.network`                                                                                                                                                                                                  |
| RPC 46630            | A `https://rpc.testnet.chain.robinhood.com,https://robinhood-testnet.drpc.org`, B `https://robinhood-sepolia-rpc.publicnode.com`                                                                                                                                                                                                                                                              |
| `owner.env`          | Not present, so there are no private RPC URLs, WalletConnect ID, domain, webhook or Rattle host                                                                                                                                                                                                                                                                                               |
| This computer        | Windows. No builds, tests or services run here                                                                                                                                                                                                                                                                                                                                                |

## How to run things

- Checks on the workbench, on the pushed commit: `node scripts/wb.mjs "<command>" "<command>"`. All commands run at the
  same time. `node scripts/wb.mjs fix` formats the pushed commit there and applies the difference here.
- S2: `pnpm exec vitest run packages/engine packages/cli`
- S3, first: `cd contracts && node script/collect-artifacts.mjs && forge build && node script/check-build.mjs && node script/parity-cases.mjs >/dev/null && forge fmt --check src test script && node script/check-coverage.mjs`
- S3, then at the same time: `forge test --threads 4 --match-contract "LocksInvariant"`, `forge test --no-match-contract "V[34]Parity|Invariant"`, `forge test --match-contract "V[34]Parity"`, `node contracts/script/mutate.mjs 3 1/3` (and 2/3, 3/3). Slither and coverage run in a copy of the folder, because they write to `out/`: `slither . --config-file slither.config.json` and `forge coverage`
- S4: `node scripts/engine-release.mjs` builds, checks and publishes. It needs a new version in `engine/rust/Cargo.toml`

- Deploying a service: commit and push, make a clean copy of that commit (`git worktree add --detach <folder> <commit>`,
  because the upload takes the whole folder, D-59), `node scripts/railway.mjs variables <env> <service...> --from <folder>`,
  then in that copy
  `railway up --project 46142c2d-4c88-4e1d-ad3e-34aa581cfbe8 --service <service> --environment <env> --detach`, then
  `node scripts/railway.mjs wait <env> <service...>`. The API goes first, because only it migrates the database
- Checks with changes that aren't committed: `node scripts/wb.mjs --dirty=<path,path> "<command>"`
- All of Kireal on the workbench, from the code of a checkout, with a chain and a database of its own (D-85):
  `node scripts/wb.mjs --timeout 600 "node scripts/system.mjs --out <name> 'ops acceptance reports locks' 'ops acceptance web:W5'"`,
  then `node scripts/wb.mjs get out/<name> <folder>` for the logs and pictures. Two of them can run at the same time
- Losing a database and bringing it back, on a temporary system: the comment at the top of `scripts/try-restore.mjs`
- The heaviest snapshot in the reporter's own container: `node scripts/heaviest.mjs <env>`. It uses a worker's file from
  here if one is given
- Deploying the website: `node scripts/vercel.mjs variables <env>`, then in the same clean copy
  `vercel deploy --prod --yes --project <kireal-rehearsal|kireal-staging|kireal> --scope quillexdev`
- Commands in `ops`: `node scripts/ops.mjs <env> <command> [args]`. The command goes on if the connection breaks
  (`--follow <run>` finds it again), its log is copied to `.run/ops/`, and pictures come with `--get <there> <here>`.
  `acceptance all` empties the rehearsal and goes through the whole launch, `acceptance web:W1,W5` runs single cases, and
  `acceptance faults` needs this script, because it changes and kills the reporter from outside.
  `infra-deploy` can run again at any time and only adds what is missing
- Mainnet trials without a database: `ops try-reports <file>`, started on the workbench. The file lists tokens and never
  goes into the repo

## Failed attempts

- `pnpm install --lockfile-only` rejected `viem` 2.58.15, `hono` 5.0.5 and `@hono/zod-openapi` 1.6.5, because they
  were less than three days old. Pinned the newest releases that pass the rule instead. See D-22.
- Creating Railway environments one after another fails. Only one new environment is allowed per 30 seconds.
- `railway ssh` needs port 22. It was blocked on this computer's network for about half an hour on 2026-12-22. Waiting
  helped.
- `forge script` ignores `ETH_RPC_URL`. The address comes from `foundry.toml` instead.
- Biome's suggestion to use `Math.min` breaks code that works with `bigint`. Those places compare by hand.
- Railway refused this computer's login for two minutes ("You do not have access to this resource"), probably because
  several commands renewed it at the same moment. Waiting helped.
- The workbench allows 1,000 threads in all. Several browsers and test runs at once end with `EAGAIN`, so test runs get
  `--maxWorkers=4`.
- Suites of a newer commit against the deployed rehearsal: they fail as soon as an answer of the API has a new field.
  Deploy first, or use a temporary system.
- On 2026-12-23 from 02:26 to 02:35 UTC Railway couldn't verify SSH keys, so nothing reached the workbench. Waiting helped.
- Trusting `V4Quoter` alone for hooked pools. It can be lied to for free, so every quote now needs a trial sale (D-40).

## Running cloud jobs

None. The workbench is awake in `rehearsal`. Stop it when it isn't needed for more than an hour.
