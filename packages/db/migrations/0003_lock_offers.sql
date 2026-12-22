-- Whoever a lock has been offered to finds it among their own locks.
create index on locks (pending_beneficiary) where pending_beneficiary is not null;
