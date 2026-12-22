-- Lists of locks show the newest ones first. With the ID in the index, Postgres finds them without sorting, however
-- many locks there are. Whoever a lock has been offered to finds it among their own.
create index locks_token_newest on locks (token, id desc);
create index locks_beneficiary_newest on locks (beneficiary, id desc);
create index locks_creator_newest on locks (creator, id desc);
create index locks_pending_newest on locks (pending_beneficiary, id desc) where pending_beneficiary is not null;
drop index locks_token;
drop index locks_beneficiary;
drop index locks_creator;
