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
