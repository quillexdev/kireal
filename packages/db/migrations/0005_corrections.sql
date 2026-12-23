-- What turned out to be wrong with a report, for everybody who opens it (docs/13 section 6). The report's files and its
-- hash stay as they are.
alter table reports add column correction text;

-- No version writes this one any more (migration 4).
alter table v4_pools drop column swap_hook;

-- It never held anything. The contracts and their sources are part of the image of `ops` and stand on Sourcify.
drop table contract_artifacts;
