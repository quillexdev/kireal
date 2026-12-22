# Progress

Run 1. This file is enough for a new session to continue. Details per step are in `reports/run-1/`.

## Now

- **Step:** S0, foundation
- **Next action:** create the Railway project with three environments and Postgres, and three Vercel projects

## Environment facts

| Item          | Value                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------ |
| GitHub        | `quillexdev/kireal`, public. Commits use the GitHub noreply address                              |
| Railway       | Workspace plan is **Hobby**: 8 GB of memory per replica, 5 GB per volume, 10 volumes per project |
| Vercel        | Team `quillexdev`, plan Pro                                                                      |
| `owner.env`   | Not present, so there are no private RPC URLs, WalletConnect ID, domain, webhook or Rattle host  |
| This computer | Windows. No builds, tests or services run here                                                   |

## Steps

| Step      | State       | Evidence |
| --------- | ----------- | -------- |
| S0        | In progress |          |
| S1 to S13 | Not started |          |

## Failed attempts

- `pnpm install --lockfile-only` rejected `viem` 2.58.15, `hono` 5.0.5 and `@hono/zod-openapi` 1.6.5, because they
  were less than three days old. Pinned the newest releases that pass the rule instead. See `docs/16` section 4.

## Running cloud jobs

None.
