-- Run in Supabase SQL Editor as the database owner; also migrates the original
-- (id, published_at, manifest) launcher table. Decisions are made by the
-- Telegram bot's server, never by the launcher or its public API key.
begin;

create table if not exists public.community_packs (
  id text primary key default gen_random_uuid()::text,
  created_at timestamptz not null default now(),
  published_at timestamptz not null default now(),
  name text not null,
  author text not null,
  description text not null,
  mc_version text not null,
  loader text not null,
  cover_url text,
  manifest jsonb not null,
  review_data jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
);

alter table public.community_packs
  add column if not exists published_at timestamptz not null default now(),
  add column if not exists created_at timestamptz,
  add column if not exists name text,
  add column if not exists author text,
  add column if not exists description text,
  add column if not exists mc_version text,
  add column if not exists loader text,
  add column if not exists cover_url text,
  add column if not exists review_data jsonb not null default '{}'::jsonb,
  add column if not exists status text not null default 'pending';

-- Existing unmoderated publications enter the review queue, retaining their IDs.
update public.community_packs set
  created_at = coalesce(created_at, published_at),
  name = coalesce(name, manifest->>'name'),
  author = coalesce(author, manifest->>'author'),
  description = coalesce(description, manifest->>'description'),
  mc_version = coalesce(mc_version, manifest->>'mcVersion'),
  loader = coalesce(loader, manifest->>'loader'),
  cover_url = coalesce(cover_url, manifest->>'cover');

