-- ============================================================================
-- ANDROS — ESQUEMA DE SUPABASE (PRIORIDAD 1A: LOGIN CON GOOGLE + NUBE)
--
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar TODO este archivo
-- → botón "Run". Se puede ejecutar varias veces sin romper nada.
--
-- Contiene:
--   1. profiles               → un perfil por usuario de Google
--   2. workspaces             → lienzos de cada usuario
--   3. workspace_nodes        → nodos del lienzo (archivo, cuaderno, cálculo)
--   4. workspace_connections  → cables entre nodos
--   5. Seguridad RLS: cada usuario solo ve y edita lo suyo (auth.uid())
--   6. Bucket de Storage `print-files` (privado) para archivos 3D y otros
--   7. Andros Arena: arena_posts + arena_submissions (con RLS)
--   8. Sala en vivo (Sprint 7): notas sobre Realtime y nodos efímeros
--   4b. (Sprint 7.6) @usuario, amistades y espacios compartidos
--       → profiles.username, friendships, workspace_members y la función
--         is_workspace_member() que usan las políticas RLS de la sección 5.
--   9. (Sprint 11) Vista Invitado: enlace público de solo lectura sin cuenta
--      → workspaces.public_share_token / public_share_enabled y la función
--        get_public_workspace(token) (SECURITY DEFINER, solo lectura).
--  10. (Sprint 12) Librería de fichas replicables
--      → profiles.form_library (JSONB) y el tipo de nodo "form-sheet-node".
--        Sin ejecutar esto, la librería sigue funcionando en localStorage.
--  11. (Sprint 13) Fichas de Fórmula LaTeX reactivas
--      → el tipo de nodo "formula-sheet-node" en el check de workspace_nodes.
--        La Vista Invitado ya recibe los cables (`connections`) para calcularlas.
--  12. (Sprint 16) Roles de acceso estilo Google Docs + comentarios
--      → workspace_members.role ('editor' | 'commenter' | 'viewer'),
--        get_workspace_role() / can_edit_workspace() / can_comment_workspace()
--        (SECURITY DEFINER) y la tabla workspace_comments con su RLS.
--        Dueño y Editor escriben nodos, cables y tinta; Comentarista y
--        Solo lectura únicamente leen (Comentarista además comenta).
--  17B. (Sprint 17B) Blindaje: salas Realtime solo para miembros (§8b),
--        funciones auxiliares sin acceso anónimo, Arena y comentarios con
--        autor tomado del perfil (triggers) y `public_share_token` visible
--        solo para el dueño (get/set_workspace_public_share, §9).
--  18. (Sprint 18) Entorno de Datos Común (CDE) centrado en las personas
--      → workspace_members.work_area + workspaces.work_areas / owner_work_area
--        (áreas de trabajo nominales del arranque en 3 pasos) y la tabla
--        workspace_chat_messages (chat del lienzo con @Área, @usuario y @IA)
--        con RLS y autor + área rellenados por trigger desde el perfil (§18).
--  21. (Sprint 21) Suscripciones Plan Básico / Andros Pro y límites reales
--      → user_subscriptions (RLS: solo lectura propia; escribe el webhook
--        firmado con service_role), user_plan(), workspace_live_cap() (3 / 6
--        personas en vivo según el plan del dueño) y el trigger
--        workspaces_enforce_plan_limit (máx. 2 espacios en Plan Básico).
--  24. (Bloque 3) Permisos por ficha: sus politicas y funciones SUSTITUYEN a
--        las de nodos, cables, comentarios, archivos y Vista Invitado de
--        §4b, §5, §9 y §12. Ejecuta siempre el archivo completo.
--  25. (Bloque 3) Actividad: space_visits y card_activity (disparador en
--        workspace_nodes, 30 dias, sin imagenes base64).
--  26. (Bloque 3) Mensajes programados: visible_at y next_scheduled_at().
--        Sustituye la politica de lectura y el disparador de autor de §18.
--  27. (Bloque 3) Formularios publicos: form_links (solo hash del token) y
--        form_submissions; read_form y submit_form solo para service_role.
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- Utilidad: mantener `updated_at` al día en cada UPDATE
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 1. PROFILES
-- ============================================================================
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text,
  full_name   text,
  avatar_url  text,
  -- Ajustes de comodidad (tema, cuadricula, cables...) sincronizados entre dispositivos.
  preferences jsonb not null default '{}'::jsonb,
  -- (Sprint 12) Librería personal de fichas: { version, templates[], deleted{} }.
  form_library jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Para bases de datos ya creadas: anade la columna si falta.
alter table public.profiles add column if not exists preferences jsonb not null default '{}'::jsonb;
alter table public.profiles add column if not exists form_library jsonb not null default '{}'::jsonb;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Crea (o actualiza) el perfil automáticamente cuando alguien entra con Google.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do update
    set email      = excluded.email,
        full_name  = excluded.full_name,
        avatar_url = excluded.avatar_url;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- 2. WORKSPACES
-- ============================================================================
create table if not exists public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null default 'workspace-delta-01',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists workspaces_owner_idx on public.workspaces (owner_id);

-- BLOQUE 2: trazos de tinta libre (Lápiz D) dibujados sobre el lienzo.
-- Lista JSON de trazos: [{ id, color, tip, width, pressure, points: [{x, y, p?}] }]
alter table public.workspaces
  add column if not exists canvas_strokes jsonb not null default '[]'::jsonb;

