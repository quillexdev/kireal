# Progress

Run 1. This file is enough for a new session to continue. Details per step are in `reports/run-1/`.

## Now

- **Step:** S5, data and indexer
- **Next action:** `services/ops/scripts/create-wallets.mjs` (docs/10 section 6), then the `chain` service, `ops contracts-deploy` and `ops infra-deploy` in rehearsal, `packages/db` and the indexer

## Steps

| Step | State | Evidence |
|---|---|---|
| S0 Foundation | Passed | `reports/run-1/S0.md` |
| S1 Workbench and chain facts | Passed | `reports/run-1/S1.md` |
| S2 Engine | Passed | `reports/run-1/S2.md` |
| S3 Contracts | Passed | `reports/run-1/S3.md` |
| S4 Second engine | Passed | `reports/run-1/S4.md`, release `engine-v1.0.0` |
| S5 to S13 | Not started | |

## Environment facts

| Item | Value |
|---|---|
| GitHub | `quillexdev/kireal`, public. Commits use the GitHub noreply address |
| Railway | Project `46142c2d-4c88-4e1d-ad3e-34aa581cfbe8`, region iad. Plan **Hobby**: 8 GB of memory per replica, 5 GB per volume, 10 volumes per project. The folder is linked to `production`, so always pass `--environment` |
| Railway environments | production `9494a88f-15b7-4201-b30a-a4bc17346544`, rehearsal `ae91486c-2837-4fda-aecd-e0eebb42aaa1`, staging `03446bb1-8313-4ae3-8ac3-26cf1afefafa` |
| Railway services | Postgres `cc75d14c-3250-44c5-b482-5e643de65fb0`, api `976e08e3-786a-43b3-a9f2-ac658dec195a`, indexer `aecb95c6-0539-488b-9e1d-22bb74e7605f`, reporter `7b502775-29e8-4ce3-934e-f2f49154e1d0`, ops `df5b4c25-e7a1-459f-9637-dd5e59db0cf2`, workbench `5b6b7d82-a3de-4ab2-9faf-6d7cf2293df8`, rattle-forge `3177fe51-fc67-4a76-b962-72dfa5941a04`, chain (created, not deployed) |
| Vercel | Team `quillexdev`, plan Pro, root `apps/web`, Node 24: kireal `prj_9FFzEk12tR6EhikpFkdlTlaCj6AN`, kireal-staging `prj_lQZkGJg1XSwHzmx4scGKpw1XztA1`, kireal-rehearsal `prj_Ht3mC8xM1Bk3l9XdfEA9Lb9hG8m8` |
| RPC 4663 | A `https://rpc.mainnet.chain.robinhood.com,https://robinhood.drpc.org`, B `https://robinhood-rpc.publicnode.com,https://robinhood.daybreak-rpc.network,https://robinhood.api.pocket.network` |
| RPC 46630 | A `https://rpc.testnet.chain.robinhood.com,https://robinhood-testnet.drpc.org`, B `https://robinhood-sepolia-rpc.publicnode.com` |
| `owner.env` | Not present, so there are no private RPC URLs, WalletConnect ID, domain, webhook or Rattle host |
| This computer | Windows. No builds, tests or services run here |

## How to run things

- Checks on the workbench, on the pushed commit: `node scripts/wb.mjs "<command>" "<command>"`. All commands run at the
  same time. `node scripts/wb.mjs fix` formats the pushed commit there and applies the difference here.
- S2: `pnpm exec vitest run packages/engine packages/cli`
- S3, first: `cd contracts && node script/collect-artifacts.mjs && forge build && node script/check-build.mjs && node script/parity-cases.mjs >/dev/null && forge fmt --check src test script`
- S3, then at the same time: `forge test --threads 4 --match-contract "LocksInvariant"`, `forge test --no-match-contract "V[34]Parity|Invariant"`, `forge test --match-contract "V[34]Parity"`, `node contracts/script/mutate.mjs 3 1/3` (and 2/3, 3/3). Slither and coverage run in a copy of the folder, because they write to `out/`: `slither . --config-file slither.config.json` and `forge coverage`
- S4: `node scripts/engine-release.mjs` builds, checks and publishes. It needs a new version in `engine/rust/Cargo.toml`

## Failed attempts

- `pnpm install --lockfile-only` rejected `viem` 2.58.15, `hono` 5.0.5 and `@hono/zod-openapi` 1.6.5, because they
  were less than three days old. Pinned the newest releases that pass the rule instead. See D-22.
- Creating Railway environments one after another fails. Only one new environment is allowed per 30 seconds.
- Biome's suggestion to use `Math.min` breaks code that works with `bigint`. Those places compare by hand.

## Running cloud jobs

None. The workbench is awake in `rehearsal`. Stop it when it isn't needed for more than an hour.