-- Public manifests contain installation data only. Sensitive submission details
-- live in a column that has no public SELECT grant, even after approval.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.community_public_manifest(input jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
  public_file jsonb;
  public_files jsonb := '[]'::jsonb;
  public_manifest jsonb;
  field_name text;
begin
  if jsonb_typeof(input) is distinct from 'object' or input->'format' is distinct from '1'::jsonb
      or jsonb_typeof(input->'files') is distinct from 'array' then
    raise exception 'Invalid community manifest format';
  end if;
  foreach field_name in array array['name','author','description','mcVersion','loader','loaderVersion'] loop
    if jsonb_typeof(input->field_name) is distinct from 'string' then
      raise exception 'Invalid community manifest field: %', field_name;
    end if;
  end loop;
  for item in select value from jsonb_array_elements(input->'files') loop
    if jsonb_typeof(item) is distinct from 'object'
        or jsonb_typeof(item->'type') is distinct from 'string'
        or jsonb_typeof(item->'projectId') is distinct from 'string'
        or jsonb_typeof(item->'versionId') is distinct from 'string'
        or (item->>'type') not in ('mod', 'resourcepack', 'shader')
        or (item->>'projectId') !~ '^[A-Za-z0-9_-]{1,100}$'
        or (item->>'versionId') !~ '^[A-Za-z0-9_-]{1,100}$'
        or (item ? 'enabled' and jsonb_typeof(item->'enabled') is distinct from 'boolean')
        or (item ? 'sha1' and (jsonb_typeof(item->'sha1') is distinct from 'string'
          or (item->>'sha1') !~* '^[a-f0-9]{40}$')) then
      raise exception 'Invalid community manifest content reference';
    end if;
    public_file := jsonb_build_object('type', item->'type', 'projectId', item->'projectId', 'versionId', item->'versionId');
    if item ? 'enabled' then public_file := public_file || jsonb_build_object('enabled', item->'enabled'); end if;
    if item ? 'sha1' then public_file := public_file || jsonb_build_object('sha1', item->'sha1'); end if;
    public_files := public_files || jsonb_build_array(public_file);
  end loop;
  public_manifest := jsonb_build_object(
    'format', 1, 'name', input->'name', 'author', input->'author', 'description', input->'description',
    'mcVersion', input->'mcVersion', 'loader', input->'loader', 'loaderVersion', input->'loaderVersion',
    'cover', null, 'files', public_files
  );
  -- An embedded image is public artwork; an archive or arbitrary remote URL is
  -- never allowed in the public cover field.
  if jsonb_typeof(input->'cover') = 'string'
      and (input->>'cover') ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$'
      and octet_length(input->>'cover') <= 699084 then
    public_manifest := public_manifest || jsonb_build_object('cover', input->'cover');
  end if;
  return public_manifest;
end;
$$;
revoke all on function private.community_public_manifest(jsonb) from public, anon, authenticated;

create or replace function private.separate_community_review_data()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  public_manifest jsonb;
begin
  if jsonb_typeof(new.review_data) is distinct from 'object' or octet_length(new.review_data::text) > 33554432 then
    raise exception 'Invalid private community review data';
  end if;
  public_manifest := private.community_public_manifest(new.manifest);
  if public_manifest is distinct from new.manifest then
    -- Retain the full original only for the bot/admin. This also protects
    -- submissions from older launchers with telemetry or ZIP links in manifest.
    new.review_data := jsonb_build_object('legacy_manifest', new.manifest) || new.review_data;
    if new.manifest ? 'telemetry' and not (new.review_data ? 'telemetry') then
      new.review_data := new.review_data || jsonb_build_object('telemetry', new.manifest->'telemetry');
    end if;
  end if;
  if new.cover_url is not null and to_jsonb(new.cover_url) is distinct from public_manifest->'cover' then
    new.review_data := jsonb_build_object('legacy_cover_url', new.cover_url) || new.review_data;
  end if;
  new.manifest := public_manifest;
  new.cover_url := public_manifest->>'cover';
  return new;
end;
$$;
revoke all on function private.separate_community_review_data() from public, anon, authenticated;
drop trigger if exists separate_community_review_data on public.community_packs;
create trigger separate_community_review_data before insert or update on public.community_packs
  for each row execute function private.separate_community_review_data();

-- Migrate legacy telemetry/archive extras before any public grants are restored.
-- The trigger preserves those values privately and normalizes public manifests.
update public.community_packs set manifest = manifest;

-- Replace the original SHA-256-only ID check, keeping historical IDs valid.
do $$
declare
  id_column smallint;
  constraint_name text;
begin
  select attnum into id_column from pg_attribute
    where attrelid = 'public.community_packs'::regclass and attname = 'id';
  for constraint_name in
    select conname from pg_constraint
    where conrelid = 'public.community_packs'::regclass and contype = 'c'
      and conkey = array[id_column]::smallint[]
  loop
    execute format('alter table public.community_packs drop constraint %I', constraint_name);
  end loop;
  if (select atttypid <> 'text'::regtype from pg_attribute
      where attrelid = 'public.community_packs'::regclass and attname = 'id') then
    alter table public.community_packs alter column id drop default;
    alter table public.community_packs alter column id type text using id::text;
  end if;
end;
$$;

alter table public.community_packs
  alter column id set default gen_random_uuid()::text,
  alter column created_at set default now(),
  alter column created_at set not null,
  alter column name set not null,
  alter column author set not null,
  alter column description set not null,
  alter column mc_version set not null,
  alter column loader set not null,
  alter column status set default 'pending',
  alter column status set not null,
  add constraint community_packs_id_check check (
    id ~ '^[0-9a-f]{64}$' or
    id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

alter table public.community_packs
  drop constraint if exists community_packs_status_check,
  drop constraint if exists community_packs_metadata_check,
  drop constraint if exists community_packs_manifest_check,
  drop constraint if exists community_packs_review_data_check;
alter table public.community_packs
  add constraint community_packs_status_check check (status in ('pending', 'approved', 'rejected')),
  add constraint community_packs_metadata_check check (
    length(btrim(name)) between 1 and 80 and length(btrim(author)) between 1 and 64
    and length(description) <= 2000 and length(mc_version) between 1 and 100
    and loader in ('vanilla', 'fabric', 'forge')
  ),
  add constraint community_packs_manifest_check check ((
    jsonb_typeof(manifest) = 'object'
    and manifest ?& array['format','name','author','description','mcVersion','loader','loaderVersion','files']
    and manifest->>'format' = '1'
    and jsonb_typeof(manifest->'files') = 'array'
    and octet_length(manifest::text) <= 33554432
    and manifest->>'name' = name and manifest->>'author' = author
    and manifest->>'description' = description and manifest->>'mcVersion' = mc_version
    and manifest->>'loader' = loader
    and (manifest->>'cover') is not distinct from cover_url
  ) is true),
  add constraint community_packs_review_data_check check (
    jsonb_typeof(review_data) = 'object' and octet_length(review_data::text) <= 33554432
  );

create index if not exists community_packs_status_recent
  on public.community_packs (status, created_at desc, id desc);
alter table public.community_packs enable row level security;

-- Clear table grants AND old column grants (the old schema granted
-- INSERT(id, manifest)); neither direct UPDATE nor DELETE is public.
revoke all on table public.community_packs from public, anon, authenticated;
do $$
declare
  columns_list text;
  policy_name text;
begin
  select string_agg(quote_ident(attname), ', ') into columns_list from pg_attribute
    where attrelid = 'public.community_packs'::regclass and attnum > 0 and not attisdropped;
  execute format('revoke all privileges (%s) on table public.community_packs from public, anon, authenticated', columns_list);
  for policy_name in select policyname from pg_policies
      where schemaname = 'public' and tablename = 'community_packs'
  loop
    execute format('drop policy %I on public.community_packs', policy_name);
  end loop;
end;
$$;
-- SELECT * is deliberately unavailable: clients must request named public
-- columns. Explicitly requesting review_data is denied by PostgreSQL as well.
grant select (id, created_at, published_at, name, author, description, mc_version, loader, cover_url, manifest, status)
  on table public.community_packs to anon, authenticated;
grant insert (name, author, description, mc_version, loader, cover_url, manifest, review_data, status)
  on public.community_packs to anon, authenticated;

-- The launcher can only read approved packs and submit pending packs.
create policy "Read approved packs" on public.community_packs
  for select to anon, authenticated using (status = 'approved');
create policy "Submit packs for review" on public.community_packs
  for insert to anon, authenticated with check (status = 'pending');

-- Disable the former client-facing RPC when upgrading an existing deployment.
-- Historical private configuration is left intact; it is no longer used.
drop function if exists public.moderate_pack(uuid, text, text);
drop function if exists public.moderate_pack(text, text, text);

-- Supabase service_role bypasses RLS. Keep its credential only on the bot's
-- server; never add it to the launcher environment or packaged configuration.
grant select, update (status) on table public.community_packs to service_role;

notify pgrst, 'reload schema';
commit;
