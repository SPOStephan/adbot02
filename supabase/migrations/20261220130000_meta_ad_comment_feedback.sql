-- Anzeigen-Kommentare: Rückmeldung von Meta je Plattform speichern.
--
-- Rein additiv auf 20261220090000_meta_ad_comments.sql: neue Spalten in
-- meta_ad_comment_sync_state für Ergebnis in Worten, Meta-Fehlercode/-Subcode
-- und ob Meta die Namen der Verfasser liefert. Keine Daten werden gelöscht,
-- kein Meta-Write-, Launch-, Kill-Switch- oder Organic-Pfad wird verändert.

begin;

alter table public.meta_ad_comment_sync_state
  add column if not exists facebook_result text,
  add column if not exists facebook_error_code integer,
  add column if not exists facebook_error_subcode integer,
  add column if not exists instagram_result text,
  add column if not exists instagram_error_code integer,
  add column if not exists instagram_error_subcode integer,
  add column if not exists author_names_visible boolean;

alter table public.meta_ad_comment_sync_state
  drop constraint if exists meta_ad_comment_sync_state_result_len;

alter table public.meta_ad_comment_sync_state
  add constraint meta_ad_comment_sync_state_result_len
    check (
      (facebook_result is null or char_length(facebook_result) <= 500)
      and (instagram_result is null or char_length(instagram_result) <= 500)
    );

commit;