-- FASE 3: carpetas de proyectos. Cadena vacía = sin carpeta (raíz).
alter table public.workspaces
  add column if not exists folder text not null default '';

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 3. WORKSPACE_NODES
--    `id` es el identificador que genera la app (ej. "node-1731600000000").
--    `payload` guarda fileData / sketchNoteData / calcLatexData según `type`.
-- ============================================================================
create table if not exists public.workspace_nodes (
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  id             text not null,
  owner_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  type           text not null check (
                   type in (
                     'file-node', 'sketch-note-node', 'calc-latex-node',
                     'resource-link-node', 'code-lab-node', 'ai-chat-node',
                     'form-sheet-node', 'formula-sheet-node',
                     'budget-sheet-node', 'calendar-node'
                   )
                 ),
  title          text not null default '',
  code_tag       text not null default '',
  summary        text,
  action_label   text,
  metrics        jsonb,
  position_x     double precision not null default 0,
  position_y     double precision not null default 0,
  payload        jsonb not null default '{}'::jsonb,
  updated_label  text,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists workspace_nodes_owner_idx on public.workspace_nodes (owner_id);

drop trigger if exists workspace_nodes_set_updated_at on public.workspace_nodes;
create trigger workspace_nodes_set_updated_at
  before update on public.workspace_nodes
  for each row execute function public.set_updated_at();

-- SPRINT 7: el nodo "screen-share-node" (pantalla compartida) es EFÍMERO de
-- sesión: vive solo en memoria mientras dura la transmisión y NUNCA se guarda
-- aquí, por eso NO se añade al check (así no quedan pantallas muertas en el
-- lienzo al cerrar). Si algún cliente intentara guardarlo, el check lo rechaza.
-- SPRINT 13: se agregó "formula-sheet-node" (Ficha de Fórmula LaTeX reactiva).
-- Su `payload` guarda LaTeX, expresión, variables (alias, valor manual y enlace
-- a un campo de otra tarjeta). El resultado NO se guarda: se calcula en vivo.
-- SPRINT 12: se agregó "form-sheet-node" (Ficha estructurada con fotos). Sus
-- fotos viajan comprimidas (WebP/JPEG ≤ 1280 px) dentro de `payload`.
-- SPRINT 2: se agregó "ai-chat-node" (Conversación IA). Volver a ejecutar
-- este archivo actualiza el check sin tocar los datos existentes.
-- BLOQUE 3: se agregaron los nodos "resource-link-node" (Enlace / Fuente) y
-- "code-lab-node" (Código / Cálculo). En una base ya creada, `create table if
-- not exists` no actualiza el check existente, así que se reemplaza aparte.
alter table public.workspace_nodes drop constraint if exists workspace_nodes_type_check;
alter table public.workspace_nodes add constraint workspace_nodes_type_check
  check (
    type in (
      'file-node', 'sketch-note-node', 'calc-latex-node',
      'resource-link-node', 'code-lab-node', 'ai-chat-node',
      'form-sheet-node', 'formula-sheet-node',
      'budget-sheet-node', 'calendar-node'
    )
  );

-- ============================================================================
-- 4. WORKSPACE_CONNECTIONS
-- ============================================================================
create table if not exists public.workspace_connections (
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  id             text not null,
  owner_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  from_node_id   text not null,
  to_node_id     text not null,
  from_port      text not null check (from_port in ('top', 'right', 'bottom', 'left')),
  to_port        text not null check (to_port in ('top', 'right', 'bottom', 'left')),
  label          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (workspace_id, id),
  foreign key (workspace_id, from_node_id)
    references public.workspace_nodes (workspace_id, id) on delete cascade,
  foreign key (workspace_id, to_node_id)
    references public.workspace_nodes (workspace_id, id) on delete cascade
);

create index if not exists workspace_connections_owner_idx on public.workspace_connections (owner_id);

drop trigger if exists workspace_connections_set_updated_at on public.workspace_connections;
create trigger workspace_connections_set_updated_at
  before update on public.workspace_connections
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 4b. SPRINT 7.6 — @USUARIO, AMISTADES Y ESPACIOS COMPARTIDOS
--     Todo es idempotente: se puede ejecutar de nuevo sin perder datos.
-- ============================================================================

-- PROFILES: @usuario (minúsculas, 3–20 caracteres: a-z, 0-9 y _) y correo.
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists email text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_username_format') then
    alter table public.profiles
      add constraint profiles_username_format
      check (username is null or username ~ '^[a-z0-9_]{3,20}$');
  end if;
end;
$$;

create unique index if not exists profiles_username_key on public.profiles (username);
create index if not exists profiles_email_lower_idx on public.profiles (lower(email));

-- FRIENDSHIPS: una sola fila por pareja (sin importar quién la pidió).
create table if not exists public.friendships (
  id            uuid primary key default gen_random_uuid(),
  requester_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  addressee_id  uuid not null references auth.users (id) on delete cascade,
  status        text not null default 'pending'
                check (status in ('pending', 'accepted', 'rejected')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint friendships_not_self check (requester_id <> addressee_id)
);

create unique index if not exists friendships_pair_key
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index if not exists friendships_requester_idx on public.friendships (requester_id);
create index if not exists friendships_addressee_idx on public.friendships (addressee_id);

drop trigger if exists friendships_set_updated_at on public.friendships;
create trigger friendships_set_updated_at
  before update on public.friendships
  for each row execute function public.set_updated_at();

-- Nadie puede cambiar quién pidió ni a quién se le pidió la amistad.
create or replace function public.friendships_guard_update()
returns trigger
language plpgsql
as $$
begin
  if new.requester_id is distinct from old.requester_id
     or new.addressee_id is distinct from old.addressee_id then
    raise exception 'No se puede cambiar a los participantes de una amistad.';
  end if;
  return new;
end;
$$;

drop trigger if exists friendships_guard_update on public.friendships;
create trigger friendships_guard_update
  before update on public.friendships
  for each row execute function public.friendships_guard_update();

-- WORKSPACE_MEMBERS: personas añadidas a un espacio (el dueño es implícito,
-- nunca tiene fila aquí). (Sprint 16) Roles estilo Google Docs:
--   · editor     → lee y edita nodos, cables y tinta.
--   · commenter  → solo lee el lienzo, pero puede comentar.
--   · viewer     → solo lee el lienzo y los comentarios.
create table if not exists public.workspace_members (
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          text not null default 'editor' check (role in ('editor', 'commenter', 'viewer')),
  added_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index if not exists workspace_members_user_idx on public.workspace_members (user_id);

-- Bases ya creadas (Sprint 7.6 aceptaba 'owner' | 'editor'): se normaliza a los
-- 3 roles nuevos sin perder a nadie. Idempotente.
alter table public.workspace_members add column if not exists role text not null default 'editor';
alter table public.workspace_members drop constraint if exists workspace_members_role_check;
update public.workspace_members
  set role = 'editor'
  where role is null or role not in ('editor', 'commenter', 'viewer');
alter table public.workspace_members alter column role set default 'editor';
alter table public.workspace_members add constraint workspace_members_role_check
  check (role in ('editor', 'commenter', 'viewer'));

-- Al cambiar el rol de alguien solo puede cambiar `role` (nunca la persona ni
-- el espacio: así nadie convierte una fila en acceso para un desconocido).
create or replace function public.workspace_members_guard_update()
returns trigger
language plpgsql
as $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.user_id is distinct from old.user_id
     or new.added_by is distinct from old.added_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Solo se puede cambiar el rol o el área de trabajo de un miembro.';
  end if;
  return new;
end;
$$;

drop trigger if exists workspace_members_guard_update on public.workspace_members;
create trigger workspace_members_guard_update
  before update on public.workspace_members
  for each row execute function public.workspace_members_guard_update();

-- ----------------------------------------------------------------------------
-- Funciones auxiliares SECURITY DEFINER: consultan `workspaces` y
-- `workspace_members` SIN pasar por RLS, así las políticas no se llaman a sí
-- mismas (sin recursión infinita). Solo devuelven sí/no o datos básicos.
-- ----------------------------------------------------------------------------
create or replace function public.workspace_owner_id(ws_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select w.owner_id from public.workspaces w where w.id = ws_id;
$$;

create or replace function public.is_workspace_member(ws_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    exists (select 1 from public.workspaces w where w.id = ws_id and w.owner_id = auth.uid())
    or exists (
      select 1 from public.workspace_members m
      where m.workspace_id = ws_id and m.user_id = auth.uid()
    )
  );
$$;

-- (Sprint 16) Rol de la persona actual en un espacio:
--   'owner' | 'editor' | 'commenter' | 'viewer' | NULL (sin acceso).
create or replace function public.get_workspace_role(ws_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when auth.uid() is null then null
    when exists (select 1 from public.workspaces w where w.id = ws_id and w.owner_id = auth.uid())
      then 'owner'
    else (
      select m.role from public.workspace_members m
      where m.workspace_id = ws_id and m.user_id = auth.uid()
    )
  end;
$$;

-- Escribir nodos, cables y tinta: solo dueño y editores.
create or replace function public.can_edit_workspace(ws_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_workspace_role(ws_id) in ('owner', 'editor'), false);
$$;

-- Crear comentarios: dueño, editores y comentaristas (nunca «Solo lectura»).
create or replace function public.can_comment_workspace(ws_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_workspace_role(ws_id) in ('owner', 'editor', 'commenter'), false);
$$;

revoke all on function public.get_workspace_role(uuid) from public, anon;
revoke all on function public.can_edit_workspace(uuid) from public, anon;
revoke all on function public.can_comment_workspace(uuid) from public, anon;
grant execute on function public.get_workspace_role(uuid) to authenticated;
grant execute on function public.can_edit_workspace(uuid) to authenticated;
grant execute on function public.can_comment_workspace(uuid) to authenticated;

create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

-- Archivos del bucket: la 2.ª carpeta de la ruta es el id del espacio.
create or replace function public.can_read_workspace_file(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ws text := split_part(object_name, '/', 2);
begin
  if ws !~ '^[0-9a-fA-F-]{36}$' then
    return false;
  end if;
  return public.is_workspace_member(ws::uuid);
end;
$$;

-- (Sprint 17B) Las funciones auxiliares SECURITY DEFINER solo las ejecuta
-- quien tiene sesión (las políticas RLS las llaman como `authenticated`).
-- Ningún visitante anónimo puede usarlas para sondear espacios o amistades.
revoke execute on function public.workspace_owner_id(uuid) from public, anon;
revoke execute on function public.is_workspace_member(uuid) from public, anon;
revoke execute on function public.are_friends(uuid, uuid) from public, anon;
revoke execute on function public.can_read_workspace_file(text) from public, anon;
grant execute on function public.workspace_owner_id(uuid) to authenticated;
grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.are_friends(uuid, uuid) to authenticated;
grant execute on function public.can_read_workspace_file(text) to authenticated;

-- ¿Está libre este @usuario? (no revela nada más)
create or replace function public.username_available(candidate text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select candidate ~ '^[a-z0-9_]{3,20}$'
    and not exists (
      select 1 from public.profiles p
      where p.username = candidate and p.id is distinct from auth.uid()
    );
$$;

-- Búsqueda de perfiles: SOLO coincidencia exacta de @usuario o de correo.
-- Devuelve datos básicos (nunca el correo ni las preferencias) y como
-- máximo 5 filas: no sirve para listar correos de forma masiva.
create or replace function public.search_profiles(query text)
returns table (id uuid, username text, full_name text, avatar_url text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.username, p.full_name, p.avatar_url
  from public.profiles p
  where auth.uid() is not null
    and p.id <> auth.uid()
    and char_length(trim(query)) between 3 and 254
    and (
      (p.username is not null and p.username = lower(ltrim(trim(query), '@')))
      or (p.email is not null and lower(p.email) = lower(trim(query)))
    )
  limit 5;
$$;

-- Datos básicos de personas RELACIONADAS contigo (amistades o compañeros de
-- un espacio compartido). Un id cualquiera no devuelve nada.
create or replace function public.get_basic_profiles(ids uuid[])
returns table (id uuid, username text, full_name text, avatar_url text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.username, p.full_name, p.avatar_url
  from public.profiles p
  where auth.uid() is not null
    and p.id = any (ids)
    and (
      p.id = auth.uid()
      or exists (
        select 1 from public.friendships f
        where (f.requester_id = auth.uid() and f.addressee_id = p.id)
           or (f.addressee_id = auth.uid() and f.requester_id = p.id)
      )
      or exists (
        select 1
        from public.workspace_members m
        join public.workspaces w on w.id = m.workspace_id
        where (w.owner_id = auth.uid() and m.user_id = p.id)
           or (
             m.user_id = auth.uid()
             and (
               w.owner_id = p.id
               or exists (
                 select 1 from public.workspace_members m2
                 where m2.workspace_id = m.workspace_id and m2.user_id = p.id
               )
             )
           )
      )
    );
$$;

revoke all on function public.username_available(text) from public, anon;
revoke all on function public.search_profiles(text) from public, anon;
revoke all on function public.get_basic_profiles(uuid[]) from public, anon;
grant execute on function public.username_available(text) to authenticated;
grant execute on function public.search_profiles(text) to authenticated;
grant execute on function public.get_basic_profiles(uuid[]) to authenticated;

-- Un miembro puede editar el lienzo (nodos, cables y trazos de tinta en
-- `canvas_strokes`), pero solo el dueño renombra, mueve o cambia de dueño.
create or replace function public.workspaces_guard_shared_update()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  if new.owner_id is distinct from old.owner_id then
    raise exception 'No se puede cambiar el dueño de un espacio.';
  end if;
  if auth.uid() is distinct from old.owner_id
     and (new.name is distinct from old.name or new.folder is distinct from old.folder) then
    raise exception 'Solo el dueño puede renombrar o mover este espacio.';
  end if;
  -- (Sprint 18) Las áreas de trabajo nominales (§18) solo las cambia el dueño.
  -- Se leen vía to_jsonb para no fallar en bases aún sin esas columnas.
  if auth.uid() is distinct from old.owner_id
     and (to_jsonb(new) -> 'work_areas' is distinct from to_jsonb(old) -> 'work_areas'
          or to_jsonb(new) -> 'owner_work_area' is distinct from to_jsonb(old) -> 'owner_work_area') then
    raise exception 'Solo el dueño puede cambiar las áreas de trabajo del espacio.';
  end if;
  return new;
end;
$$;

drop trigger if exists workspaces_guard_shared_update on public.workspaces;
create trigger workspaces_guard_shared_update
  before update on public.workspaces
  for each row execute function public.workspaces_guard_shared_update();

-- ============================================================================
-- 5. SEGURIDAD (ROW LEVEL SECURITY)
--    · Perfiles: cada usuario lee y edita solo el suyo (la búsqueda de otros
--      va por las funciones search_profiles / get_basic_profiles).
--    · Espacios, nodos, cables y tinta: el dueño Y los miembros añadidos en
--      `workspace_members` (vía is_workspace_member, sin recursión).
-- ============================================================================
alter table public.profiles              enable row level security;
alter table public.workspaces            enable row level security;
alter table public.workspace_nodes       enable row level security;
alter table public.workspace_connections enable row level security;
alter table public.friendships           enable row level security;
alter table public.workspace_members     enable row level security;

-- PROFILES -------------------------------------------------------------------
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- WORKSPACES -----------------------------------------------------------------
-- Lectura y edición del lienzo: dueño o miembro. Crear y borrar: solo el dueño.
drop policy if exists "workspaces_select_own" on public.workspaces;
drop policy if exists "workspaces_select_member" on public.workspaces;
create policy "workspaces_select_member" on public.workspaces
  for select to authenticated
  using (owner_id = (select auth.uid()) or public.is_workspace_member(id));

drop policy if exists "workspaces_insert_own" on public.workspaces;
create policy "workspaces_insert_own" on public.workspaces
  for insert to authenticated with check (owner_id = (select auth.uid()));

drop policy if exists "workspaces_update_own" on public.workspaces;
drop policy if exists "workspaces_update_member" on public.workspaces;
-- (Sprint 16) Solo dueño y editores: la tinta (`canvas_strokes`) vive en esta
-- fila, así que Comentarista y Solo lectura tampoco pueden dibujar.
create policy "workspaces_update_member" on public.workspaces
  for update to authenticated
  using (public.can_edit_workspace(id))
  with check (public.can_edit_workspace(id));

drop policy if exists "workspaces_delete_own" on public.workspaces;
create policy "workspaces_delete_own" on public.workspaces
  for delete to authenticated using (owner_id = (select auth.uid()));

-- WORKSPACE_NODES ------------------------------------------------------------
-- `owner_id` de cada fila = dueño del ESPACIO (también cuando escribe un
-- miembro): el lienzo sigue siendo del dueño aunque otra persona lo edite.
-- (Sprint 16) Leer: cualquier miembro. Escribir: solo dueño y editores.
drop policy if exists "nodes_select_own" on public.workspace_nodes;
drop policy if exists "nodes_select_member" on public.workspace_nodes;
create policy "nodes_select_member" on public.workspace_nodes
  for select to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists "nodes_insert_own" on public.workspace_nodes;
drop policy if exists "nodes_insert_member" on public.workspace_nodes;
create policy "nodes_insert_member" on public.workspace_nodes
  for insert to authenticated
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
  );

drop policy if exists "nodes_update_own" on public.workspace_nodes;
drop policy if exists "nodes_update_member" on public.workspace_nodes;
create policy "nodes_update_member" on public.workspace_nodes
  for update to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
  );

drop policy if exists "nodes_delete_own" on public.workspace_nodes;
drop policy if exists "nodes_delete_member" on public.workspace_nodes;
create policy "nodes_delete_member" on public.workspace_nodes
  for delete to authenticated using (public.can_edit_workspace(workspace_id));

-- WORKSPACE_CONNECTIONS ------------------------------------------------------
drop policy if exists "connections_select_own" on public.workspace_connections;
drop policy if exists "connections_select_member" on public.workspace_connections;
create policy "connections_select_member" on public.workspace_connections
  for select to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists "connections_insert_own" on public.workspace_connections;
drop policy if exists "connections_insert_member" on public.workspace_connections;
create policy "connections_insert_member" on public.workspace_connections
  for insert to authenticated
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
  );

drop policy if exists "connections_update_own" on public.workspace_connections;
drop policy if exists "connections_update_member" on public.workspace_connections;
create policy "connections_update_member" on public.workspace_connections
  for update to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
  );

drop policy if exists "connections_delete_own" on public.workspace_connections;
drop policy if exists "connections_delete_member" on public.workspace_connections;
create policy "connections_delete_member" on public.workspace_connections
  for delete to authenticated using (public.can_edit_workspace(workspace_id));

-- FRIENDSHIPS ----------------------------------------------------------------
-- Solo las dos personas de la pareja leen, actualizan o borran la fila.
-- Quien pidió la amistad no puede aceptarla en nombre de la otra persona.
drop policy if exists "friendships_select_pair" on public.friendships;
create policy "friendships_select_pair" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

drop policy if exists "friendships_insert_requester" on public.friendships;
create policy "friendships_insert_requester" on public.friendships
  for insert to authenticated
  with check (requester_id = (select auth.uid()) and status = 'pending');

drop policy if exists "friendships_update_pair" on public.friendships;
create policy "friendships_update_pair" on public.friendships
  for update to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id))
  with check (
    (select auth.uid()) in (requester_id, addressee_id)
    and (addressee_id = (select auth.uid()) or status = 'pending')
  );

drop policy if exists "friendships_delete_pair" on public.friendships;
create policy "friendships_delete_pair" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

-- WORKSPACE_MEMBERS ----------------------------------------------------------
-- Ven la lista el dueño y los miembros. Solo el dueño añade (y solo a
-- amistades aceptadas); el dueño quita a cualquiera y cada miembro puede salir.
drop policy if exists "workspace_members_select" on public.workspace_members;
create policy "workspace_members_select" on public.workspace_members
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_workspace_member(workspace_id));

drop policy if exists "workspace_members_insert_owner" on public.workspace_members;
create policy "workspace_members_insert_owner" on public.workspace_members
  for insert to authenticated
  with check (
    public.workspace_owner_id(workspace_id) = (select auth.uid())
    and user_id <> (select auth.uid())
    and role in ('editor', 'commenter', 'viewer')
    and added_by = (select auth.uid())
    and public.are_friends((select auth.uid()), user_id)
  );

-- (Sprint 16) Solo el dueño cambia el rol de un miembro (el disparador
-- workspace_members_guard_update impide tocar cualquier otra columna).
drop policy if exists "workspace_members_update_owner" on public.workspace_members;
create policy "workspace_members_update_owner" on public.workspace_members
  for update to authenticated
  using (public.workspace_owner_id(workspace_id) = (select auth.uid()))
  with check (
    public.workspace_owner_id(workspace_id) = (select auth.uid())
    and role in ('editor', 'commenter', 'viewer')
  );

drop policy if exists "workspace_members_delete" on public.workspace_members;
create policy "workspace_members_delete" on public.workspace_members
  for delete to authenticated
  using (
    public.workspace_owner_id(workspace_id) = (select auth.uid())
    or user_id = (select auth.uid())
  );

-- ============================================================================
-- 6. STORAGE: bucket privado `print-files`
--    Ruta de cada archivo: <id del usuario>/<id del workspace>/<id del nodo>/<archivo>
--    La primera carpeta DEBE ser el id del usuario: así nadie puede leer
--    ni pisar archivos ajenos.
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('print-files', 'print-files', false)
on conflict (id) do nothing;

drop policy if exists "print_files_select_own" on storage.objects;
create policy "print_files_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'print-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Miembros de un espacio compartido: pueden LEER (descargar) los archivos de
-- ese espacio aunque los haya subido otra persona. Cada quien sigue subiendo,
-- cambiando y borrando solo en su propia carpeta.
drop policy if exists "print_files_select_member" on storage.objects;
create policy "print_files_select_member" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'print-files'
    and public.can_read_workspace_file(name)
  );

drop policy if exists "print_files_insert_own" on storage.objects;
create policy "print_files_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'print-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "print_files_update_own" on storage.objects;
create policy "print_files_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'print-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'print-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "print_files_delete_own" on storage.objects;
create policy "print_files_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'print-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ============================================================================
-- 7. ANDROS ARENA (Sprint 3): publicaciones con etiquetas IA y postulaciones
--    con un espacio de trabajo como portafolio.
--    · arena_posts       → retos, actividades, prácticas y empleos
--    · arena_submissions → soluciones / postulaciones (instantánea del lienzo)
--    Si estas tablas no existen, la app funciona en modo local (localStorage).
--    (Las tablas antiguas de supabase/arena.sql no se tocan.)
-- ============================================================================
create table if not exists public.arena_posts (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  type               text not null check (type in ('job', 'internship', 'activity', 'challenge')),
  title              text not null check (char_length(title) between 4 and 140),
  organization       text not null check (char_length(organization) between 2 and 100),
  description        text not null check (char_length(description) between 20 and 4000),
  stipend            text check (char_length(stipend) <= 80),
  location           text check (char_length(location) <= 80),
  -- { "type": "...", "discipline": [...], "level": [...], "skills": [...] }
  tags               jsonb not null default '{}'::jsonb,
  -- { "status": "...", "qualityScore": n, "issues": [...], "suggestions": [...] }
  moderation         jsonb not null default '{}'::jsonb,
  moderation_status  text not null default 'approved'
                     check (moderation_status in ('approved', 'needs_review', 'rejected')),
  ai_engine          text not null default 'keywords' check (ai_engine in ('gemini', 'keywords')),
  author_name        text check (char_length(author_name) <= 120),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists arena_posts_created_idx on public.arena_posts (created_at desc);
create index if not exists arena_posts_type_idx on public.arena_posts (type);
create index if not exists arena_posts_tags_idx on public.arena_posts using gin (tags jsonb_path_ops);

drop trigger if exists arena_posts_set_updated_at on public.arena_posts;
create trigger arena_posts_set_updated_at
  before update on public.arena_posts
  for each row execute function public.set_updated_at();

create table if not exists public.arena_submissions (
  id              uuid primary key default gen_random_uuid(),
  post_id         uuid not null references public.arena_posts (id) on delete cascade,
  applicant_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  workspace_id    uuid references public.workspaces (id) on delete set null,
  note            text check (char_length(note) <= 1500),
  applicant_name  text check (char_length(applicant_name) <= 120),
  -- Instantánea del lienzo: nº de nodos, insignias 3D/CodeLab/IA y mini-mapa.
  snapshot        jsonb not null default '{}'::jsonb,
  -- El postulante decide si su solución aparece en la galería pública.
  is_public       boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (post_id, applicant_id)
);

create index if not exists arena_submissions_post_idx on public.arena_submissions (post_id);

alter table public.arena_posts enable row level security;
alter table public.arena_submissions enable row level security;

-- Publicaciones: cualquiera ve las no rechazadas; el autor ve también las suyas.
drop policy if exists "arena_posts_select" on public.arena_posts;
create policy "arena_posts_select" on public.arena_posts
  for select to anon, authenticated
  using (moderation_status <> 'rejected' or owner_id = (select auth.uid()));

-- Solo usuarios con sesión publican, siempre como ellos mismos y nunca algo rechazado.
drop policy if exists "arena_posts_insert_own" on public.arena_posts;
create policy "arena_posts_insert_own" on public.arena_posts
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and moderation_status <> 'rejected');

drop policy if exists "arena_posts_update_own" on public.arena_posts;
create policy "arena_posts_update_own" on public.arena_posts
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and moderation_status <> 'rejected');

