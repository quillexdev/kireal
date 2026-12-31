-- The text of a message until the webhook has taken it. Whoever finds an old one here sends it again.
alter table alarm_messages add column unsent text;
