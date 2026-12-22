-- How far a running report has come, for the page that waits for it. The queue only knows that it runs.
create table report_stages (
  job_id uuid primary key,
  stage text not null check (stage in ('reading', 'computing', 'checking')),
  block_number bigint,
  at timestamptz not null default now()
);
create index on report_stages (at);