drop policy if exists "arena_posts_delete_own" on public.arena_posts;
create policy "arena_posts_delete_own" on public.arena_posts
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- (Sprint 17B) Nombre visible de una persona según SU perfil (nunca el que
-- mande el navegador): nombre completo o, si no tiene, su @usuario.
create or replace function public.profile_display_name(uid uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select left(coalesce(nullif(btrim(p.full_name), ''), '@' || nullif(btrim(p.username), '')), 120)
  from public.profiles p
  where p.id = uid;
$$;

revoke execute on function public.profile_display_name(uuid) from public, anon;
grant execute on function public.profile_display_name(uuid) to authenticated;

-- (Sprint 17B) Lo que publica el NAVEGADOR nunca llega aprobado ni firmado
-- con otro nombre: entra «en revisión», con el motor «keywords» y con el
-- nombre de autor de su propio perfil. El SQL Editor / service role (sin
-- auth.uid()) puede seguir moderando.
create or replace function public.arena_posts_guard_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  new.owner_id := auth.uid();
  new.moderation_status := 'needs_review';
  new.ai_engine := 'keywords';
  if jsonb_typeof(new.moderation) = 'object' then
    new.moderation := jsonb_set(new.moderation, '{status}', '"needs_review"'::jsonb);
  else
    new.moderation := jsonb_build_object('status', 'needs_review');
  end if;
  new.author_name := public.profile_display_name(auth.uid());
  return new;
end;
$$;

drop trigger if exists arena_posts_guard_insert on public.arena_posts;
create trigger arena_posts_guard_insert
  before insert on public.arena_posts
  for each row execute function public.arena_posts_guard_insert();

-- Al editar desde el navegador no se puede auto-aprobar ni cambiar el autor.
create or replace function public.arena_posts_guard_update()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     or new.moderation_status is distinct from old.moderation_status
     or new.moderation is distinct from old.moderation
     or new.ai_engine is distinct from old.ai_engine
     or new.author_name is distinct from old.author_name then
    raise exception 'La moderación y el autor de una publicación no se pueden cambiar desde la app.';
  end if;
  return new;
end;
$$;

drop trigger if exists arena_posts_guard_update on public.arena_posts;
create trigger arena_posts_guard_update
  before update on public.arena_posts
  for each row execute function public.arena_posts_guard_update();

-- Postulaciones: públicas si el postulante lo eligió; si no, solo el
-- postulante y quien publicó la oferta.
drop policy if exists "arena_submissions_select" on public.arena_submissions;
create policy "arena_submissions_select" on public.arena_submissions
  for select to anon, authenticated
  using (
    is_public
    or applicant_id = (select auth.uid())
    or exists (
      select 1 from public.arena_posts p
      where p.id = post_id and p.owner_id = (select auth.uid())
    )
  );

-- Solo se puede adjuntar un espacio propio.
drop policy if exists "arena_submissions_insert_own" on public.arena_submissions;
create policy "arena_submissions_insert_own" on public.arena_submissions
  for insert to authenticated
  with check (
    applicant_id = (select auth.uid())
    and (
      workspace_id is null
      or exists (
        select 1 from public.workspaces w
        where w.id = workspace_id and w.owner_id = (select auth.uid())
      )
    )
  );

drop policy if exists "arena_submissions_delete_own" on public.arena_submissions;
create policy "arena_submissions_delete_own" on public.arena_submissions
  for delete to authenticated
  using (applicant_id = (select auth.uid()));

-- ============================================================================
-- 8. SALA EN VIVO (Sprint 7): voz, pantalla compartida y edición conjunta
--    No necesita tablas nuevas: usa Supabase Realtime (Presence + Broadcast)
--    en el canal `andros-collab:<sala>` y WebRTC directo entre navegadores
--    (STUN público stun:stun.l.google.com:19302) → $0 USD para 2–6 personas.
--
--    · Sala de carpeta: f-<id del dueño>-<hash de la carpeta>
--    · Sala de espacio suelto: w-<id del workspace>
--    · Nada de la sala se guarda: presencia, cursores, audio y pantallas son
--      efímeros. (Sprint 17B) Cada persona con permiso (dueño o editor)
--      guarda SOLO sus propios cambios con su RLS; lo recibido no se guarda.
--
--    Requisito: Realtime activo en el proyecto (Project Settings → Realtime).
--    Los canales son privados: necesitan las políticas de la sección 8b.
--
--    SPRINT 7.5/7.6 — canal de voz persistente (estilo Discord):
--    · Al abrir un espacio, la app entra en PRESENCIA PASIVA del canal
--      ({ inCall: false }) sin pedir micrófono ni abrir WebRTC: así ves quién
--      está en voz antes de entrar.
--    · «Unirse a voz» cambia la presencia a { inCall: true } y solo entonces
--      se pide el micrófono y se conecta con quien ya está en la llamada.
--    · La cámara viaja por WebRTC igual que el audio (nunca por Supabase).
--    · Un espacio compartido (workspace_members) usa la sala de la carpeta
--      de su dueño, así dueño y miembros coinciden en el mismo canal.
-- ============================================================================

-- ============================================================================
-- 8b. REALTIME PRIVADO (Sprint 8 → 17B): salas SOLO para miembros
--     La app abre los canales SIEMPRE con `config: { private: true }` y ya no
--     vuelve a un canal público si estas políticas faltan (Sprint 17B).
--     El tema de cada canal lleva el espacio o el dueño de la carpeta:
--       · andros-collab:w-<workspaceId>          → sala de un espacio suelto
--       · andros-collab:f-<ownerId>-<hash>       → sala de una carpeta
--     Reglas:
--       · Leer (SELECT): sala de espacio → is_workspace_member(ws_id).
--                        sala de carpeta → dueño o miembro de al menos un
--                        espacio de ese dueño.
--       · Emitir (INSERT): cambios de lienzo (node:*, edge:*, alert:*) →
--         can_edit_workspace(ws_id); avisos de comentarios (comment:*) →
--         cualquier miembro (Comentarista incluido: solo piden «vuelve a
--         leer»); access:changed → solo el dueño; presencia, cursores, voz y
--         pantalla → cualquier miembro.
--     Nota: Realtime evalúa estas políticas al ENTRAR al canal (con `event`
--     vacío) y guarda el resultado mientras dura la conexión, así que en la
--     práctica entra cualquier miembro y la regla por evento es una defensa
--     extra. Por eso la app, además, aplica en memoria solo los cambios de
--     quien tiene permiso de edición VERIFICADO en la base y NUNCA guarda en la
--     nube lo que llega por la sala (cada quien guarda lo suyo con su RLS).
--     Idempotente: se puede ejecutar varias veces.
-- ============================================================================

-- Espacio de una sala `andros-collab:w-<uuid>` (NULL si el tema no es de espacio).
create or replace function public.collab_topic_workspace_id(topic text)
returns uuid
language sql
immutable
as $$
  select case
    when topic ~ '^andros-collab:w-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      then substring(topic from 17)::uuid
  end;
$$;

-- Dueño de una sala `andros-collab:f-<uuid>-<hash>` (NULL si no es de carpeta).
create or replace function public.collab_topic_owner_id(topic text)
returns uuid
language sql
immutable
as $$
  select case
    when topic ~ '^andros-collab:f-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}-[0-9a-z]{1,16}$'
      then substring(topic from 17 for 36)::uuid
  end;
$$;

-- ¿Eres el dueño o miembro de al menos un espacio de `owner`?
create or replace function public.can_join_collab_folder(owner uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and owner is not null and (
    owner = auth.uid()
    or exists (
      select 1
      from public.workspace_members m
      join public.workspaces w on w.id = m.workspace_id
      where w.owner_id = owner and m.user_id = auth.uid()
    )
  );
$$;

-- Decide si quien llama puede leer (`for_write` = false) o emitir el evento
-- `event` (true) en el canal `topic`.
create or replace function public.can_use_collab_topic(topic text, for_write boolean, event text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ws uuid := public.collab_topic_workspace_id(topic);
  owner uuid := public.collab_topic_owner_id(topic);
begin
  if auth.uid() is null then
    return false;
  end if;
  if ws is not null then
    if not public.is_workspace_member(ws) then
      return false;
    end if;
    if not for_write then
      return true;
    end if;
    if event in ('node:upsert', 'node:delete', 'edge:upsert', 'edge:delete', 'alert:upsert', 'alert:resolve') then
      return public.can_edit_workspace(ws);
    end if;
    if event in ('access:changed', 'cde:changed') then
      return public.workspace_owner_id(ws) = auth.uid();
    end if;
    -- (Sprint 18) Aviso «hay mensajes nuevos en el chat»: solo quien puede escribir.
    if event = 'chat:new' then
      return public.can_comment_workspace(ws);
    end if;
    -- comment:* (solo avisos), presencia, cursores, voz, pantalla o entrada al canal.
    return true;
  end if;
  if owner is not null then
    return public.can_join_collab_folder(owner);
  end if;
  return false;
end;
$$;

revoke execute on function public.can_join_collab_folder(uuid) from public, anon;
revoke execute on function public.can_use_collab_topic(text, boolean, text) from public, anon;
grant execute on function public.can_join_collab_folder(uuid) to authenticated;
grant execute on function public.can_use_collab_topic(text, boolean, text) to authenticated;

drop policy if exists "andros_collab_receive" on realtime.messages;
create policy "andros_collab_receive"
  on realtime.messages
  for select
  to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.can_use_collab_topic((select realtime.topic()), false, null)
  );

drop policy if exists "andros_collab_send" on realtime.messages;
create policy "andros_collab_send"
  on realtime.messages
  for insert
  to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.can_use_collab_topic((select realtime.topic()), true, realtime.messages.event)
  );

-- ============================================================================
-- 9. VISTA INVITADO (Sprint 11): enlace público de SOLO LECTURA, sin cuenta
--    · El dueño lo activa o desactiva desde «Compartir espacio». Desactivarlo
--      lo apaga al instante; «Generar enlace nuevo» cambia el token y el
--      enlace anterior deja de funcionar para siempre.
--    · `public_share_token`: 32 caracteres aleatorios (base64url, 192 bits)
--      generados con crypto.getRandomValues en el navegador del dueño.
--    · Nadie lee las tablas de forma anónima: la ÚNICA puerta es la función
--      get_public_workspace(token) (SECURITY DEFINER, solo SELECT), que
--      devuelve el nombre del espacio, sus nodos y sus cables. Nunca devuelve
--      correos, perfiles, ids de usuario, rutas de archivos, el historial de
--      los chats IA ni datos de otros espacios.
--    Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
alter table public.workspaces
  add column if not exists public_share_token text unique;

alter table public.workspaces
  add column if not exists public_share_enabled boolean not null default false;

alter table public.workspaces drop constraint if exists workspaces_public_share_token_format;
alter table public.workspaces add constraint workspaces_public_share_token_format
  check (public_share_token is null or public_share_token ~ '^[A-Za-z0-9_-]{24,64}$');

-- Solo el DUEÑO activa, desactiva o cambia el enlace público (los miembros no).
create or replace function public.workspaces_guard_public_share()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  if (new.public_share_token is distinct from old.public_share_token
      or new.public_share_enabled is distinct from old.public_share_enabled)
     and auth.uid() is distinct from old.owner_id then
    raise exception 'Solo el dueño puede cambiar el enlace público de este espacio.';
  end if;
  if new.public_share_enabled and new.public_share_token is null then
    raise exception 'Un enlace público activo necesita un token.';
  end if;
  return new;
end;
$$;

drop trigger if exists workspaces_guard_public_share on public.workspaces;
create trigger workspaces_guard_public_share
  before update on public.workspaces
  for each row execute function public.workspaces_guard_public_share();

-- Lectura pública del tablero (anon y authenticated), solo si el token
-- coincide y el enlace está activo. Devuelve NULL en cualquier otro caso.
create or replace function public.get_public_workspace(share_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'name', w.name,
    'updatedAt', w.updated_at,
    'nodes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', n.id,
          'type', n.type,
          'title', n.title,
          'codeTag', n.code_tag,
          'summary', n.summary,
          'x', n.position_x,
          'y', n.position_y,
          'payload', case n.type
            -- Archivos: solo nombre, tipo y medidas (nunca la ruta del bucket).
            when 'file-node' then
              n.payload - 'storagePath' - 'downloadUrl' - 'errorMessage' - 'checksum'
            -- Chats IA: solo el resumen visible, nunca la conversación.
            when 'ai-chat-node' then
              jsonb_build_object('summary', n.payload -> 'summary')
            else n.payload
          end
        )
        order by n.sort_order desc
      )
      from public.workspace_nodes n
      where n.workspace_id = w.id
    ), '[]'::jsonb),
    'connections', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', c.id, 'from', c.from_node_id, 'to', c.to_node_id, 'label', c.label)
      )
      from public.workspace_connections c
      where c.workspace_id = w.id
    ), '[]'::jsonb)
  )
  from public.workspaces w
  where share_token ~ '^[A-Za-z0-9_-]{24,64}$'
    and w.public_share_enabled
    and w.public_share_token = share_token
  limit 1;
$$;

revoke all on function public.get_public_workspace(text) from public;
grant execute on function public.get_public_workspace(text) to anon, authenticated;

-- (Sprint 17B) El token del enlace público es SOLO del dueño. Los miembros
-- del espacio pueden leer su fila (`workspaces_select_member`), así que la
-- columna `public_share_token` se oculta con privilegios por columna y el
-- dueño la lee o la cambia únicamente con las dos funciones de abajo.
-- IMPORTANTE: si en el futuro se añade una columna a `workspaces` que la app
-- deba leer, agrégala también a este GRANT (las de áreas tienen el suyo en §18).
revoke select on public.workspaces from anon, authenticated;
grant select (
  id, owner_id, name, created_at, updated_at, canvas_strokes, folder, public_share_enabled
) on public.workspaces to authenticated;

