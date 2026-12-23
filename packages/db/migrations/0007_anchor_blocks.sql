-- Whoever anchors a report names its block, and the contract takes any number of 64 bits. A bigint ends at half of them,
-- so one such anchor would have stopped the index of all later ones.
alter table anchors alter column l2_block type numeric(20, 0);
