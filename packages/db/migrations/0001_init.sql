-- Everything below next_block is final. Rows at or above it come from blocks that the chain could still replace, so
-- the indexer reads them again on every round.
create table chain_cursors (
  stream text primary key,                 -- 'v4-pools', 'locks', 'reports'
  first_block bigint not null,
  next_block bigint not null,
  head_block bigint not null,
  updated_at timestamptz not null default now()
);

create table tokens (
  address text primary key,
  symbol text,
  name text,
  decimals integer,
  created_block bigint,
  first_seen timestamptz not null default now(),
  status text not null default 'ok' check (status in ('ok', 'not_erc20', 'bad_decimals'))
);
create index tokens_symbol on tokens (lower(symbol));

create table v4_pools (
  id text primary key,
  currency0 text not null,
  currency1 text not null,
  fee integer not null,
  tick_spacing integer not null,
  hooks text not null,
  swap_hook boolean not null,              -- the hook can change the result of a swap (docs/04 section 2)
  block_number bigint not null
);
create index v4_pools_currency0 on v4_pools (currency0);
create index v4_pools_currency1 on v4_pools (currency1);
create index v4_pools_block on v4_pools (block_number);

create table reports (
  hash text primary key,                   -- keccak256 of the result file
  token text not null,
  quote text not null check (quote in ('ETH', 'USDG')),
  block_number bigint not null,
  block_time bigint not null,
  snapshot_hash text not null,
  snapshot_gzip bytea not null,
  result_gzip bytea not null,
  raw_bytes integer not null,
  sellable numeric(78, 0) not null,
  face numeric(78, 0) not null,
  exit_full numeric(78, 0) not null,       -- best at 10000 bps
  exit_full_known boolean not null,        -- false when no route could be priced for the full supply
  chain_check text not null check (chain_check in ('match', 'differs', 'partial', 'unavailable')),
  checks jsonb not null,
  meta jsonb not null,                     -- skipped pools, sources, engine versions, timings
  created_at timestamptz not null default now()
);
create index reports_token on reports (token, quote, block_number desc);
create index reports_created on reports (created_at desc);

create table report_failures (
  id bigserial primary key,
  token text not null,
  quote text not null,
  code text not null,
  detail jsonb not null,
  at timestamptz not null default now()
);
create index report_failures_at on report_failures (at);

create table locks (
  id bigint primary key,
  token text not null,
  creator text not null,
  beneficiary text not null,
  pending_beneficiary text,
  total numeric(78, 0) not null,
  released numeric(78, 0) not null default 0,
  start_at bigint not null,
  cliff_at bigint not null,
  duration bigint not null,
  transferable boolean not null,
  created_tx text not null,
  created_block bigint not null,
  created_at timestamptz not null
);
create index locks_token on locks (token);
create index locks_beneficiary on locks (beneficiary);
create index locks_creator on locks (creator);
create index locks_block on locks (created_block);

create table lock_events (
  tx_hash text not null,
  log_index integer not null,
  lock_id bigint not null references locks on delete cascade,
  kind text not null check (kind in ('created', 'released', 'offered', 'transferred')),
  account text not null,                   -- the beneficiary, or the address that the lock was offered to
  amount numeric(78, 0),
  block_number bigint not null,
  block_time timestamptz not null,
  primary key (tx_hash, log_index)
);
create index lock_events_lock on lock_events (lock_id, block_number, log_index);
create index lock_events_block on lock_events (block_number);

create table anchors (
  tx_hash text not null,
  log_index integer not null,
  report_hash text not null,
  token text not null,
  by_address text not null,
  l2_block bigint not null,                -- given by the caller, not checked by the contract
  first boolean not null,
  block_number bigint not null,            -- the block of the transaction itself
  block_time timestamptz not null,
  primary key (tx_hash, log_index)
);
create index anchors_report on anchors (report_hash);
create index anchors_block on anchors (block_number);

create table contract_artifacts (
  name text not null,
  commit text not null,
  standard_json jsonb not null,
  abi jsonb not null,
  bytecode text not null,
  primary key (name, commit)
);

create table settings (                    -- site_open, locks_open, hidden_locks
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table launch_steps (
  id text primary key,
  state text not null,
  attempt integer not null default 0,
  detail jsonb not null default '{}',
  started_at timestamptz,
  finished_at timestamptz
);

create table ops_runs (
  id bigserial primary key,
  command text not null,
  commit text not null,
  passed boolean,
  summary jsonb not null default '{}',
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index ops_runs_started on ops_runs (started_at desc);

create table heartbeats (
  service text primary key,
  version text not null,
  detail jsonb not null,
  at timestamptz not null
);