-- Estado del enlace público de UN espacio propio: { enabled, token } o NULL.
create or replace function public.get_workspace_public_share(ws_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('enabled', w.public_share_enabled, 'token', w.public_share_token)
  from public.workspaces w
  where w.id = ws_id and auth.uid() is not null and w.owner_id = auth.uid();
$$;

-- Activa, desactiva o renueva el enlace. Solo el dueño (NULL si no lo es).
create or replace function public.set_workspace_public_share(ws_id uuid, share_enabled boolean, share_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if auth.uid() is null then
    return null;
  end if;
  if share_token is not null and share_token !~ '^[A-Za-z0-9_-]{24,64}$' then
    raise exception 'El token del enlace público no tiene un formato válido.';
  end if;
  update public.workspaces w
     set public_share_enabled = share_enabled,
         public_share_token = share_token
   where w.id = ws_id and w.owner_id = auth.uid()
  returning jsonb_build_object('enabled', w.public_share_enabled, 'token', w.public_share_token)
    into result;
  return result;
end;
$$;

revoke execute on function public.get_workspace_public_share(uuid) from public, anon;
revoke execute on function public.set_workspace_public_share(uuid, boolean, text) from public, anon;
grant execute on function public.get_workspace_public_share(uuid) to authenticated;
grant execute on function public.set_workspace_public_share(uuid, boolean, text) to authenticated;

-- ============================================================================
-- 12. COMENTARIOS DEL TABLERO (Sprint 16): roles estilo Google Docs
--     · Dueño, Editor y Comentarista leen y crean comentarios.
--     · Solo lectura (viewer) únicamente los lee.
--     · Dueño, Editor y el propio autor marcan como resuelto o borran.
--     · `node_id` NULL = comentario general; con valor = anclado a una tarjeta
--       (sin FK: si la tarjeta se borra, el hilo sigue visible como «tarjeta
--       eliminada» hasta que alguien lo resuelva o lo borre).
--     · En vivo: la app avisa a la sala con Broadcast (`comment:upsert`,
--       `comment:resolve`, `comment:delete`); esta tabla es la fuente de verdad.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
create table if not exists public.workspace_comments (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  node_id       text check (node_id is null or char_length(node_id) between 1 and 120),
  author_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  author_name   text not null default '' check (char_length(author_name) <= 120),
  body          text not null check (char_length(btrim(body)) between 1 and 2000),
  resolved      boolean not null default false,
  created_at    timestamptz not null default now()
);

create index if not exists workspace_comments_ws_idx
  on public.workspace_comments (workspace_id, created_at desc);

-- Al actualizar solo puede cambiar `resolved` (el texto y el autor son fijos).
create or replace function public.workspace_comments_guard_update()
returns trigger
language plpgsql
as $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.node_id is distinct from old.node_id
     or new.author_id is distinct from old.author_id
     or new.author_name is distinct from old.author_name
     or new.body is distinct from old.body
     or new.created_at is distinct from old.created_at then
    raise exception 'Solo se puede marcar un comentario como resuelto o pendiente.';
  end if;
  return new;
end;
$$;

drop trigger if exists workspace_comments_guard_update on public.workspace_comments;
create trigger workspace_comments_guard_update
  before update on public.workspace_comments
  for each row execute function public.workspace_comments_guard_update();

-- (Sprint 17B) El autor y su nombre visible salen de la sesión y del perfil,
-- nunca del navegador: nadie puede firmar un comentario con otro nombre.
create or replace function public.workspace_comments_fill_author()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  new.author_id := auth.uid();
  new.author_name := coalesce(public.profile_display_name(auth.uid()), '');
  return new;
end;
$$;

drop trigger if exists workspace_comments_fill_author on public.workspace_comments;
create trigger workspace_comments_fill_author
  before insert on public.workspace_comments
  for each row execute function public.workspace_comments_fill_author();

alter table public.workspace_comments enable row level security;

-- Leer: cualquier persona con acceso al espacio (incluye «Solo lectura»).
drop policy if exists "workspace_comments_select" on public.workspace_comments;
create policy "workspace_comments_select" on public.workspace_comments
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Crear: dueño, editores y comentaristas, siempre como uno mismo y sin resolver.
drop policy if exists "workspace_comments_insert" on public.workspace_comments;
create policy "workspace_comments_insert" on public.workspace_comments
  for insert to authenticated
  with check (
    public.can_comment_workspace(workspace_id)
    and author_id = (select auth.uid())
    and resolved = false
  );

-- Resolver / reabrir: dueño, editores o el propio autor (si sigue en el espacio).
drop policy if exists "workspace_comments_update" on public.workspace_comments;
create policy "workspace_comments_update" on public.workspace_comments
  for update to authenticated
  using (
    public.can_edit_workspace(workspace_id)
    or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
  )
  with check (
    public.can_edit_workspace(workspace_id)
    or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
  );

-- Borrar: dueño, editores o el propio autor (si sigue en el espacio).
drop policy if exists "workspace_comments_delete" on public.workspace_comments;
create policy "workspace_comments_delete" on public.workspace_comments
  for delete to authenticated
  using (
    public.can_edit_workspace(workspace_id)
    or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
  );

-- ============================================================================
-- 18. (Sprint 18) ENTORNO DE DATOS COMÚN (CDE) CENTRADO EN LAS PERSONAS
--     · Áreas de trabajo nominales (Logística, Presupuesto, Diseño…):
--         workspaces.work_areas       → lista de áreas activas del espacio.
--         workspaces.owner_work_area  → área del dueño (no tiene fila en members).
--         workspace_members.work_area → área de cada miembro.
--       Solo el dueño las cambia (workspaces_guard_shared_update y la política
--       workspace_members_update_owner).
--     · workspace_chat_messages: chat del lienzo con menciones @Área, @usuario
--       y @IA. Lo leen todos los miembros (también «Solo lectura»); escriben
--       dueño, Editor y Comentarista. El autor, su nombre y su área los pone el
--       trigger desde `profiles` y `workspace_members` (nunca el navegador).
--       `kind = 'ai-alert'` guarda la evaluación de la IA de un reporte
--       («@IA se retrasó el proveedor…») como alerta trazable del espacio.
--     · En vivo: la app solo emite `chat:new` (aviso de «vuelve a leer»); cada
--       quien relee la tabla con su RLS (regla 17B: nada se guarda por otro).
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================

alter table public.workspace_members add column if not exists work_area text not null default '';
alter table public.workspace_members drop constraint if exists workspace_members_work_area_len;
alter table public.workspace_members add constraint workspace_members_work_area_len
  check (char_length(work_area) <= 32);

alter table public.workspaces add column if not exists work_areas jsonb not null default '[]'::jsonb;
alter table public.workspaces add column if not exists owner_work_area text not null default '';
alter table public.workspaces drop constraint if exists workspaces_work_areas_shape;
alter table public.workspaces add constraint workspaces_work_areas_shape
  check (jsonb_typeof(work_areas) = 'array' and jsonb_array_length(work_areas) <= 12);
alter table public.workspaces drop constraint if exists workspaces_owner_work_area_len;
alter table public.workspaces add constraint workspaces_owner_work_area_len
  check (char_length(owner_work_area) <= 32);

-- (Bloque 4) §9 oculta `public_share_token` con permisos por columna, asi que las
-- columnas de areas necesitan el suyo para que los miembros las lean (la RLS de
-- workspaces sigue decidiendo que filas). Va aqui porque nacen en esta seccion:
-- si alguna vez reejecutas §9 suelta, ejecuta tambien esta linea.
grant select (work_areas, owner_work_area) on public.workspaces to authenticated;

create table if not exists public.workspace_chat_messages (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  author_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  author_name     text not null default '' check (char_length(author_name) <= 120),
  author_area     text not null default '' check (char_length(author_area) <= 32),
  body            text not null check (char_length(btrim(body)) between 1 and 2000),
  mentions        jsonb not null default '[]'::jsonb,
  linked_node_id  text check (linked_node_id is null or char_length(linked_node_id) between 1 and 120),
  kind            text not null default 'message',
  alert           jsonb,
  created_at      timestamptz not null default now()
);

-- Bases donde la tabla ya existía con menos columnas.
alter table public.workspace_chat_messages add column if not exists author_area text not null default '';
alter table public.workspace_chat_messages add column if not exists mentions jsonb not null default '[]'::jsonb;
alter table public.workspace_chat_messages add column if not exists linked_node_id text;
alter table public.workspace_chat_messages add column if not exists kind text not null default 'message';
alter table public.workspace_chat_messages add column if not exists alert jsonb;

alter table public.workspace_chat_messages drop constraint if exists workspace_chat_messages_kind_check;
alter table public.workspace_chat_messages add constraint workspace_chat_messages_kind_check
  check (kind in ('message', 'ai-alert'));
alter table public.workspace_chat_messages drop constraint if exists workspace_chat_messages_mentions_shape;
alter table public.workspace_chat_messages add constraint workspace_chat_messages_mentions_shape
  check (jsonb_typeof(mentions) = 'array' and jsonb_array_length(mentions) <= 30);
alter table public.workspace_chat_messages drop constraint if exists workspace_chat_messages_alert_shape;
alter table public.workspace_chat_messages add constraint workspace_chat_messages_alert_shape
  check (
    (kind = 'message' and alert is null)
    or (kind = 'ai-alert' and jsonb_typeof(alert) = 'object' and octet_length(alert::text) <= 8000)
  );

create index if not exists workspace_chat_messages_ws_idx
  on public.workspace_chat_messages (workspace_id, created_at desc);

-- Autor, nombre visible y área: SIEMPRE de la sesión, del perfil y de la fila
-- de miembro (o del área del dueño). Nadie firma con otro nombre ni otra área.
create or replace function public.workspace_chat_fill_author()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  new.author_id := auth.uid();
  new.author_name := coalesce(public.profile_display_name(auth.uid()), '');
  new.author_area := coalesce(
    (select nullif(btrim(m.work_area), '') from public.workspace_members m
      where m.workspace_id = new.workspace_id and m.user_id = auth.uid()),
    (select nullif(btrim(w.owner_work_area), '') from public.workspaces w
      where w.id = new.workspace_id and w.owner_id = auth.uid()),
    ''
  );
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists workspace_chat_fill_author on public.workspace_chat_messages;
create trigger workspace_chat_fill_author
  before insert on public.workspace_chat_messages
  for each row execute function public.workspace_chat_fill_author();

-- Los mensajes no se editan (trazabilidad): solo se borran.
create or replace function public.workspace_chat_block_update()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Los mensajes del chat no se editan: bórralo y escribe uno nuevo.';
end;
$$;

drop trigger if exists workspace_chat_block_update on public.workspace_chat_messages;
create trigger workspace_chat_block_update
  before update on public.workspace_chat_messages
  for each row execute function public.workspace_chat_block_update();

alter table public.workspace_chat_messages enable row level security;

-- Leer: cualquier persona con acceso al espacio (incluye «Solo lectura»).
drop policy if exists "workspace_chat_select" on public.workspace_chat_messages;
create policy "workspace_chat_select" on public.workspace_chat_messages
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Escribir: dueño, Editor y Comentarista, siempre como uno mismo.
drop policy if exists "workspace_chat_insert" on public.workspace_chat_messages;
create policy "workspace_chat_insert" on public.workspace_chat_messages
  for insert to authenticated
  with check (
    public.can_comment_workspace(workspace_id)
    and author_id = (select auth.uid())
  );

-- Sin política de UPDATE: nadie edita mensajes (además lo bloquea el trigger).
drop policy if exists "workspace_chat_update" on public.workspace_chat_messages;

-- Borrar: el propio autor (si sigue en el espacio) o el dueño.
drop policy if exists "workspace_chat_delete" on public.workspace_chat_messages;
create policy "workspace_chat_delete" on public.workspace_chat_messages
  for delete to authenticated
  using (
    (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
    or public.workspace_owner_id(workspace_id) = (select auth.uid())
  );

-- ============================================================================
-- 21. (Sprint 21) SUSCRIPCIONES (PLAN BASICO / ANDROS PRO) Y LIMITES REALES
--     · user_subscriptions: una fila por cuenta con su plan y el estado que
--       informa el proveedor de pagos (Merchant of Record). Andros NUNCA
--       guarda datos de tarjeta: solo ids del proveedor y fechas.
--     · RLS: cada persona solo LEE su propia fila. No hay politicas de
--       INSERT/UPDATE/DELETE para el navegador y ademas se revocan esos
--       permisos: solo el servidor (service_role, desde el webhook firmado
--       /api/billing/webhook) escribe. Nadie puede auto-asignarse 'pro'.
--     · user_plan(uid): plan efectivo ('free' | 'pro'), igual que
--       planFromSubscription() en src/lib/billing/planLimits.ts (estados con
--       acceso Pro y 72 h de margen tras current_period_end). Uso interno.
--     · workspace_live_cap(ws_id): tope de personas en vivo del espacio segun
--       el plan de su DUENO (3 Basico / 6 Pro). Solo para miembros.
--     · Trigger workspaces_enforce_plan_limit: el Plan Basico no puede crear
--       un 3.er espacio propio aunque alguien salte la interfaz.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================

create table if not exists public.user_subscriptions (
  user_id                   uuid primary key references auth.users (id) on delete cascade,
  plan                      text not null default 'free',
  status                    text not null default 'inactive',
  billing_cycle             text,
  provider                  text,
  provider_customer_id      text,
  provider_subscription_id  text,
  current_period_end        timestamptz,
  updated_at                timestamptz not null default now()
);

-- Bases donde la tabla ya existia con menos columnas.
alter table public.user_subscriptions add column if not exists plan text not null default 'free';
alter table public.user_subscriptions add column if not exists status text not null default 'inactive';
alter table public.user_subscriptions add column if not exists billing_cycle text;
alter table public.user_subscriptions add column if not exists provider text;
alter table public.user_subscriptions add column if not exists provider_customer_id text;
alter table public.user_subscriptions add column if not exists provider_subscription_id text;
alter table public.user_subscriptions add column if not exists current_period_end timestamptz;
alter table public.user_subscriptions add column if not exists updated_at timestamptz not null default now();

alter table public.user_subscriptions drop constraint if exists user_subscriptions_plan_check;
alter table public.user_subscriptions add constraint user_subscriptions_plan_check
  check (plan in ('free','pro'));
alter table public.user_subscriptions drop constraint if exists user_subscriptions_cycle_check;
alter table public.user_subscriptions add constraint user_subscriptions_cycle_check
  check (billing_cycle is null or billing_cycle in ('monthly','annual'));
alter table public.user_subscriptions drop constraint if exists user_subscriptions_text_len;
alter table public.user_subscriptions add constraint user_subscriptions_text_len
  check (
    char_length(status) <= 32
    and (provider is null or char_length(provider) <= 32)
    and (provider_customer_id is null or char_length(provider_customer_id) <= 64)
    and (provider_subscription_id is null or char_length(provider_subscription_id) <= 64)
  );

drop trigger if exists user_subscriptions_set_updated_at on public.user_subscriptions;
create trigger user_subscriptions_set_updated_at
  before update on public.user_subscriptions
  for each row execute function public.set_updated_at();

alter table public.user_subscriptions enable row level security;

-- Leer: solo la fila propia.
drop policy if exists "user_subscriptions_select_own" on public.user_subscriptions;
create policy "user_subscriptions_select_own" on public.user_subscriptions
  for select to authenticated
  using (user_id = (select auth.uid()));

-- Escribir: NADIE desde el navegador (sin politicas y sin permisos).
drop policy if exists "user_subscriptions_insert" on public.user_subscriptions;
drop policy if exists "user_subscriptions_update" on public.user_subscriptions;
drop policy if exists "user_subscriptions_delete" on public.user_subscriptions;
revoke insert, update, delete, truncate on public.user_subscriptions from anon, authenticated;
revoke all on public.user_subscriptions from anon;
grant select on public.user_subscriptions to authenticated;
grant all on public.user_subscriptions to service_role;

-- Plan efectivo de una cuenta (uso interno de las funciones de abajo).
create or replace function public.user_plan(uid uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (
      select 1 from public.user_subscriptions s
      where s.user_id = uid
        and s.plan = 'pro'
        and s.status in ('active', 'on_trial', 'past_due', 'cancelled')
        and (s.current_period_end is null or s.current_period_end + interval '72 hours' > now())
    ) then 'pro'
    else 'free'
  end;
$$;

-- Nadie consulta el plan de otra cuenta desde el navegador.
revoke all on function public.user_plan(uuid) from public, anon, authenticated;

-- Tope de personas en vivo del espacio (plan del DUENO): 3 Basico / 6 Pro.
-- NULL si quien pregunta no es miembro del espacio.
create or replace function public.workspace_live_cap(ws_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.is_workspace_member(ws_id) then null
    when public.user_plan(public.workspace_owner_id(ws_id)) = 'pro' then 6
    else 3
  end;
$$;

revoke all on function public.workspace_live_cap(uuid) from public, anon;
grant execute on function public.workspace_live_cap(uuid) to authenticated;

-- Plan Basico: hasta 2 espacios propios (los compartidos contigo no cuentan).
create or replace function public.workspaces_enforce_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owned integer;
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  if public.user_plan(new.owner_id) = 'pro' then
    return new;
  end if;
  -- Serializa las altas de la misma cuenta (dos pestanas a la vez).
  perform pg_advisory_xact_lock(hashtext('andros-ws-limit:' || new.owner_id::text));
  select count(*) into owned from public.workspaces where owner_id = new.owner_id;
  if owned >= 2 then
    raise exception 'Plan Básico: hasta 2 espacios activos. Pasa a Andros Pro para crear más.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.workspaces_enforce_plan_limit() from public, anon, authenticated;

drop trigger if exists workspaces_enforce_plan_limit on public.workspaces;
create trigger workspaces_enforce_plan_limit
  before insert on public.workspaces
  for each row execute function public.workspaces_enforce_plan_limit();

-- ============================================================================
-- 22. (fix/ai-limits) CUOTA DIARIA DE IA POR PERSONA, EN LA BASE DE DATOS
--     Antes el contador vivia en la memoria de cada instancia de Vercel y se
--     reiniciaba en cada arranque en frio. Ahora es uno solo por persona.
--     · ai_usage: una fila por (persona, dia UTC). Nadie la lee ni la escribe
--       desde el navegador: solo las dos funciones de abajo.
--     · ai_quota_status(): lo usado hoy y el tope del plan de quien llama.
--     · consume_ai_quota(): suma 1 de forma atomica y NUNCA pasa del tope;
--       devuelve el total del dia, o NULL si ya estaba en el tope.
--     · El tope sale de public.user_plan(auth.uid()) en SQL: 15 Basico /
--       150 Pro (mismos numeros que src/lib/billing/planLimits.ts; lo
--       comprueba npm run verify:billing). El navegador no puede elegirlo.
--     · Con clave propia (BYOK) no se llama a nada de esto.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================

create table if not exists public.ai_usage (
  user_id  uuid not null references auth.users (id) on delete cascade,
  day      date not null,
  count    integer not null default 0 check (count >= 0),
  primary key (user_id, day)
);

alter table public.ai_usage enable row level security;

-- Sin politicas y sin permisos para el navegador: solo las funciones.
revoke all on public.ai_usage from anon, authenticated;
grant all on public.ai_usage to service_role;

-- Tope diario de una cuenta (uso interno).
create or replace function public.ai_daily_limit_for(uid uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.user_plan(uid) = 'pro' then 150 else 15 end;
$$;

revoke all on function public.ai_daily_limit_for(uuid) from public, anon, authenticated;

-- Lo usado hoy y el tope de quien llama (sin argumentos: siempre uno mismo).
create or replace function public.ai_quota_status()
returns table (used integer, quota integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((
      select u.count from public.ai_usage u
      where u.user_id = auth.uid()
        and u.day = (timezone('utc', now()))::date
    ), 0),
    public.ai_daily_limit_for(auth.uid())
  where auth.uid() is not null;
$$;

revoke all on function public.ai_quota_status() from public, anon;
grant execute on function public.ai_quota_status() to authenticated;

-- Suma una consulta lograda. Atomica: dos peticiones a la vez nunca pasan el tope.
create or replace function public.consume_ai_quota()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid   uuid := auth.uid();
  today date := (timezone('utc', now()))::date;
  lim   integer;
  total integer;
begin
  if uid is null then
    return null;
  end if;
  lim := public.ai_daily_limit_for(uid);

  insert into public.ai_usage as u (user_id, day, count)
  values (uid, today, 1)
  on conflict (user_id, day) do update
    set count = u.count + 1
    where u.count < lim
  returning u.count into total;

  -- Limpieza: solo se guardan los ultimos 7 dias de esta persona.
  delete from public.ai_usage where user_id = uid and day < today - 7;

  return total;
end;
$$;

revoke all on function public.consume_ai_quota() from public, anon;
grant execute on function public.consume_ai_quota() to authenticated;

-- ============================================================================
-- 23. (Bloque 2) TIPOS DE FICHA "PRESUPUESTO" Y "CALENDARIO"
--     Amplia el check de workspace_nodes.type con budget-sheet-node y
--     calendar-node. Idempotente: no toca datos, tablas ni politicas RLS.
--     Hay que ejecutarla ANTES de publicar la version que trae estas fichas:
--     sin ella, guardar un espacio que contenga una da el error 23514.
-- ============================================================================
alter table public.workspace_nodes drop constraint if exists workspace_nodes_type_check;
alter table public.workspace_nodes add constraint workspace_nodes_type_check
  check (
    type in (
      'file-node', 'sketch-note-node', 'calc-latex-node',
      'resource-link-node', 'code-lab-node', 'ai-chat-node',
      'form-sheet-node', 'formula-sheet-node',
      'budget-sheet-node', 'calendar-node'
    )
  );

-- ============================================================================
-- 24. (Bloque 3 · feat/card-permissions) PERMISOS POR FICHA
--     · workspace_nodes.visibility: 'space' (la ve todo el equipo) o
--       'restricted' (solo el dueno y las personas con fila en card_grants).
--     · workspace_nodes.access_mode: regla del equipo para esa ficha.
--         role    segun el rol de cada persona (por defecto, sin reglas)
--         edit    igual que 'role', pero con excepciones por persona
--         fill    solo llenar contenido (Fichas y Presupuesto)
--         comment solo comentar
--         view    solo ver
--         owner   bloqueo del dueno: nadie mas la cambia, sin excepciones
--     · card_grants: nivel de una persona en una ficha (excepcion a la regla).
--     · Un permiso de ficha SOLO restringe: nunca da mas que el rol del espacio.
--     · Solo el dueno del espacio cambia permisos (set_card_access).
--     · Quien no puede editar una ficha no puede moverla, borrarla ni cambiarla;
--       «Solo llenar contenido» escribe valores con private.fill_card_values.
--     · Fichas restringidas fuera de: nodos, cables, comentarios, archivos del
--       bucket y Vista Invitado (get_public_workspace).
--     Las politicas de nodos, cables y comentarios y las funciones
--     can_read_workspace_file y get_public_workspace de esta seccion SUSTITUYEN
--     a las de §4b, §5, §9 y §12: si reejecutas aquellas por separado, vuelve a
--     ejecutar tambien esta seccion.
--     Las funciones con SECURITY DEFINER viven en `private`, un esquema que la
--     API no expone; en `public` solo hay envoltorios sin privilegios propios.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

alter table public.workspace_nodes add column if not exists visibility text not null default 'space';
alter table public.workspace_nodes add column if not exists access_mode text not null default 'role';
alter table public.workspace_nodes drop constraint if exists workspace_nodes_visibility_check;
alter table public.workspace_nodes add constraint workspace_nodes_visibility_check
  check (visibility in ('space', 'restricted'));
alter table public.workspace_nodes drop constraint if exists workspace_nodes_access_mode_check;
alter table public.workspace_nodes add constraint workspace_nodes_access_mode_check
  check (access_mode in ('role', 'edit', 'fill', 'comment', 'view', 'owner'));

-- Excepciones por persona. Si la ficha se borra o la persona sale del espacio,
-- su permiso se va con ella.
create table if not exists public.card_grants (
  workspace_id  uuid not null,
  node_id       text not null,
  user_id       uuid not null,
  level         text not null check (level in ('view', 'comment', 'fill', 'edit')),
  created_at    timestamptz not null default now(),
  primary key (workspace_id, node_id, user_id),
  foreign key (workspace_id, node_id)
    references public.workspace_nodes (workspace_id, id) on delete cascade,
  foreign key (workspace_id, user_id)
    references public.workspace_members (workspace_id, user_id) on delete cascade
);

create index if not exists card_grants_user_idx on public.card_grants (workspace_id, user_id);

-- Fichas restringidas que ya se borraron: sus comentarios y archivos siguen
-- siendo solo del dueno (sin esto, al borrarla quedarian a la vista de todos).
create table if not exists private.deleted_restricted_cards (
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  node_id       text not null,
  deleted_at    timestamptz not null default now(),
  primary key (workspace_id, node_id)
);
revoke all on private.deleted_restricted_cards from public, anon, authenticated;

create or replace function private.remember_restricted_card()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.visibility = 'restricted' then
    -- Al borrar el espacio entero ya no hay fila de workspaces: no hace falta.
    insert into private.deleted_restricted_cards (workspace_id, node_id)
    select w.id, old.id from public.workspaces w where w.id = old.workspace_id
    on conflict do nothing;
  end if;
  return null;
end;
$$;
revoke all on function private.remember_restricted_card() from public, anon, authenticated;

drop trigger if exists workspace_nodes_remember_restricted on public.workspace_nodes;
create trigger workspace_nodes_remember_restricted
  after delete on public.workspace_nodes
  for each row execute function private.remember_restricted_card();

-- ----------------------------------------------------------------------------
-- Nivel de quien llama en una ficha: 0 sin acceso · 1 ver · 2 comentar ·
-- 3 llenar · 4 editar · 5 dueno. Espejo de src/lib/access/cardAccess.ts
-- (lo comprueba npm run verify:permissions).
-- ----------------------------------------------------------------------------
create or replace function private.card_level_rank(level text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case level
    when 'view' then 1 when 'comment' then 2 when 'fill' then 3 when 'edit' then 4
  end;
$$;

create or replace function private.card_rank(ws uuid, node text, vis text, mode text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when r.base is null then 0
    when r.base = 5 then 5
    when vis = 'space' and mode = 'role' then r.base
    when vis = 'restricted' and g.level is null then 0
    when mode = 'owner' then least(r.base, 2, coalesce(private.card_level_rank(g.level), 2))
    else least(r.base, coalesce(private.card_level_rank(g.level), private.card_level_rank(mode), 4))
  end
  from (
    select case public.get_workspace_role(ws)
      when 'owner' then 5 when 'editor' then 4 when 'commenter' then 2 when 'viewer' then 1
    end as base
  ) r
  left join public.card_grants g
    on g.workspace_id = ws and g.node_id = node and g.user_id = auth.uid();
$$;

-- Igual, a partir del id. Una ficha que ya no existe se trata como las demas
-- (su hilo sigue visible), salvo que fuera restringida: entonces solo el dueno.
create or replace function private.card_rank_by_id(ws uuid, node text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select private.card_rank(ws, n.id, n.visibility, n.access_mode)
       from public.workspace_nodes n where n.workspace_id = ws and n.id = node),
    case
      when public.workspace_owner_id(ws) = auth.uid() then 5
      when exists (select 1 from private.deleted_restricted_cards d
                    where d.workspace_id = ws and d.node_id = node) then 0
      else private.card_rank(ws, node, 'space', 'role')
    end
  );
$$;

revoke all on function private.card_level_rank(text) from public, anon;
revoke all on function private.card_rank(uuid, text, text, text) from public, anon;
revoke all on function private.card_rank_by_id(uuid, text) from public, anon;
grant execute on function private.card_level_rank(text) to authenticated;
grant execute on function private.card_rank(uuid, text, text, text) to authenticated;
grant execute on function private.card_rank_by_id(uuid, text) to authenticated;

-- Solo el dueno del espacio cambia quien ve o edita una ficha.
create or replace function public.workspace_nodes_guard_access()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null or public.workspace_owner_id(new.workspace_id) = auth.uid() then
    return new; -- SQL Editor / service role / dueno
  end if;
  if tg_op = 'INSERT' then
    if new.visibility is distinct from 'space' or new.access_mode is distinct from 'role' then
      raise exception 'Solo el dueño puede cambiar los permisos de una ficha.' using errcode = '42501';
    end if;
  elsif new.visibility is distinct from old.visibility
     or new.access_mode is distinct from old.access_mode
     or new.workspace_id is distinct from old.workspace_id
     or new.id is distinct from old.id then
    raise exception 'Solo el dueño puede cambiar los permisos de una ficha.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists workspace_nodes_guard_access on public.workspace_nodes;
create trigger workspace_nodes_guard_access
  before insert or update on public.workspace_nodes
  for each row execute function public.workspace_nodes_guard_access();

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------
alter table public.card_grants enable row level security;
revoke all on public.card_grants from anon, authenticated;
grant select on public.card_grants to authenticated;
grant all on public.card_grants to service_role;

-- Cada persona ve sus propias excepciones; el dueno, todas. Nadie escribe la
-- tabla directamente: solo set_card_access.
drop policy if exists "card_grants_select" on public.card_grants;
create policy "card_grants_select" on public.card_grants
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.workspace_owner_id(workspace_id) = (select auth.uid())
  );

drop policy if exists "nodes_select_member" on public.workspace_nodes;
create policy "nodes_select_member" on public.workspace_nodes
  for select to authenticated
  using (private.card_rank(workspace_id, id, visibility, access_mode) >= 1);

drop policy if exists "nodes_update_member" on public.workspace_nodes;
create policy "nodes_update_member" on public.workspace_nodes
  for update to authenticated
  using (private.card_rank(workspace_id, id, visibility, access_mode) >= 4)
  with check (
    public.can_edit_workspace(workspace_id)
    and private.card_rank(workspace_id, id, visibility, access_mode) >= 4
    and owner_id = public.workspace_owner_id(workspace_id)
  );

-- Borrar: el dueno siempre; un editor, solo fichas sin reglas propias.
drop policy if exists "nodes_delete_member" on public.workspace_nodes;
create policy "nodes_delete_member" on public.workspace_nodes
  for delete to authenticated
  using (
    public.workspace_owner_id(workspace_id) = (select auth.uid())
    or (visibility = 'space' and access_mode = 'role' and public.can_edit_workspace(workspace_id))
  );

-- Un cable (y su etiqueta) solo existe para quien ve sus dos fichas.
drop policy if exists "connections_select_member" on public.workspace_connections;
create policy "connections_select_member" on public.workspace_connections
  for select to authenticated
  using (
    private.card_rank_by_id(workspace_id, from_node_id) >= 1
    and private.card_rank_by_id(workspace_id, to_node_id) >= 1
  );

drop policy if exists "connections_insert_member" on public.workspace_connections;
create policy "connections_insert_member" on public.workspace_connections
  for insert to authenticated
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
    and private.card_rank_by_id(workspace_id, from_node_id) >= 1
    and private.card_rank_by_id(workspace_id, to_node_id) >= 1
  );

drop policy if exists "connections_update_member" on public.workspace_connections;
create policy "connections_update_member" on public.workspace_connections
  for update to authenticated
  using (
    public.can_edit_workspace(workspace_id)
    and private.card_rank_by_id(workspace_id, from_node_id) >= 1
    and private.card_rank_by_id(workspace_id, to_node_id) >= 1
  )
  with check (
    public.can_edit_workspace(workspace_id)
    and owner_id = public.workspace_owner_id(workspace_id)
    and private.card_rank_by_id(workspace_id, from_node_id) >= 1
    and private.card_rank_by_id(workspace_id, to_node_id) >= 1
  );

drop policy if exists "connections_delete_member" on public.workspace_connections;
create policy "connections_delete_member" on public.workspace_connections
  for delete to authenticated
  using (
    public.can_edit_workspace(workspace_id)
    and private.card_rank_by_id(workspace_id, from_node_id) >= 1
    and private.card_rank_by_id(workspace_id, to_node_id) >= 1
  );

-- Comentarios: los de una ficha siguen los permisos de esa ficha.
drop policy if exists "workspace_comments_select" on public.workspace_comments;
create policy "workspace_comments_select" on public.workspace_comments
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and (node_id is null or private.card_rank_by_id(workspace_id, node_id) >= 1)
  );

drop policy if exists "workspace_comments_insert" on public.workspace_comments;
create policy "workspace_comments_insert" on public.workspace_comments
  for insert to authenticated
  with check (
    public.can_comment_workspace(workspace_id)
    and author_id = (select auth.uid())
    and resolved = false
    and (node_id is null or private.card_rank_by_id(workspace_id, node_id) >= 2)
  );

drop policy if exists "workspace_comments_update" on public.workspace_comments;
create policy "workspace_comments_update" on public.workspace_comments
  for update to authenticated
  using (
    (
      public.can_edit_workspace(workspace_id)
      or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
    )
    and (node_id is null or private.card_rank_by_id(workspace_id, node_id) >= 1)
  )
  with check (
    (
      public.can_edit_workspace(workspace_id)
      or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
    )
    and (node_id is null or private.card_rank_by_id(workspace_id, node_id) >= 1)
  );

drop policy if exists "workspace_comments_delete" on public.workspace_comments;
create policy "workspace_comments_delete" on public.workspace_comments
  for delete to authenticated
  using (
    (
      public.can_edit_workspace(workspace_id)
      or (author_id = (select auth.uid()) and public.is_workspace_member(workspace_id))
    )
    and (node_id is null or private.card_rank_by_id(workspace_id, node_id) >= 1)
  );

-- Archivos del bucket: los de una ficha siguen los permisos de esa ficha.
-- Ruta: <usuario>/<espacio>/<ficha>/<archivo>.
create or replace function public.can_read_workspace_file(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ws_text text := split_part(object_name, '/', 2);
  ws uuid;
begin
  if ws_text !~ '^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$' then
    return false;
  end if;
  ws := ws_text::uuid;
  if not public.is_workspace_member(ws) then
    return false;
  end if;
  return public.workspace_owner_id(ws) = auth.uid()
    or not (
      exists (
        select 1 from private.deleted_restricted_cards d
        where d.workspace_id = ws and d.node_id = split_part(object_name, '/', 3)
          and not exists (select 1 from public.workspace_nodes n
                           where n.workspace_id = ws and n.id = d.node_id)
      )
      or exists (
        select 1 from public.workspace_nodes n
        where n.workspace_id = ws
          and n.visibility = 'restricted'
          and (n.id = split_part(object_name, '/', 3)
               or (n.type = 'file-node' and n.payload ->> 'storagePath' = object_name))
          and private.card_rank(ws, n.id, n.visibility, n.access_mode) < 1
      )
    );
end;
$$;

revoke execute on function public.can_read_workspace_file(text) from public, anon;
grant execute on function public.can_read_workspace_file(text) to authenticated;

-- Vista Invitado: igual que §9, sin fichas restringidas ni sus cables.
create or replace function public.get_public_workspace(share_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'name', w.name,
    'updatedAt', w.updated_at,
    'nodes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', n.id,
          'type', n.type,
          'title', n.title,
          'codeTag', n.code_tag,
          'summary', n.summary,
          'x', n.position_x,
          'y', n.position_y,
          'payload', case n.type
            -- Archivos: solo nombre, tipo y medidas (nunca la ruta del bucket).
            when 'file-node' then
              n.payload - 'storagePath' - 'downloadUrl' - 'errorMessage' - 'checksum'
            -- Chats IA: solo el resumen visible, nunca la conversación.
            when 'ai-chat-node' then
              jsonb_build_object('summary', n.payload -> 'summary')
            else n.payload
          end
        )
        order by n.sort_order desc
      )
      from public.workspace_nodes n
      where n.workspace_id = w.id and n.visibility = 'space'
    ), '[]'::jsonb),
    'connections', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', c.id, 'from', c.from_node_id, 'to', c.to_node_id, 'label', c.label)
      )
      from public.workspace_connections c
      join public.workspace_nodes a
        on a.workspace_id = c.workspace_id and a.id = c.from_node_id and a.visibility = 'space'
      join public.workspace_nodes b
        on b.workspace_id = c.workspace_id and b.id = c.to_node_id and b.visibility = 'space'
      where c.workspace_id = w.id
    ), '[]'::jsonb)
  )
  from public.workspaces w
  where share_token ~ '^[A-Za-z0-9_-]{24,64}$'
    and w.public_share_enabled
    and w.public_share_token = share_token
  limit 1;
