-- What a hook may do stands in its address, so this only repeated it, and by an older rule (docs/16, D-40). A later file
-- drops it, once no running version writes it any more.
alter table v4_pools alter column swap_hook set default false;

-- quoted: every pool has such a hook, so the engines had nothing to compute, and there was nothing to compare.
alter table reports drop constraint reports_chain_check_check;
alter table reports add constraint reports_chain_check_check
  check (chain_check in ('match', 'differs', 'partial', 'quoted', 'unavailable'));

-- What went wrong, how often, and when. All replicas of all services write here, and it outlives them.
create table alarms (
  name text primary key,
  level text not null check (level in ('critical', 'high', 'medium')),
  times integer not null,
  detail jsonb not null,                   -- what it said the last time
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now()
);
