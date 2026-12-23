# Kireal

**See what a token can actually be sold for.**

Market cap assumes everyone sells at the last price. Kireal reads a token's Uniswap v3 and v4 pools on
Robinhood Chain at one block and works out what those pools would really pay.

- **Exact.** The engine uses the same integer math as Uniswap's contracts, including how each step rounds.
- **Checked.** Two engines have to agree on every report, and so do two data sources whenever both answer. Uniswap's
  own quoter is asked about the same sales.
- **Repeatable.** Every report comes with the inputs it was made from, so anyone can compute it again in a
  browser or on the command line.
- **Fixed.** A report's address is the hash of its content.

Kireal shows numbers. It doesn't rate tokens or tell anyone what to do with them.

The site's only address is **<https://kireal-app.vercel.app>**. It opens with the first release. Don't connect a wallet to
anything else that uses Kireal's name.

## How a report is made

1. Read every pool at one block, from two separate sources if both answer in time.
2. Set aside what can't be sold: burned tokens, tokens already in the pools, and locked tokens that haven't vested.
3. Sell eight sizes, from 0.1% to 100% of what's left, one price step at a time.
4. Ask Uniswap's quoter to price the same sales at the same block, and show whether the answers match.

If the two engines or the two sources disagree, nothing is published.

## What a report can't tell you

Kireal reads pools, not the token's own rules. A token can still tax, limit or block transfers. New buyers,
other exchanges and gas aren't included.

## Contracts

| Contract        | What it does                                                        |    Holds funds     | Owner |
| --------------- | ------------------------------------------------------------------- | :----------------: | ----- |
| `KirealMath`    | The engine's formulas, callable by anyone                           |         No         | None  |
| `KirealLocks`   | Holds tokens and releases them on a schedule that nobody can change | Yes, ERC-20 tokens | None  |
| `KirealReports` | Records when a report hash first appeared on chain                  |         No         | None  |

There is no upgrade, no pause and no emergency withdrawal.

[`deployments/environments.json`](deployments/environments.json) lists the addresses, those on Robinhood Chain under
`production`. They were fixed before the contracts existed. The site's page about its contracts shows whether they do.

## Repository

| Path              | Content                                                                 |
| ----------------- | ----------------------------------------------------------------------- |
| `packages/engine` | Formulas, snapshot and result files. Runs in the browser and in Node.js |
| `packages/chain`  | Pool readers, snapshot builder and the comparison with Uniswap's quoter |
| `packages/cli`    | `kireal report`, `recompute`, `check` and `math`                        |
| `packages/db`     | Database schema and migrations                                          |
| `services`        | API, indexer, reporter and operations                                   |
| `apps/web`        | The site                                                                |
| `contracts`       | Solidity sources and tests                                              |
| `engine`          | The second engine and the shared test vectors                           |
| `docs`            | The specification this project is built from, in Indonesian             |

[`PROGRESS.md`](PROGRESS.md) records the state of the build, and [`KNOWN_LIMITS.md`](KNOWN_LIMITS.md) lists
what doesn't work yet.

## Report a vulnerability

See [`SECURITY.md`](SECURITY.md).

## License

Kireal's own code is under the [MIT license](LICENSE). [`NOTICE`](NOTICE) lists the parts that come from others.

Kireal is an independent project. It isn't affiliated with Robinhood or Uniswap.
