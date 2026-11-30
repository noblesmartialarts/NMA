-- Atomic "claim" for one-time portal notices (e.g. registration reminders).
-- Returns true only for the first caller; overlapping scheduled runs get false and skip.
create or replace function public.claim_portal_notice(fid text, k text, at text)
returns boolean language sql security definer set search_path = public as $$
  with u as (
    update portal_views
       set notified = coalesce(notified, '{}'::jsonb) || jsonb_build_object(k, at)
     where id::text = fid and not (coalesce(notified, '{}'::jsonb) ? k)
    returning 1
  ) select exists (select 1 from u);
$$;

create or replace function public.release_portal_notice(fid text, k text)
returns void language sql security definer set search_path = public as $$
  update portal_views set notified = notified - k where id::text = fid;
$$;

revoke all on function public.claim_portal_notice(text, text, text) from public, anon, authenticated;
revoke all on function public.release_portal_notice(text, text) from public, anon, authenticated;
