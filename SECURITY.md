# Security policy

## Report a vulnerability

Please use GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose
**Report a vulnerability**. Don't open a public issue for a problem that could put someone's tokens at risk.

We aim to send a first answer within 72 hours.

## What to include

- The contract, service or page that is affected
- The steps, transaction or input that shows the problem
- What someone could gain or lose because of it

## Scope

- The contracts in `contracts/src`
- The engines in `packages/engine` and `engine`
- The API, the site and the services in this repository

A report whose numbers differ from Uniswap's contracts at the same block is in scope, even if the difference is
a single unit. Please include the report hash.

`KirealLocks` has no owner and can't be paused, so a problem in it can't be switched off. We would publish what
we know and link straight to the release function for every affected lock.

There is no paid reward program.
