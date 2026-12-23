-- When somebody was last told about an alarm. `alarms` only knows when it was last raised, and that can be every minute.
-- `about` is what the alarm is about, such as a step or a job.
create table alarm_messages (
  name text not null,
  about text not null,
  sent_at timestamptz not null default now(),
  primary key (name, about)
);
