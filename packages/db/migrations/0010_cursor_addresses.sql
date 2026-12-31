-- The contract that the rows of a stream are about. If it's another one than the indexer reads now, none of them is true
-- any more. That happens if Kireal's contracts have to be deployed again, with a new wallet.
alter table chain_cursors add column address text;
