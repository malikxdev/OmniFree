-- v2.0.2: fallback profiles can carry a human-readable routing rule note.
-- Purely descriptive: the router never parses it.
alter table public.fallback_profiles add column if not exists match text;