$$;

revoke all on function public.get_public_workspace(text) from public;
grant execute on function public.get_public_workspace(text) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- Cambiar los permisos de una ficha (solo el dueno, todo en una transaccion)
--   grants: [{ "user_id": uuid, "level": "view|comment|fill|edit" }]
-- ----------------------------------------------------------------------------
create or replace function private.set_card_access(ws uuid, node text, vis text, mode text, grants jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  card record;
  fillable boolean;
begin
  if auth.uid() is null or public.workspace_owner_id(ws) is distinct from auth.uid() then
    raise exception 'Solo el dueño puede cambiar los permisos de una ficha.' using errcode = '42501';
  end if;
  if vis is null or vis not in ('space', 'restricted')
     or mode is null or mode not in ('role', 'edit', 'fill', 'comment', 'view', 'owner') then
    raise exception 'Permiso de ficha no válido.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(grants, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(grants, '[]'::jsonb)) > 100 then
    raise exception 'Lista de personas no válida.' using errcode = '22023';
  end if;

  select n.type, n.payload ? 'resolution' as is_resolution into card
    from public.workspace_nodes n where n.workspace_id = ws and n.id = node
    for update;
  if not found then
    raise exception 'La ficha todavía no se guardó en la nube.' using errcode = 'P0002';
  end if;
  fillable := card.type = 'budget-sheet-node' or (card.type = 'form-sheet-node' and not card.is_resolution);
  if not fillable and (mode = 'fill' or exists (
    select 1 from jsonb_array_elements(coalesce(grants, '[]'::jsonb)) g where g ->> 'level' = 'fill'
  )) then
    raise exception 'Solo las Fichas y los Presupuestos admiten «Solo llenar contenido».' using errcode = '22023';
  end if;

  delete from public.card_grants c where c.workspace_id = ws and c.node_id = node;
  if not (vis = 'space' and mode = 'role') then
    insert into public.card_grants (workspace_id, node_id, user_id, level)
    select distinct on (m.user_id) ws, node, m.user_id, g ->> 'level'
      from jsonb_array_elements(coalesce(grants, '[]'::jsonb)) g
      join public.workspace_members m
        on m.workspace_id = ws and m.user_id::text = lower(g ->> 'user_id')
     where g ->> 'level' in ('view', 'comment', 'fill', 'edit');
  end if;
  update public.workspace_nodes n
     set visibility = vis, access_mode = mode
   where n.workspace_id = ws and n.id = node
     and (n.visibility is distinct from vis or n.access_mode is distinct from mode);

  return jsonb_build_object(
    'visibility', vis,
    'mode', mode,
    'grants', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', c.user_id, 'level', c.level))
      from public.card_grants c where c.workspace_id = ws and c.node_id = node
    ), '[]'::jsonb)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- «Solo llenar contenido»: escribe VALORES sin tocar la estructura de la ficha.
