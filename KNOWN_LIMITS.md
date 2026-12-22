# Known limits

What doesn't work, or works with a restriction. Each entry says what it is, why, what it means and how to
remove it. The site doesn't promise anything listed here.

## Railway plan

- **What:** the Railway workspace is on the Hobby plan. The specification assumes Pro.
- **Why:** plans are the owner's choice, and this build doesn't change paid plans.
- **Effect:** a replica gets at most 8 GB of memory and a volume holds at most 5 GB. Services are sized to fit.
- **Remedy:** move the workspace to Pro, then raise the sizes in `docs/11` section 2.

## Legal pages

- **What:** `/terms` and `/privacy` are written in plain English and haven't been read by a lawyer.
- **Effect:** they describe the service correctly but may miss something a jurisdiction requires.
- **Remedy:** have both pages reviewed before promoting the site widely.

## Second engine

- **What:** the second engine is written in Rust. The two Rattle levels of `docs/05` don't exist.
- **Why:** building the Rattle compiler takes 32 GiB of memory and 12 cores. A Railway replica on this plan has 8 GiB and 8 cores, and no other machine was available.
- **Effect:** two independent engines and Uniswap's quoter still have to agree on every report. Nothing is formally proved, and the site doesn't say that it is.
- **Remedy:** set `RATTLE_SSH_TARGET` in `owner.env` to a Linux machine with 32 GiB and 12 cores, then run `services/rattle-forge/forge.sh` there.
