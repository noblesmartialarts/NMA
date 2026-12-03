-- Security fixes from the Dec 3, 2026 bug check. Run once in the Supabase SQL editor (or via MCP apply_migration).
-- 1) The public "busy slots" view for private lessons only needs to be readable.
--    It is a simple view over private_lesson_bookings and runs with its owner's rights,
--    so write grants on it would let anyone with the public key change or delete bookings.
revoke insert, update, delete, truncate, references, trigger on public.private_lesson_bookings_public from anon, authenticated;
-- 2) Pin search_path on the two guard trigger functions.
alter function public.legal_documents_guard() set search_path = public, pg_temp;
alter function public.workshop_waivers_guard() set search_path = public, pg_temp;