--   Ficha:       { "<id del campo>": valor }   (las fotos no se llenan por aqui)
--   Presupuesto: { "B3": "texto o numero" }    (sin formulas propias)
-- Mezcla sobre la version mas reciente y devuelve lo aplicado y lo rechazado.
-- ----------------------------------------------------------------------------
-- Formula de columna (escrita para la fila 1) llevada a otra fila: espejo de
-- shiftFormulaRow() en src/lib/canvas/sheet.ts.
create or replace function private.shift_formula_row(formula text, target integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  parts text[];
  i integer;
  -- Referencias sueltas o en rango a la fila 1, fuera de los textos entre comillas.
  pattern constant text := '(^|[^A-Za-z0-9_])([A-Za-z]{1,2})0*1(?![0-9A-Za-z_(])';
begin
  if formula is null or left(formula, 1) <> '=' then
    return formula;
  end if;
  parts := string_to_array(formula, '"');
  for i in 1 .. coalesce(array_length(parts, 1), 0) loop
    if i % 2 = 1 then
      parts[i] := regexp_replace(parts[i], pattern, '\1\2' || target::text, 'g');
    end if;
  end loop;
  return array_to_string(parts, '"');
end;
$$;

create or replace function private.fill_card_values(ws uuid, node text, vals jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  card record;
  data jsonb;
  entry record;
  idx integer;
  field jsonb;
  kind text;
  ok boolean;
  col integer;
  row_number integer;
  current_raw text;
  auto_raw text;
  next_raw text;
  applied text[] := '{}';
  rejected text[] := '{}';
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para llenar esta ficha.' using errcode = '42501';
  end if;
  if vals is null or jsonb_typeof(vals) <> 'object' or octet_length(vals::text) > 200000 then
    raise exception 'Contenido no válido.' using errcode = '22023';
  end if;

  select n.type, n.payload, n.visibility, n.access_mode into card
    from public.workspace_nodes n where n.workspace_id = ws and n.id = node
    for update;
  if not found or private.card_rank(ws, node, card.visibility, card.access_mode) < 3 then
    raise exception 'No puedes llenar esta ficha.' using errcode = '42501';
  end if;
  data := card.payload;

  if card.type = 'form-sheet-node' and not (data ? 'resolution') and jsonb_typeof(data -> 'fields') = 'array' then
    for entry in select key, value from jsonb_each(vals) loop
      idx := null;
      select t.ord - 1, t.f into idx, field
        from jsonb_array_elements(data -> 'fields') with ordinality as t(f, ord)
       where t.f ->> 'id' = entry.key
       limit 1;
      kind := field ->> 'type';
      ok := idx is not null and case kind
        when 'checkbox' then jsonb_typeof(entry.value) = 'boolean'
        when 'number' then jsonb_typeof(entry.value) in ('number', 'null')
        when 'date' then jsonb_typeof(entry.value) = 'string'
          and (entry.value #>> '{}') ~ '^(\d{4}-\d{2}-\d{2})?$'
        when 'select' then jsonb_typeof(entry.value) = 'string'
          and ((entry.value #>> '{}') = '' or coalesce(field -> 'options', '[]'::jsonb) @> jsonb_build_array(entry.value))
        when 'text' then jsonb_typeof(entry.value) = 'string' and char_length(entry.value #>> '{}') <= 4000
        when 'textarea' then jsonb_typeof(entry.value) = 'string' and char_length(entry.value #>> '{}') <= 4000
        else false
      end;
      if ok then
        data := jsonb_set(data, array['fields', idx::text], (field - 'needsReview') || jsonb_build_object('value', entry.value));
        applied := applied || entry.key;
      else
        rejected := rejected || entry.key;
      end if;
    end loop;

  elsif card.type = 'budget-sheet-node' and jsonb_typeof(data -> 'columns') = 'array' then
    if jsonb_typeof(data -> 'gridCells') is distinct from 'object' then
      data := jsonb_set(data, '{gridCells}', '{}'::jsonb);
    end if;
    for entry in select key, value from jsonb_each(vals) loop
      ok := entry.key ~ '^[A-Z][1-9][0-9]{0,2}$' and jsonb_typeof(entry.value) = 'string';
      if ok then
        col := ascii(left(entry.key, 1)) - 65;
        row_number := substr(entry.key, 2)::integer;
        next_raw := entry.value #>> '{}';
        current_raw := coalesce(data -> 'gridCells' -> entry.key ->> 'raw', '');
        auto_raw := private.shift_formula_row(data -> 'columns' -> col ->> 'formula', row_number);
        ok := col < jsonb_array_length(data -> 'columns')
          and row_number <= least(200, coalesce(nullif(data ->> 'rows', '')::numeric, 0))
          and char_length(next_raw) <= 120
          -- Una formula solo entra si es la propia de la columna en celda vacia…
          and (left(next_raw, 1) <> '=' or (next_raw = auto_raw and current_raw in ('', next_raw)))
          -- …y solo se quita si era la automatica (al vaciar una fila).
          and (left(current_raw, 1) <> '=' or next_raw = current_raw or (next_raw = '' and current_raw = auto_raw));
      end if;
      if coalesce(ok, false) then
        if btrim(next_raw) = '' then
          data := data #- array['gridCells', entry.key];
        else
          -- `computed` es orientativo: cada cliente recalcula la hoja desde `raw`.
          data := jsonb_set(data, array['gridCells', entry.key], jsonb_build_object('raw', next_raw, 'computed', next_raw));
        end if;
        applied := applied || entry.key;
      else
        rejected := rejected || entry.key;
      end if;
    end loop;
  else
    raise exception 'Solo las Fichas y los Presupuestos admiten «Solo llenar contenido».' using errcode = '22023';
  end if;

  if array_length(applied, 1) > 0 and data is distinct from card.payload then
    update public.workspace_nodes n set payload = data
     where n.workspace_id = ws and n.id = node;
  end if;
  return jsonb_build_object('applied', to_jsonb(applied), 'rejected', to_jsonb(rejected));
end;
$$;

revoke all on function private.set_card_access(uuid, text, text, text, jsonb) from public, anon;
revoke all on function private.shift_formula_row(text, integer) from public, anon;
revoke all on function private.fill_card_values(uuid, text, jsonb) from public, anon;
grant execute on function private.set_card_access(uuid, text, text, text, jsonb) to authenticated;
grant execute on function private.shift_formula_row(text, integer) to authenticated;
grant execute on function private.fill_card_values(uuid, text, jsonb) to authenticated;

-- Puertas de la API (sin privilegios propios: toda la logica vive en private).
create or replace function public.set_card_access(ws uuid, node text, vis text, mode text, grants jsonb)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select private.set_card_access(ws, node, vis, mode, grants); $$;

create or replace function public.fill_card_values(ws uuid, node text, vals jsonb)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select private.fill_card_values(ws, node, vals); $$;

revoke all on function public.set_card_access(uuid, text, text, text, jsonb) from public, anon;
revoke all on function public.fill_card_values(uuid, text, jsonb) from public, anon;
grant execute on function public.set_card_access(uuid, text, text, text, jsonb) to authenticated;
grant execute on function public.fill_card_values(uuid, text, jsonb) to authenticated;

-- ============================================================================
-- 25. (Bloque 3 · feat/activity-log) ACTIVIDAD DEL ESPACIO
--     · space_visits: ultima vez que cada persona abrio el espacio (para marcar
--       «nuevo desde tu ultima visita»). Cada quien ve solo la suya; la fecha la
--       pone la base (touch_space_visit), nunca el navegador.
--     · card_activity: que cambio en cada ficha, quien y cuando. La llena un
--       disparador de workspace_nodes; nadie la escribe desde el navegador.
--         - Solo si cambia el contenido o el titulo (mover no cuenta).
--         - Las ediciones de la misma persona en la misma ficha se agrupan en
--           ventanas de 60 s.
--         - Nunca guarda imagenes base64, ni rutas o enlaces de archivos, ni
--           conversaciones de IA; cada valor se recorta a 120 caracteres y cada
--           entrada a 12 cambios.
--         - Se conserva 30 dias: lo mas antiguo no se ve y se va borrando.
--         - Sigue los permisos de la ficha (§24).
--       Si el registro falla, la ficha se guarda igual.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
create table if not exists public.space_visits (
  user_id       uuid not null references auth.users (id) on delete cascade,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  last_seen_at  timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

alter table public.space_visits enable row level security;
revoke all on public.space_visits from anon, authenticated;
grant select on public.space_visits to authenticated;
grant all on public.space_visits to service_role;

drop policy if exists "space_visits_select_own" on public.space_visits;
create policy "space_visits_select_own" on public.space_visits
  for select to authenticated using (user_id = (select auth.uid()));

-- Anota tu visita y devuelve la anterior (NULL la primera vez).
create or replace function private.touch_space_visit(ws uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous timestamptz;
begin
  if auth.uid() is null or not public.is_workspace_member(ws) then
    return null;
  end if;
  select v.last_seen_at into previous
    from public.space_visits v where v.user_id = auth.uid() and v.workspace_id = ws
    for update;
  insert into public.space_visits (user_id, workspace_id, last_seen_at)
  values (auth.uid(), ws, now())
  on conflict (user_id, workspace_id) do update set last_seen_at = excluded.last_seen_at;
  return previous;
end;
$$;

create or replace function public.touch_space_visit(ws uuid)
returns timestamptz
language sql
volatile
set search_path = ''
as $$ select private.touch_space_visit(ws); $$;

revoke all on function private.touch_space_visit(uuid) from public, anon;
revoke all on function public.touch_space_visit(uuid) from public, anon;
grant execute on function private.touch_space_visit(uuid) to authenticated;
grant execute on function public.touch_space_visit(uuid) to authenticated;

create table if not exists public.card_activity (
  id            bigint generated always as identity primary key,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  node_id       text not null,
  node_type     text not null,
  node_title    text not null default '' check (char_length(node_title) <= 200),
  actor_id      uuid references auth.users (id) on delete set null,
  actor_name    text not null default '' check (char_length(actor_name) <= 120),
  -- [{ "k": que cambio, "from"?: antes, "to"?: despues }]
  changes       jsonb not null default '[]'::jsonb
                check (jsonb_typeof(changes) = 'array' and octet_length(changes::text) <= 20000),
  edit_count    integer not null default 1,
  first_at      timestamptz not null default now(),
  last_at       timestamptz not null default now()
);

create index if not exists card_activity_ws_idx on public.card_activity (workspace_id, last_at desc);
create index if not exists card_activity_group_idx
  on public.card_activity (workspace_id, node_id, actor_id, first_at desc);
create index if not exists card_activity_age_idx on public.card_activity (last_at);

alter table public.card_activity enable row level security;
revoke all on public.card_activity from anon, authenticated;
grant select on public.card_activity to authenticated;
grant all on public.card_activity to service_role;

drop policy if exists "card_activity_select" on public.card_activity;
create policy "card_activity_select" on public.card_activity
  for select to authenticated
  using (
    last_at > now() - interval '30 days'
    and private.card_rank_by_id(workspace_id, node_id) >= 1
  );

-- Imagenes incrustadas fuera del registro (y de la comparacion).
create or replace function private.strip_base64(data jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when data is null then null
    when position(';base64,' in data::text) = 0 then data
    else regexp_replace(data::text, '"data:[A-Za-z0-9.+/-]{1,80};base64,[A-Za-z0-9+/=]*"', '"[imagen]"', 'g')::jsonb
  end;
$$;

-- Valor corto y seguro para mostrar (NULL = no se muestra).
create or replace function private.activity_value(data jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case jsonb_typeof(data)
    when 'string' then case
      when (data #>> '{}') like '%;base64,%' then '[imagen]'
      else left(regexp_replace(data #>> '{}', '\s+', ' ', 'g'), 120)
    end
    when 'number' then left(data #>> '{}', 40)
    when 'boolean' then case when data = 'true'::jsonb then 'Sí' else 'No' end
    when 'null' then ''
  end;
$$;

create or replace function private.activity_change(key text, before jsonb, after jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'k', left(key, 80),
    'from', private.activity_value(before),
    'to', private.activity_value(after)
  ));
$$;

-- Que cambio entre dos versiones de una ficha (lista corta).
create or replace function private.card_diff(kind text, old_title text, new_title text, old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  before jsonb := private.strip_base64(coalesce(old_data, '{}'::jsonb));
  after  jsonb := private.strip_base64(coalesce(new_data, '{}'::jsonb));
  -- Estado interno, archivos y textos que ya salen por otra via.
  skip constant text[] := array[
    'downloadUrl', 'storagePath', 'checksum', 'errorMessage', 'status', 'uploadProgress',
    'contentVersion', 'lastModifiedMs', 'richTextHtml', 'contextFingerprint', 'messages', 'summary'
  ];
  out_list jsonb := '[]'::jsonb;
  item record;
begin
  if old_title is distinct from new_title then
    out_list := out_list || private.activity_change('title', to_jsonb(coalesce(old_title, '')), to_jsonb(coalesce(new_title, '')));
  end if;

  if kind = 'form-sheet-node' then
    for item in
      select coalesce(n.f ->> 'label', o.f ->> 'label', 'Campo') as label, o.f as was, n.f as now_is
        from (select e ->> 'id' as id, e as f, ord from jsonb_array_elements(
                case when jsonb_typeof(before -> 'fields') = 'array' then before -> 'fields' else '[]'::jsonb end
              ) with ordinality as t(e, ord)) o
        full join (select e ->> 'id' as id, e as f, ord from jsonb_array_elements(
                case when jsonb_typeof(after -> 'fields') = 'array' then after -> 'fields' else '[]'::jsonb end
              ) with ordinality as t(e, ord)) n on n.id = o.id
       where (o.f - 'needsReview') is distinct from (n.f - 'needsReview')
       order by coalesce(n.ord, o.ord)
       limit 12
    loop
      if item.was is null then
        out_list := out_list || jsonb_build_object('k', left(item.label, 80), 'add', true);
      elsif item.now_is is null then
        out_list := out_list || jsonb_build_object('k', left(item.label, 80), 'del', true);
      elsif item.was -> 'value' is distinct from item.now_is -> 'value' then
        out_list := out_list || private.activity_change(item.label, item.was -> 'value', item.now_is -> 'value');
      else
        out_list := out_list || jsonb_build_object('k', left(item.label, 80));
      end if;
    end loop;
    if before #> '{resolution,status}' is distinct from after #> '{resolution,status}' then
      out_list := out_list || private.activity_change('resolution', before #> '{resolution,status}', after #> '{resolution,status}');
    end if;
    before := before - 'fields' - 'resolution';
    after := after - 'fields' - 'resolution';
  elsif kind in ('budget-sheet-node', 'calc-latex-node') then
    for item in
      select coalesce(n.key, o.key) as address, o.value -> 'raw' as was, n.value -> 'raw' as now_is
        from (select * from jsonb_each(case when jsonb_typeof(before -> 'gridCells') = 'object' then before -> 'gridCells' else '{}'::jsonb end)) o
        full join (select * from jsonb_each(case when jsonb_typeof(after -> 'gridCells') = 'object' then after -> 'gridCells' else '{}'::jsonb end)) n
          on n.key = o.key
       where (o.value -> 'raw') is distinct from (n.value -> 'raw')
       order by length(coalesce(n.key, o.key)), coalesce(n.key, o.key)
       limit 12
    loop
      out_list := out_list || private.activity_change(item.address, coalesce(item.was, '""'::jsonb), coalesce(item.now_is, '""'::jsonb));
    end loop;
    before := before - 'gridCells';
    after := after - 'gridCells';
  end if;

  for item in
    select coalesce(n.key, o.key) as key, o.value as was, n.value as now_is
      from jsonb_each(before) o
      full join jsonb_each(after) n on n.key = o.key
     where o.value is distinct from n.value
       and coalesce(n.key, o.key) <> all (skip)
     order by 1
     limit 12
  loop
    out_list := out_list || private.activity_change(item.key, item.was, item.now_is);
  end loop;

  return (select coalesce(jsonb_agg(c order by ord), '[]'::jsonb)
            from jsonb_array_elements(out_list) with ordinality as t(c, ord) where ord <= 12);
end;
$$;

-- Une dos listas de cambios del mismo minuto: se conserva el «antes» original.
create or replace function private.merge_changes(earlier jsonb, later jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(m.c order by m.ord), '[]'::jsonb)
  from (
    select case
             when n.c is null then o.c
             when o.c is null then n.c
             when o.c ? 'from' then (n.c - 'from') || jsonb_build_object('from', o.c -> 'from')
             else n.c
           end as c,
           coalesce(o.ord, 1000 + n.ord) as ord
      from (select c, ord from jsonb_array_elements(earlier) with ordinality as t(c, ord)) o
      full join (select c, ord from jsonb_array_elements(later) with ordinality as t(c, ord)) n
        on n.c ->> 'k' = o.c ->> 'k'
     order by 2
     limit 12
  ) m
  -- Volvio a quedar como estaba: no es un cambio.
  where not (m.c ? 'from' and m.c ? 'to' and m.c -> 'from' = m.c -> 'to');
$$;

create or replace function private.log_card_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  diff jsonb;
  merged jsonb;
  recent record;
begin
  if auth.uid() is null then
    return null; -- SQL Editor / service role
  end if;
  diff := private.card_diff(new.type, old.title, new.title, old.payload, new.payload);
  if diff = '[]'::jsonb then
    return null;
  end if;

  select a.id, a.changes into recent
    from public.card_activity a
   where a.workspace_id = new.workspace_id and a.node_id = new.id and a.actor_id = auth.uid()
     and a.first_at > now() - interval '60 seconds'
   order by a.first_at desc
   limit 1
   for update;

  if found then
    merged := private.merge_changes(recent.changes, diff);
    if merged = '[]'::jsonb then
      delete from public.card_activity a where a.id = recent.id;
    else
      update public.card_activity a
         set changes = merged, edit_count = a.edit_count + 1, last_at = now(), node_title = left(new.title, 200)
       where a.id = recent.id;
    end if;
    return null;
  end if;

  insert into public.card_activity (workspace_id, node_id, node_type, node_title, actor_id, actor_name, changes)
  values (new.workspace_id, new.id, new.type, left(new.title, 200), auth.uid(),
          coalesce(public.profile_display_name(auth.uid()), ''), diff);
  -- Retencion: cada alta se lleva lo caducado (de cualquier espacio), por lotes.
  delete from public.card_activity a
   where a.id in (select b.id from public.card_activity b
                   where b.last_at < now() - interval '30 days' order by b.last_at limit 200);
  return null;
exception when others then
  raise warning 'card_activity: %', sqlerrm;
  return null; -- El registro nunca impide guardar la ficha.
end;
$$;

revoke all on function private.strip_base64(jsonb) from public, anon, authenticated;
revoke all on function private.activity_value(jsonb) from public, anon, authenticated;
revoke all on function private.activity_change(text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.card_diff(text, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.merge_changes(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.log_card_activity() from public, anon, authenticated;

drop trigger if exists workspace_nodes_log_activity on public.workspace_nodes;
create trigger workspace_nodes_log_activity
  after update on public.workspace_nodes
  for each row
  when (old.payload is distinct from new.payload or old.title is distinct from new.title)
  execute function private.log_card_activity();

-- ============================================================================
-- 26. (Bloque 3 · feat/scheduled-messages) MENSAJES PROGRAMADOS
--     · workspace_chat_messages.visible_at: hasta esa hora solo lo lee su autor
--       (la RLS, no la app, es la que lo oculta). Sin programar, es la de envio.
--     · next_scheduled_at(ws): SOLO la fecha del proximo mensaje programado del
--       espacio (ni autor ni texto), para que cada cliente relea el chat a esa
--       hora. Las menciones se avisan al leerlo, nunca antes.
--     · Hasta 90 dias de antelacion y 20 pendientes por persona y espacio. Las
--       alertas de la IA no se programan. No se editan: se borran.
--     La politica workspace_chat_select y la funcion workspace_chat_fill_author
--     de esta seccion SUSTITUYEN a las de §18.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workspace_chat_messages' and column_name = 'visible_at'
  ) then
    alter table public.workspace_chat_messages add column visible_at timestamptz not null default now();
    -- Los mensajes que ya existian conservan su hora (el chat se ordena por ella).
    alter table public.workspace_chat_messages disable trigger workspace_chat_block_update;
    update public.workspace_chat_messages set visible_at = created_at;
    alter table public.workspace_chat_messages enable trigger workspace_chat_block_update;
  end if;
end;
$$;

create index if not exists workspace_chat_messages_visible_idx
  on public.workspace_chat_messages (workspace_id, visible_at desc);

-- Quien sale del espacio se lleva lo que tenia programado.
create or replace function private.drop_scheduled_of_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.workspace_chat_messages m
   where m.workspace_id = old.workspace_id and m.author_id = old.user_id and m.visible_at > now();
  return null;
end;
$$;
revoke all on function private.drop_scheduled_of_member() from public, anon, authenticated;

drop trigger if exists workspace_members_drop_scheduled on public.workspace_members;
create trigger workspace_members_drop_scheduled
  after delete on public.workspace_members
  for each row execute function private.drop_scheduled_of_member();

-- Igual que §18 (autor, nombre y area de la sesion) y, ademas, la programacion.
create or replace function public.workspace_chat_fill_author()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pending integer;
begin
  if auth.uid() is null then
    return new; -- SQL Editor / service role
  end if;
  new.author_id := auth.uid();
  new.author_name := coalesce(public.profile_display_name(auth.uid()), '');
  new.author_area := coalesce(
    (select nullif(btrim(m.work_area), '') from public.workspace_members m
      where m.workspace_id = new.workspace_id and m.user_id = auth.uid()),
    (select nullif(btrim(w.owner_work_area), '') from public.workspaces w
      where w.id = new.workspace_id and w.owner_id = auth.uid()),
    ''
  );
  new.created_at := now();
  if new.kind <> 'message' or new.visible_at is null or new.visible_at <= now() then
    new.visible_at := now();
  elsif new.visible_at > now() + interval '90 days' then
    raise exception 'Un mensaje se programa con 90 días de antelación como máximo.' using errcode = '22023';
  else
    -- Serializa las altas de la misma persona: el tope no se salta en paralelo.
    perform pg_advisory_xact_lock(hashtext('andros-chat-sched:' || new.workspace_id::text || auth.uid()::text));
    select count(*) into pending from public.workspace_chat_messages m
      where m.workspace_id = new.workspace_id and m.author_id = auth.uid() and m.visible_at > now();
    if pending >= 20 then
      raise exception 'Ya tienes 20 mensajes programados en este espacio.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

drop policy if exists "workspace_chat_select" on public.workspace_chat_messages;
create policy "workspace_chat_select" on public.workspace_chat_messages
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and (visible_at <= now() or author_id = (select auth.uid()))
  );

create or replace function private.next_scheduled_at(ws uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select min(m.visible_at)
  from public.workspace_chat_messages m
  where m.workspace_id = ws and m.visible_at > now() and public.is_workspace_member(ws);
$$;

create or replace function public.next_scheduled_at(ws uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$ select private.next_scheduled_at(ws); $$;

revoke all on function private.next_scheduled_at(uuid) from public, anon;
revoke all on function public.next_scheduled_at(uuid) from public, anon;
grant execute on function private.next_scheduled_at(uuid) to authenticated;
grant execute on function public.next_scheduled_at(uuid) to authenticated;

-- ============================================================================
-- 27. (Bloque 3 · feat/public-forms) FORMULARIOS PUBLICOS
--     Enlace /form/<token> para que cualquier persona, sin cuenta, responda una
--     Ficha (form-sheet-node).
--     · form_links: el token (256 bits) se genera en el navegador de quien lo
--       comparte y NUNCA llega a la base: solo su hash SHA-256. Caduca, tiene un
--       maximo de respuestas y se puede revocar.
--     · form_submissions: las respuestas. Tabla propia: guardar el lienzo no la
--       toca, y borrar o deshacer la ficha tampoco. Sin IP ni datos del equipo.
--     · anon y authenticated no leen formularios por token ni escriben
--       respuestas: read_form y submit_form solo las ejecuta service_role, desde
--       el servidor de Andros.
--     · submit_form cuenta de forma atomica: nunca pasa del maximo.
--     · El enlace deja de funcionar si quien lo creo ya no puede editar la ficha,
--       si la ficha se borra o si pasa a ser restringida (salvo enlace del dueno).
--     · Las respuestas solo las ven quienes pueden editar la ficha.
--     Idempotente: se puede ejecutar varias veces sin perder datos.
-- ============================================================================
create table if not exists public.form_links (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  -- Sin FK a la ficha: «Deshacer» un borrado no pierde el enlace ni las respuestas.
  node_id           text not null check (char_length(node_id) between 1 and 120),
  created_by        uuid references auth.users (id) on delete set null,
  token_hash        text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at        timestamptz not null,
  max_submissions   integer not null check (max_submissions between 1 and 1000),
  submission_count  integer not null default 0 check (submission_count >= 0 and submission_count <= max_submissions),
  revoked_at        timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists form_links_card_idx on public.form_links (workspace_id, node_id, created_at desc);

create table if not exists public.form_submissions (
  id            uuid primary key default gen_random_uuid(),
  link_id       uuid references public.form_links (id) on delete set null,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  node_id       text not null,
  -- [{ "id", "label", "type", "unit"?, "value" }]: con la etiqueta de entonces.
  answers       jsonb not null check (jsonb_typeof(answers) = 'array' and octet_length(answers::text) <= 200000),
  submitted_at  timestamptz not null default now()
);

create index if not exists form_submissions_card_idx
  on public.form_submissions (workspace_id, node_id, submitted_at desc);

alter table public.form_links enable row level security;
alter table public.form_submissions enable row level security;

-- El hash del token no se lee desde el navegador (tampoco el dueno).
revoke all on public.form_links from anon, authenticated;
grant select (
  id, workspace_id, node_id, created_by, expires_at, max_submissions, submission_count, revoked_at, created_at
) on public.form_links to authenticated;
grant all on public.form_links to service_role;

revoke all on public.form_submissions from anon, authenticated;
grant select, delete on public.form_submissions to authenticated;
grant all on public.form_submissions to service_role;

drop policy if exists "form_links_select" on public.form_links;
create policy "form_links_select" on public.form_links
  for select to authenticated
  using (private.card_rank_by_id(workspace_id, node_id) >= 4);

drop policy if exists "form_submissions_select" on public.form_submissions;
create policy "form_submissions_select" on public.form_submissions
  for select to authenticated
  using (private.card_rank_by_id(workspace_id, node_id) >= 4);

drop policy if exists "form_submissions_delete" on public.form_submissions;
create policy "form_submissions_delete" on public.form_submissions
  for delete to authenticated
  using (private.card_rank_by_id(workspace_id, node_id) >= 4);

-- ----------------------------------------------------------------------------
-- Crear y revocar (con la sesion de quien edita la ficha)
-- ----------------------------------------------------------------------------
create or replace function private.create_form_link(
  ws uuid, node text, hash text, expires timestamptz, max_answers integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  card record;
  new_id uuid;
  my_rank integer;
begin
  select n.type, n.visibility, n.access_mode, n.payload ? 'resolution' as is_resolution into card
    from public.workspace_nodes n where n.workspace_id = ws and n.id = node
    for share;
  if not found then
    raise exception 'La ficha todavía no se guardó en la nube.' using errcode = 'P0002';
  end if;
  my_rank := private.card_rank(ws, node, card.visibility, card.access_mode);
  if auth.uid() is null or my_rank < 4 then
    raise exception 'No puedes compartir esta ficha como formulario.' using errcode = '42501';
  end if;
  if card.visibility = 'restricted' and my_rank < 5 then
    raise exception 'Solo el dueño puede compartir una ficha restringida como formulario.' using errcode = '42501';
  end if;
  if card.type <> 'form-sheet-node' or card.is_resolution then
    raise exception 'Solo las Fichas se comparten como formulario.' using errcode = '22023';
  end if;
  if hash is null or hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Token no válido.' using errcode = '22023';
  end if;
  if expires is null or expires < now() + interval '5 minutes' or expires > now() + interval '366 days' then
    raise exception 'La caducidad va de 5 minutos a un año.' using errcode = '22023';
  end if;
  if max_answers is null or max_answers < 1 or max_answers > 1000 then
    raise exception 'El máximo de respuestas va de 1 a 1000.' using errcode = '22023';
  end if;
  if (select count(*) from public.form_links l
       where l.workspace_id = ws and l.node_id = node and l.revoked_at is null and l.expires_at > now()) >= 10 then
    raise exception 'Esta ficha ya tiene 10 enlaces activos. Desactiva alguno.' using errcode = '22023';
  end if;
  insert into public.form_links (workspace_id, node_id, created_by, token_hash, expires_at, max_submissions)
  values (ws, node, auth.uid(), hash, expires, max_answers)
  returning id into new_id;
  return new_id;
end;
$$;

create or replace function private.revoke_form_link(link uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.form_links l
     set revoked_at = now()
   where l.id = link and l.revoked_at is null and auth.uid() is not null
     and private.card_rank_by_id(l.workspace_id, l.node_id) >= 4;
  return found;
end;
$$;

-- ----------------------------------------------------------------------------
-- Leer y responder (SOLO service_role)
-- ----------------------------------------------------------------------------
-- Enlace vivo con su ficha: existe, sin revocar, y quien lo creo aun la edita.
create or replace function private.live_form_link(hash text)
returns table (
  link_id uuid, ws uuid, node text, title text, fields jsonb,
  expires_at timestamptz, max_submissions integer, submission_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select l.id, l.workspace_id, l.node_id, n.title,
         case when jsonb_typeof(n.payload -> 'fields') = 'array' then n.payload -> 'fields' else '[]'::jsonb end,
         l.expires_at, l.max_submissions, l.submission_count
    from public.form_links l
    join public.workspaces w on w.id = l.workspace_id
    join public.workspace_nodes n on n.workspace_id = l.workspace_id and n.id = l.node_id
    left join public.workspace_members m on m.workspace_id = w.id and m.user_id = l.created_by
    left join public.card_grants g
      on g.workspace_id = w.id and g.node_id = n.id and g.user_id = l.created_by
   where l.token_hash = hash
     and hash ~ '^[0-9a-f]{64}$'
     and l.revoked_at is null
     and n.type = 'form-sheet-node'
     and not (n.payload ? 'resolution')
     and (
       w.owner_id = l.created_by
       or (
         m.role = 'editor'
         and n.visibility = 'space'
         and n.access_mode <> 'owner'
         and coalesce(g.level, case when n.access_mode = 'role' then 'edit' else n.access_mode end) = 'edit'
       )
     );
$$;

-- Estructura publica del formulario: titulo y campos, NUNCA valores ni fotos.
create or replace function private.read_form(hash text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when f.expires_at <= now() then jsonb_build_object('status', 'expired')
    when f.submission_count >= f.max_submissions then jsonb_build_object('status', 'full')
    else jsonb_build_object(
      'status', 'open',
      'title', left(f.title, 200),
      'fields', coalesce((
        select jsonb_agg(
          jsonb_strip_nulls(jsonb_build_object(
            'id', e -> 'id', 'fieldKey', e -> 'fieldKey', 'label', e -> 'label', 'type', e -> 'type',
            'unit', e -> 'unit', 'options', e -> 'options'
          )) order by ord)
        from jsonb_array_elements(f.fields) with ordinality as t(e, ord)
        where e ->> 'type' in ('text', 'textarea', 'number', 'date', 'checkbox', 'select')
      ), '[]'::jsonb)
    )
  end
  from private.live_form_link(hash) f;
$$;

-- Guarda una respuesta. Devuelve 'ok', 'closed', 'expired', 'full' o 'invalid'.
create or replace function private.submit_form(hash text, vals jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  form record;
  field jsonb;
  val jsonb;
  kind text;
  answers jsonb := '[]'::jsonb;
  known integer := 0;
  filled integer := 0;
  ok boolean;
begin
  if vals is null or jsonb_typeof(vals) <> 'object' or octet_length(vals::text) > 100000 then
    return 'invalid';
  end if;
  select * into form from private.live_form_link(hash);
  if not found then
    return 'closed';
  end if;
  if form.expires_at <= now() then
    return 'expired';
  end if;

  for field in
    select e from jsonb_array_elements(form.fields) with ordinality as t(e, ord)
     where e ->> 'type' in ('text', 'textarea', 'number', 'date', 'checkbox', 'select')
     order by ord
  loop
    kind := field ->> 'type';
    val := vals -> (field ->> 'id');
    if vals ? (field ->> 'id') then
      known := known + 1;
      ok := case kind
        when 'checkbox' then jsonb_typeof(val) = 'boolean'
        when 'number' then jsonb_typeof(val) in ('number', 'null')
        when 'date' then jsonb_typeof(val) = 'string' and (val #>> '{}') ~ '^(\d{4}-\d{2}-\d{2})?$'
        when 'select' then jsonb_typeof(val) = 'string'
          and ((val #>> '{}') = '' or coalesce(field -> 'options', '[]'::jsonb) @> jsonb_build_array(val))
        else jsonb_typeof(val) = 'string' and char_length(val #>> '{}') <= 4000
      end;
      if ok is not true then
        return 'invalid';
      end if;
      if val not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb) and btrim(val #>> '{}') <> '' then
        filled := filled + 1;
      end if;
    end if;
    answers := answers || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', field -> 'id', 'label', field -> 'label', 'type', kind, 'unit', field -> 'unit'
    )) || jsonb_build_object('value', coalesce(val, 'null'::jsonb)));
  end loop;
  -- Claves que no son campos del formulario, o un envio vacio.
  if known <> (select count(*) from jsonb_object_keys(vals)) or filled = 0 then
    return 'invalid';
  end if;

  -- Cuota atomica: dos envios a la vez nunca pasan del maximo.
  update public.form_links l
     set submission_count = l.submission_count + 1
   where l.id = form.link_id and l.revoked_at is null and l.expires_at > now()
     and l.submission_count < l.max_submissions;
  if not found then
    return case
      when exists (select 1 from public.form_links l where l.id = form.link_id and l.revoked_at is not null) then 'closed'
      when exists (select 1 from public.form_links l where l.id = form.link_id and l.expires_at <= now()) then 'expired'
      else 'full'
    end;
  end if;
  insert into public.form_submissions (link_id, workspace_id, node_id, answers)
  values (form.link_id, form.ws, form.node, answers);
  return 'ok';
end;
$$;

revoke all on function private.create_form_link(uuid, text, text, timestamptz, integer) from public, anon;
revoke all on function private.revoke_form_link(uuid) from public, anon;
grant execute on function private.create_form_link(uuid, text, text, timestamptz, integer) to authenticated;
grant execute on function private.revoke_form_link(uuid) to authenticated;
revoke all on function private.live_form_link(text) from public, anon, authenticated;
revoke all on function private.read_form(text) from public, anon, authenticated;
revoke all on function private.submit_form(text, jsonb) from public, anon, authenticated;
grant execute on function private.read_form(text) to service_role;
grant execute on function private.submit_form(text, jsonb) to service_role;

-- Puertas de la API (sin privilegios propios: toda la logica vive en private).
create or replace function public.create_form_link(
  ws uuid, node text, hash text, expires timestamptz, max_answers integer
)
returns uuid
language sql
volatile
set search_path = ''
as $$ select private.create_form_link(ws, node, hash, expires, max_answers); $$;

create or replace function public.revoke_form_link(link uuid)
returns boolean
language sql
volatile
set search_path = ''
as $$ select private.revoke_form_link(link); $$;

create or replace function public.read_form(hash text)
returns jsonb
language sql
stable
set search_path = ''
as $$ select private.read_form(hash); $$;

create or replace function public.submit_form(hash text, vals jsonb)
returns text
language sql
volatile
set search_path = ''
as $$ select private.submit_form(hash, vals); $$;

revoke all on function public.create_form_link(uuid, text, text, timestamptz, integer) from public, anon;
revoke all on function public.revoke_form_link(uuid) from public, anon;
grant execute on function public.create_form_link(uuid, text, text, timestamptz, integer) to authenticated;
grant execute on function public.revoke_form_link(uuid) to authenticated;
revoke all on function public.read_form(text) from public, anon, authenticated;
revoke all on function public.submit_form(text, jsonb) from public, anon, authenticated;
grant execute on function public.read_form(text) to service_role;
grant execute on function public.submit_form(text, jsonb) to service_role;
