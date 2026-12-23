-- What a lock is like follows from its events. Somebody can offer the same lock a million times, so the other events are
-- found without going through all the offers.
create index lock_events_lasting on lock_events (lock_id, block_number, log_index) where kind <> 'offered';
