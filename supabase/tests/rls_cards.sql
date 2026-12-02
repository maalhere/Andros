-- ============================================================================
-- ANDROS — PRUEBAS DE RLS (permisos por ficha y Bloque 3)
--
-- Simula personas reales con `set local role` + `request.jwt.claims` y comprueba
-- qué puede ver y hacer cada una. TODO ocurre dentro de una transacción que
-- termina en ROLLBACK: no deja usuarios, espacios ni cambios.
--
-- Cómo usarlo (Supabase → SQL Editor → New query):
--   · Con la sección ya aplicada: pega este archivo y pulsa Run.
--   · ANTES de aplicarla (ensayo): pega primero `begin;`, después las secciones
--     §24 en adelante de schema.sql y al final este archivo. El ROLLBACK del
--     final también deshace el esquema, así que la base queda como estaba.
-- Si algo falla, el editor muestra «RLS ✗ …» con el nombre de la prueba. Si todo
-- va bien, la última consulta devuelve «todas las pruebas pasaron».
-- ============================================================================
begin;

create schema rls_test;
grant usage on schema rls_test to anon, authenticated, service_role;

-- Actúa como una persona con sesión (hasta el siguiente cambio de rol).
create function rls_test.login(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create function rls_test.login_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('role', 'anon', true);
end $$;

create function rls_test.login_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('role', 'service_role', true);
end $$;

create function rls_test.ok(label text, condition boolean) returns void language plpgsql as $$
begin
  if condition is not true then
    raise exception 'RLS ✗ %', label;
  end if;
end $$;

-- La sentencia debe FALLAR (o no tocar ninguna fila).
create function rls_test.denied(label text, statement text) returns void language plpgsql as $$
declare
  touched bigint;
  failed boolean := false;
begin
  begin
    execute statement;
    get diagnostics touched = row_count;
  exception when others then
    failed := true;
  end;
  if not failed and touched > 0 then
    raise exception 'RLS ✗ % (se permitió: % filas)', label, touched;
  end if;
end $$;

-- La sentencia debe tocar al menos una fila.
create function rls_test.allowed(label text, statement text) returns void language plpgsql as $$
declare
  touched bigint;
begin
  begin
    execute statement;
    get diagnostics touched = row_count;
  exception when others then
    raise exception 'RLS ✗ % (%)', label, sqlerrm;
  end;
  if touched < 1 then
    raise exception 'RLS ✗ % (0 filas)', label;
  end if;
end $$;

grant execute on all functions in schema rls_test to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Personas y espacio de prueba
-- ----------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000001', 'rls-dueno@example.invalid'),
  ('a0000000-0000-4000-8000-000000000002', 'rls-editora@example.invalid'),
  ('a0000000-0000-4000-8000-000000000003', 'rls-editor2@example.invalid'),
  ('a0000000-0000-4000-8000-000000000004', 'rls-comentarista@example.invalid'),
  ('a0000000-0000-4000-8000-000000000005', 'rls-lectora@example.invalid'),
  ('a0000000-0000-4000-8000-000000000006', 'rls-ajeno@example.invalid');

insert into public.workspaces (id, owner_id, name, public_share_enabled, public_share_token) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'RLS', true,
   'rls_test_token_rls_test_token_0001');

insert into public.workspace_members (workspace_id, user_id, role) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'editor'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'editor'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000004', 'commenter'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000005', 'viewer');

insert into public.workspace_nodes (workspace_id, id, owner_id, type, title, payload) values
  ('b0000000-0000-4000-8000-000000000001', 'libre', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'Libre', '{"textBlocks":[]}'),
  ('b0000000-0000-4000-8000-000000000001', 'secreta', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'Secreta', '{"textBlocks":[{"text":"sueldos"}]}'),
  ('b0000000-0000-4000-8000-000000000001', 'archivo', 'a0000000-0000-4000-8000-000000000001', 'file-node', 'Contrato',
   '{"storagePath":"a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/otra-carpeta/contrato.pdf"}'),
  ('b0000000-0000-4000-8000-000000000001', 'ficha', 'a0000000-0000-4000-8000-000000000001', 'form-sheet-node', 'Ficha',
   '{"category":"General","fields":[
      {"id":"f1","type":"text","label":"Nombre","fieldKey":"nombre","value":""},
      {"id":"f2","type":"number","label":"Peso","fieldKey":"peso","value":null},
      {"id":"f3","type":"select","label":"Estado","fieldKey":"estado","value":"","options":["Listo","Pendiente"]},
      {"id":"f4","type":"photo","label":"Foto","fieldKey":"foto","value":null,"photos":[]},
      {"id":"f5","type":"date","label":"Fecha","fieldKey":"fecha","value":""}],"attachments":[]}'),
  ('b0000000-0000-4000-8000-000000000001', 'presupuesto', 'a0000000-0000-4000-8000-000000000001', 'budget-sheet-node', 'Presupuesto',
   '{"columns":[{"label":"Concepto","format":"text","total":false},{"label":"Cant.","format":"number","total":false},{"label":"Total","format":"currency","total":true,"formula":"=B1*2+SI(A1=\"A1\";1;0)"}],
     "gridCells":{"A1":{"raw":"Renta","computed":"Renta"},"B1":{"raw":"3","computed":"3"},"C1":{"raw":"=B1*2","computed":"6"}},"rows":8,"currency":"USD"}');

insert into public.workspace_connections (workspace_id, id, owner_id, from_node_id, to_node_id, from_port, to_port, label) values
  ('b0000000-0000-4000-8000-000000000001', 'cable', 'a0000000-0000-4000-8000-000000000001', 'libre', 'secreta', 'right', 'left', 'etiqueta secreta');
insert into public.workspace_comments (workspace_id, node_id, author_id, body) values
  ('b0000000-0000-4000-8000-000000000001', 'secreta', 'a0000000-0000-4000-8000-000000000001', 'hilo secreto');

-- ----------------------------------------------------------------------------
-- 1. Sin reglas: todo sigue como siempre (según el rol)
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.ok('editora ve las 5 fichas sin reglas', (select count(*) = 5 from public.workspace_nodes where workspace_id = 'b0000000-0000-4000-8000-000000000001'));
select rls_test.allowed('editora edita una ficha sin reglas', $$update public.workspace_nodes set title = 'Libre 2' where id = 'libre'$$);
select rls_test.denied('editora NO cambia la visibilidad', $$update public.workspace_nodes set visibility = 'restricted' where id = 'libre'$$);
select rls_test.denied('editora NO cambia el modo', $$update public.workspace_nodes set access_mode = 'view' where id = 'libre'$$);
select rls_test.denied('editora NO crea fichas restringidas', $$insert into public.workspace_nodes (workspace_id, id, owner_id, type, visibility) values ('b0000000-0000-4000-8000-000000000001', 'x1', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'restricted')$$);
select rls_test.denied('editora NO usa set_card_access', $$select public.set_card_access('b0000000-0000-4000-8000-000000000001', 'libre', 'space', 'view', '[]')$$);
select rls_test.denied('editora NO escribe card_grants', $$insert into public.card_grants values ('b0000000-0000-4000-8000-000000000001', 'libre', 'a0000000-0000-4000-8000-000000000002', 'edit')$$);
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.ok('lectora ve las fichas', (select count(*) = 5 from public.workspace_nodes where workspace_id = 'b0000000-0000-4000-8000-000000000001'));
select rls_test.denied('lectora NO edita', $$update public.workspace_nodes set title = 'x' where id = 'libre'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('ajeno no ve nada', (select count(*) = 0 from public.workspace_nodes where workspace_id = 'b0000000-0000-4000-8000-000000000001'));

-- ----------------------------------------------------------------------------
-- 2. Ficha restringida: solo el dueño y quien tiene permiso
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('el dueño restringe y da permiso a la editora', (
  select jsonb_array_length(public.set_card_access('b0000000-0000-4000-8000-000000000001', 'secreta', 'restricted', 'role',
    '[{"user_id":"a0000000-0000-4000-8000-000000000002","level":"view"},{"user_id":"a0000000-0000-4000-8000-000000000006","level":"edit"}]') -> 'grants') = 1));
select rls_test.ok('un ajeno al espacio no puede recibir permiso', (select count(*) = 1 from public.card_grants where node_id = 'secreta'));
select rls_test.ok('el dueño restringe el archivo', (select public.set_card_access('b0000000-0000-4000-8000-000000000001', 'archivo', 'restricted', 'role', '[]') is not null));
select rls_test.ok('el dueño sigue viendo todo', (select count(*) = 5 from public.workspace_nodes where workspace_id = 'b0000000-0000-4000-8000-000000000001'));

select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.ok('editora con permiso «ver» ve la restringida', exists (select 1 from public.workspace_nodes where id = 'secreta'));
select rls_test.ok('editora ve solo SU permiso', (select count(*) = 1 from public.card_grants));
select rls_test.denied('editora con «ver» NO la edita', $$update public.workspace_nodes set title = 'hackeada' where id = 'secreta'$$);
select rls_test.denied('editora con «ver» NO la mueve', $$update public.workspace_nodes set position_x = 99 where id = 'secreta'$$);
select rls_test.denied('editora con «ver» NO la borra', $$delete from public.workspace_nodes where id = 'secreta'$$);
select rls_test.denied('editora con «ver» NO la pisa con un upsert', $$insert into public.workspace_nodes (workspace_id, id, owner_id, type, title) values ('b0000000-0000-4000-8000-000000000001', 'secreta', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'x') on conflict (workspace_id, id) do update set title = excluded.title$$);
select rls_test.denied('editora con «ver» NO comenta en ella', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'secreta', 'hola')$$);
select rls_test.ok('editora con «ver» lee su hilo y su cable', (select count(*) = 1 from public.workspace_comments where node_id = 'secreta') and (select count(*) = 1 from public.workspace_connections where id = 'cable'));
select rls_test.denied('editora NO se sube el permiso', $$update public.card_grants set level = 'edit' where node_id = 'secreta'$$);

select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('editor sin permiso NO ve la restringida', not exists (select 1 from public.workspace_nodes where id in ('secreta', 'archivo')));
select rls_test.ok('ni su cable (ni la etiqueta)', not exists (select 1 from public.workspace_connections where id = 'cable'));
select rls_test.ok('ni sus comentarios', not exists (select 1 from public.workspace_comments where node_id = 'secreta'));
select rls_test.ok('ni sus permisos', not exists (select 1 from public.card_grants));
select rls_test.denied('ni la edita a ciegas', $$update public.workspace_nodes set title = 'x' where id = 'secreta'$$);
select rls_test.denied('ni la pisa con un upsert a ciegas', $$insert into public.workspace_nodes (workspace_id, id, owner_id, type, title) values ('b0000000-0000-4000-8000-000000000001', 'secreta', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'x') on conflict (workspace_id, id) do update set title = excluded.title$$);
select rls_test.denied('ni la borra a ciegas', $$delete from public.workspace_nodes where id = 'secreta'$$);
select rls_test.denied('ni tiende un cable hacia ella', $$insert into public.workspace_connections (workspace_id, id, owner_id, from_node_id, to_node_id, from_port, to_port) values ('b0000000-0000-4000-8000-000000000001', 'c2', 'a0000000-0000-4000-8000-000000000001', 'libre', 'secreta', 'right', 'left')$$);
select rls_test.denied('ni comenta en ella', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'secreta', 'hola')$$);
select rls_test.ok('ni lee su archivo del bucket por la ruta guardada', not public.can_read_workspace_file('a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/otra-carpeta/contrato.pdf'));
select rls_test.ok('ni por la carpeta de la ficha', not public.can_read_workspace_file('a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/archivo/v1.pdf'));
select rls_test.ok('los demás archivos del espacio sí', public.can_read_workspace_file('a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/libre/plano.pdf'));
select rls_test.ok('una ruta rara no rompe la función', not public.can_read_workspace_file('a/------------------------------------/b/c'));
select rls_test.denied('la tabla de fichas restringidas borradas no se lee', $$select * from private.deleted_restricted_cards$$);

select rls_test.login_anon();
select rls_test.ok('Vista Invitado sin fichas restringidas', (
  select jsonb_array_length(b -> 'nodes') = 3 and b::text not like '%secreta%' and b::text not like '%Contrato%' and b::text not like '%sueldos%'
    and jsonb_array_length(b -> 'connections') = 0
  from (select public.get_public_workspace('rls_test_token_rls_test_token_0001') b) t));
select rls_test.denied('anon no lee nodos', $$select 1 from public.workspace_nodes$$);
select rls_test.denied('anon no lee permisos', $$select 1 from public.card_grants$$);
select rls_test.denied('anon no llena fichas', $$select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'ficha', '{"f1":"x"}')$$);

-- El permiso se va con la persona.
reset role;
delete from public.workspace_members where user_id = 'a0000000-0000-4000-8000-000000000002';
select rls_test.ok('al salir del espacio se borran sus permisos', not exists (select 1 from public.card_grants where user_id = 'a0000000-0000-4000-8000-000000000002'));
insert into public.workspace_members (workspace_id, user_id, role) values ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'editor');
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.ok('al volver no recupera el acceso', not exists (select 1 from public.workspace_nodes where id = 'secreta'));

-- ----------------------------------------------------------------------------
-- 3. Solo ver · Solo comentar · Bloqueo del dueño · excepciones
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('modo «Solo comentar»', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'libre', 'space', 'comment', '[{"user_id":"a0000000-0000-4000-8000-000000000003","level":"edit"},{"user_id":"a0000000-0000-4000-8000-000000000005","level":"edit"}]') is not null);
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.denied('«Solo comentar»: la editora no edita', $$update public.workspace_nodes set title = 'x' where id = 'libre'$$);
select rls_test.allowed('«Solo comentar»: la editora comenta', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'libre', 'ok')$$);
select rls_test.denied('«Solo comentar»: la editora no borra', $$delete from public.workspace_nodes where id = 'libre'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.allowed('la excepción «editar» sí edita', $$update public.workspace_nodes set title = 'Por excepción' where id = 'libre'$$);
select rls_test.denied('pero no borra una ficha con reglas', $$delete from public.workspace_nodes where id = 'libre'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.denied('una excepción nunca da más que el rol (Solo lectura)', $$update public.workspace_nodes set title = 'x' where id = 'libre'$$);
select rls_test.denied('ni deja comentar a Solo lectura', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'libre', 'x')$$);

select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('modo «Solo ver»', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'libre', 'space', 'view', '[]') is not null);
select rls_test.login('a0000000-0000-4000-8000-000000000004');
select rls_test.denied('«Solo ver»: la comentarista no comenta', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'libre', 'x')$$);
select rls_test.ok('«Solo ver»: la comentarista la ve', exists (select 1 from public.workspace_nodes where id = 'libre'));

select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('modo «Bloqueo del dueño»', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'libre', 'space', 'owner', '[{"user_id":"a0000000-0000-4000-8000-000000000003","level":"edit"}]') is not null);
select rls_test.allowed('el dueño sí edita su ficha bloqueada', $$update public.workspace_nodes set title = 'Bloqueada' where id = 'libre'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.denied('bloqueada: ni con excepción «editar»', $$update public.workspace_nodes set title = 'x' where id = 'libre'$$);
select rls_test.allowed('bloqueada: se puede comentar', $$insert into public.workspace_comments (workspace_id, node_id, body) values ('b0000000-0000-4000-8000-000000000001', 'libre', 'ok')$$);

-- ----------------------------------------------------------------------------
-- 4. «Solo llenar contenido»
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.denied('«Solo llenar» no vale en un cuaderno', $$select public.set_card_access('b0000000-0000-4000-8000-000000000001', 'libre', 'space', 'fill', '[]')$$);
select rls_test.ok('«Solo llenar» en Ficha y Presupuesto', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'ficha', 'space', 'fill', '[]') is not null
  and public.set_card_access('b0000000-0000-4000-8000-000000000001', 'presupuesto', 'space', 'fill', '[]') is not null);
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.denied('llenar: no edita la estructura por la tabla', $$update public.workspace_nodes set payload = '{}' where id = 'ficha'$$);
select rls_test.ok('llenar: aplica valores válidos y rechaza el resto', (
  select (r -> 'applied') @> '["f1","f2","f3","f5"]' and jsonb_array_length(r -> 'applied') = 4
     and (r -> 'rejected') @> '["f4","nuevo"]' and jsonb_array_length(r -> 'rejected') = 2
  from (select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'ficha',
    '{"f1":"Ana","f2":61.5,"f3":"Listo","f4":[{"src":"x"}],"f5":"2026-12-01","nuevo":"x"}') r) t));
select rls_test.ok('llenar: solo cambió el valor', (
  select payload #>> '{fields,0,value}' = 'Ana' and payload #>> '{fields,0,label}' = 'Nombre' and (payload #>> '{fields,1,value}')::numeric = 61.5
     and jsonb_array_length(payload -> 'fields') = 5 and payload #> '{fields,3,photos}' = '[]'
  from public.workspace_nodes where id = 'ficha'));
select rls_test.ok('llenar: una opción que no existe, una fecha rara y un número en texto se rechazan', (
  select jsonb_array_length(r -> 'applied') = 0 and jsonb_array_length(r -> 'rejected') = 3
  from (select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'ficha', '{"f2":"61","f3":"Otro","f5":"ayer"}') r) t));
select rls_test.ok('llenar: celdas sí; fórmulas propias, celdas con fórmula y fuera de rango no', (
  select (r -> 'applied') @> '["A2","B1"]' and jsonb_array_length(r -> 'applied') = 2 and jsonb_array_length(r -> 'rejected') = 5
  from (select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'presupuesto',
    '{"A2":"Comida","B1":"5","B2":"=1+1","C1":"99","D1":"x","A9":"x","AA1":"x"}') r) t));
select rls_test.ok('llenar: la fórmula automática de la columna entra en una fila nueva', (
  select (r -> 'applied') @> '["C2"]' from (select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'presupuesto',
    '{"C2":"=B2*2+SI(A2=\"A1\";1;0)"}') r) t));
select rls_test.ok('llenar: y sale al vaciarla', (
  select (r -> 'applied') @> '["C2"]' from (select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'presupuesto', '{"C2":""}') r) t));
select rls_test.ok('llenar: y el presupuesto queda como debe', (select not (payload -> 'gridCells' ? 'C2') and payload #>> '{gridCells,B1,raw}' = '5' from public.workspace_nodes where id = 'presupuesto'));
select rls_test.denied('llenar: otro tipo de ficha no', $$select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'libre', '{"a":"b"}')$$);
select rls_test.denied('llenar: una ficha que no ve tampoco', $$select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'secreta', '{"a":"b"}')$$);
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.denied('llenar: Solo lectura no', $$select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'ficha', '{"f1":"x"}')$$);
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.denied('llenar: ajeno al espacio no', $$select public.fill_card_values('b0000000-0000-4000-8000-000000000001', 'ficha', '{"f1":"x"}')$$);

-- ----------------------------------------------------------------------------
-- 5. Borrar y deshacer una ficha restringida no la destapa
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.allowed('el dueño borra la restringida', $$delete from public.workspace_nodes where id = 'secreta'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('su hilo sigue oculto tras borrarla', not exists (select 1 from public.workspace_comments where node_id = 'secreta'));
select rls_test.ok('y sus archivos también', not public.can_read_workspace_file('a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/secreta/x.pdf'));
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('el dueño sí ve el hilo', exists (select 1 from public.workspace_comments where node_id = 'secreta'));
select rls_test.allowed('deshacer: el dueño la recrea restringida', $$insert into public.workspace_nodes (workspace_id, id, owner_id, type, title, visibility) values ('b0000000-0000-4000-8000-000000000001', 'secreta', 'a0000000-0000-4000-8000-000000000001', 'sketch-note-node', 'Secreta', 'restricted')$$);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('sigue oculta para quien no tiene permiso', not exists (select 1 from public.workspace_nodes where id = 'secreta'));
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('volver a «Todo el equipo» borra las excepciones', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'secreta', 'space', 'role', '[{"user_id":"a0000000-0000-4000-8000-000000000003","level":"view"}]') is not null);
select rls_test.ok('sin excepciones guardadas', not exists (select 1 from public.card_grants where node_id = 'secreta'));
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.allowed('y el editor vuelve a editarla', $$update public.workspace_nodes set title = 'Abierta' where id = 'secreta'$$);

-- ----------------------------------------------------------------------------
-- 6. §25: actividad y visitas
-- ----------------------------------------------------------------------------
reset role;
delete from public.card_activity where workspace_id = 'b0000000-0000-4000-8000-000000000001';
insert into public.workspace_nodes (workspace_id, id, owner_id, type, title, payload) values
  ('b0000000-0000-4000-8000-000000000001', 'reg', 'a0000000-0000-4000-8000-000000000001', 'form-sheet-node', 'Registro',
   '{"category":"General","fields":[
      {"id":"f1","type":"text","label":"Nombre","fieldKey":"nombre","value":""},
      {"id":"f2","type":"photo","label":"Foto","fieldKey":"foto","value":null,"photos":[]}],"attachments":[]}'),
  ('b0000000-0000-4000-8000-000000000001', 'hoja', 'a0000000-0000-4000-8000-000000000001', 'budget-sheet-node', 'Hoja',
   '{"columns":[{"label":"A"}],"gridCells":{"A1":{"raw":"1","computed":"1"}},"rows":8}');

select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.allowed('editora mueve', $$update public.workspace_nodes set position_x = 10, sort_order = 5 where id = 'reg'$$);
select rls_test.ok('mover no es actividad', not exists (select 1 from public.card_activity where node_id = 'reg'));
select rls_test.allowed('editora llena un campo', $$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,0,value}', '"Ana"') where id = 'reg'$$);
select rls_test.allowed('y lo corrige', $$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,0,value}', '"Ana María"'), title = 'Registro 2' where id = 'reg'$$);
select rls_test.ok('dos ediciones del mismo minuto son una entrada, con el «antes» original', (
  select count(*) = 1 and max(edit_count) = 2 and max(node_title) = 'Registro 2'
     and bool_and(changes @> '[{"k":"Nombre","from":"","to":"Ana María"},{"k":"title","from":"Registro","to":"Registro 2"}]')
  from public.card_activity where node_id = 'reg'));
select rls_test.ok('la firma es de quien edita', (select bool_and(actor_id = 'a0000000-0000-4000-8000-000000000002') from public.card_activity where node_id = 'reg'));

select rls_test.allowed('editora añade una foto', format(
  $f$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,1,photos}', '[{"id":"p","src":"data:image/webp;base64,%s","thumb":"data:image/png;base64,QUJD","name":"plano.png"}]') where id = 'reg'$f$, repeat('QUJD', 5000)));
select rls_test.ok('ninguna imagen llega al registro', (select bool_and(changes::text not like '%QUJD%' and octet_length(changes::text) < 8000) from public.card_activity where node_id = 'reg'));
select rls_test.allowed('la misma foto recomprimida', $$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,1,photos,0,src}', '"data:image/webp;base64,WFla"') where id = 'reg'$$);
select rls_test.ok('recomprimir una imagen no es actividad', (select max(edit_count) = 3 from public.card_activity where node_id = 'reg'));

select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.allowed('otra persona cambia otra cosa', $$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,0,label}', '"Nombre completo"') where id = 'reg'$$);
select rls_test.ok('su entrada va aparte', (select count(*) = 2 from public.card_activity where node_id = 'reg'));
select rls_test.allowed('celdas', $$update public.workspace_nodes set payload = jsonb_set(jsonb_set(payload, '{gridCells,A1,raw}', '"2"'), '{gridCells,B2}', '{"raw":"=A1"}') where id = 'hoja'$$);
select rls_test.ok('cada celda con su antes y su después', (select changes @> '[{"k":"A1","from":"1","to":"2"},{"k":"B2","from":"","to":"=A1"}]' from public.card_activity where node_id = 'hoja'));
select rls_test.allowed('deshacer en el mismo minuto', $$update public.workspace_nodes set payload = '{"columns":[{"label":"A"}],"gridCells":{"A1":{"raw":"1","computed":"1"}},"rows":8}' where id = 'hoja'$$);
select rls_test.ok('lo que vuelve a quedar igual desaparece del registro', not exists (select 1 from public.card_activity where node_id = 'hoja'));
select rls_test.allowed('40 celdas de golpe', $$update public.workspace_nodes set payload = jsonb_set(payload, '{gridCells}', (select jsonb_object_agg('A' || i, jsonb_build_object('raw', repeat('x', 500))) from generate_series(1, 40) i)) where id = 'hoja'$$);
select rls_test.ok('el diff queda acotado', (select jsonb_array_length(changes) = 12 and octet_length(changes::text) < 8000 from public.card_activity where node_id = 'hoja'));
select rls_test.denied('nadie escribe el registro', $$insert into public.card_activity (workspace_id, node_id, node_type) values ('b0000000-0000-4000-8000-000000000001', 'reg', 'x')$$);
select rls_test.denied('ni lo edita', $$update public.card_activity set actor_name = 'otro'$$);
select rls_test.denied('ni lo borra', $$delete from public.card_activity$$);
select rls_test.denied('ni llama al comparador', $$select private.card_diff('x', '', '', '{}', '{}')$$);

reset role;
update public.card_activity set first_at = now() - interval '61 seconds' where node_id = 'hoja';
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.allowed('una edición pasado el minuto', $$update public.workspace_nodes set payload = jsonb_set(payload, '{rows}', '20') where id = 'hoja'$$);
select rls_test.ok('abre otra entrada', (select count(*) = 2 from public.card_activity where node_id = 'hoja'));

-- Un texto que parece una imagen no rompe el guardado.
select rls_test.allowed('texto con «;base64,» y comillas', $$update public.workspace_nodes set payload = jsonb_set(payload, '{fields,0,value}', '"data:image/png;base64,abc\" raro"') where id = 'reg'$$);

select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.ok('Solo lectura ve la actividad', exists (select 1 from public.card_activity where node_id = 'reg'));
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('ajeno no', not exists (select 1 from public.card_activity));
select rls_test.login_anon();
select rls_test.denied('anon no', $$select 1 from public.card_activity$$);
select rls_test.denied('anon no anota visitas', $$select public.touch_space_visit('b0000000-0000-4000-8000-000000000001')$$);

select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('el dueño restringe la ficha', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'reg', 'restricted', 'role', '[]') is not null);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('su actividad se oculta con ella (también la propia)', not exists (select 1 from public.card_activity where node_id = 'reg'));
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.allowed('el dueño la borra', $$delete from public.workspace_nodes where id = 'reg'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('y sigue oculta después', not exists (select 1 from public.card_activity where node_id = 'reg'));

reset role;
update public.card_activity set last_at = now() - interval '31 days', first_at = now() - interval '31 days' where node_id = 'hoja';
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('a los 30 días deja de verse', not exists (select 1 from public.card_activity where node_id = 'hoja'));
select rls_test.allowed('una edición nueva', $$update public.workspace_nodes set title = 'Hoja nueva' where id = 'hoja'$$);
reset role;
select rls_test.ok('y lo caducado se borra', not exists (select 1 from public.card_activity where last_at < now() - interval '30 days'));

select rls_test.login('a0000000-0000-4000-8000-000000000004');
select rls_test.ok('primera visita: sin fecha anterior', public.touch_space_visit('b0000000-0000-4000-8000-000000000001') is null);
select rls_test.ok('segunda visita: devuelve la anterior', public.touch_space_visit('b0000000-0000-4000-8000-000000000001') is not null);
select rls_test.denied('la fecha no se falsea', $$update public.space_visits set last_seen_at = '2000-01-01'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('ni el dueño ve las visitas ajenas', not exists (select 1 from public.space_visits));
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('un ajeno no anota visitas', public.touch_space_visit('b0000000-0000-4000-8000-000000000001') is null);
reset role;
select rls_test.ok('una fila por persona y espacio', (select count(*) = 1 from public.space_visits where workspace_id = 'b0000000-0000-4000-8000-000000000001'));

-- ----------------------------------------------------------------------------
-- 7. §26: mensajes programados
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.allowed('mensaje normal', $$insert into public.workspace_chat_messages (workspace_id, body) values ('b0000000-0000-4000-8000-000000000001', 'hola')$$);
select rls_test.ok('sin programar: visible ya', (select bool_and(visible_at <= now()) from public.workspace_chat_messages where body = 'hola'));
select rls_test.allowed('mensaje programado', $$insert into public.workspace_chat_messages (workspace_id, body, mentions, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'sorpresa', '[{"kind":"user","value":"dueno","id":"a0000000-0000-4000-8000-000000000001"}]', now() + interval '2 hours')$$);
select rls_test.ok('su autora lo ve', exists (select 1 from public.workspace_chat_messages where body = 'sorpresa'));
select rls_test.allowed('en el pasado cuenta como ahora', $$insert into public.workspace_chat_messages (workspace_id, body, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'antiguo', '2001-01-01')$$);
select rls_test.ok('nadie retrocede la hora', (select bool_and(visible_at = now()) from public.workspace_chat_messages where body = 'antiguo'));
select rls_test.denied('a más de 90 días no', $$insert into public.workspace_chat_messages (workspace_id, body, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'lejos', now() + interval '91 days')$$);
select rls_test.allowed('una alerta de IA no se programa', $$insert into public.workspace_chat_messages (workspace_id, body, kind, alert, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'alerta', 'ai-alert', '{"a":1}', now() + interval '1 day')$$);
select rls_test.ok('sale al momento', (select bool_and(visible_at = now()) from public.workspace_chat_messages where body = 'alerta'));
select rls_test.denied('no se cambia la hora después', $$update public.workspace_chat_messages set visible_at = now() where body = 'sorpresa'$$);
select rls_test.denied('tope de 20 pendientes', $$insert into public.workspace_chat_messages (workspace_id, body, visible_at) select 'b0000000-0000-4000-8000-000000000001', 'x' || i, now() + interval '3 hours' from generate_series(1, 20) i$$);

select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('ni el dueño lo lee antes de hora', not exists (select 1 from public.workspace_chat_messages where body = 'sorpresa'));
select rls_test.denied('ni lo borra', $$delete from public.workspace_chat_messages where body = 'sorpresa'$$);
select rls_test.ok('solo conoce la próxima fecha', public.next_scheduled_at('b0000000-0000-4000-8000-000000000001') = now() + interval '2 hours');
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.ok('Solo lectura también conoce la fecha', public.next_scheduled_at('b0000000-0000-4000-8000-000000000001') is not null);
select rls_test.ok('y lee los mensajes normales', exists (select 1 from public.workspace_chat_messages where body = 'hola'));
select rls_test.denied('pero no programa', $$insert into public.workspace_chat_messages (workspace_id, body, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'x', now() + interval '1 hour')$$);
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('un ajeno no sabe ni la fecha', public.next_scheduled_at('b0000000-0000-4000-8000-000000000001') is null);
select rls_test.login_anon();
select rls_test.denied('anon no la consulta', $$select public.next_scheduled_at('b0000000-0000-4000-8000-000000000001')$$);

select rls_test.login('a0000000-0000-4000-8000-000000000004');
select rls_test.allowed('la comentarista programa', $$insert into public.workspace_chat_messages (workspace_id, body, visible_at) values ('b0000000-0000-4000-8000-000000000001', 'pendiente', now() + interval '1 hour')$$);
reset role;
delete from public.workspace_members where user_id = 'a0000000-0000-4000-8000-000000000004';
select rls_test.ok('al salir del espacio se cancela lo programado', not exists (select 1 from public.workspace_chat_messages where body = 'pendiente'));

-- Llega la hora (se adelanta el reloj del mensaje, no el del servidor).
reset role;
alter table public.workspace_chat_messages disable trigger workspace_chat_block_update;
update public.workspace_chat_messages set visible_at = now() - interval '1 second' where body = 'sorpresa';
alter table public.workspace_chat_messages enable trigger workspace_chat_block_update;
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('a su hora lo lee todo el equipo', exists (select 1 from public.workspace_chat_messages where body = 'sorpresa'));
select rls_test.ok('y ya no hay próxima fecha', public.next_scheduled_at('b0000000-0000-4000-8000-000000000001') is null);

-- ----------------------------------------------------------------------------
-- 8. §27: formularios públicos (a64 = hash de prueba)
-- ----------------------------------------------------------------------------
reset role;
insert into public.workspace_nodes (workspace_id, id, owner_id, type, title, payload) values
  ('b0000000-0000-4000-8000-000000000001', 'form', 'a0000000-0000-4000-8000-000000000001', 'form-sheet-node', 'Inscripción',
   '{"category":"General","fields":[
      {"id":"f1","type":"text","label":"Nombre","fieldKey":"nombre","value":"VALOR INTERNO"},
      {"id":"f2","type":"number","label":"Edad","fieldKey":"edad","value":99,"unit":"años"},
      {"id":"f3","type":"select","label":"Turno","fieldKey":"turno","value":"","options":["Mañana","Tarde"]},
      {"id":"f4","type":"checkbox","label":"Acepto","fieldKey":"acepto","value":false},
      {"id":"f5","type":"photo","label":"Foto interna","fieldKey":"foto","value":null,"photos":[{"src":"data:image/png;base64,QUJD"}]}],"attachments":[]}');

select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.denied('Solo lectura no crea enlaces', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, now() + interval '1 day', 5)$$, repeat('a', 64)));
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.denied('un token en claro no se acepta como hash', $$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', 'token-en-claro', now() + interval '1 day', 5)$$);
select rls_test.denied('sin caducidad no', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, null, 5)$$, repeat('a', 64)));
select rls_test.denied('a más de un año no', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, now() + interval '400 days', 5)$$, repeat('a', 64)));
select rls_test.denied('sin máximo no', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, now() + interval '1 day', 0)$$, repeat('a', 64)));
select rls_test.denied('un cuaderno no es un formulario', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'libre', %L, now() + interval '1 day', 5)$$, repeat('a', 64)));
select rls_test.ok('la editora crea un enlace', public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', repeat('a', 64), now() + interval '1 day', 2) is not null);
select rls_test.ok('y lo ve', (select count(*) = 1 from public.form_links where node_id = 'form'));
select rls_test.denied('pero nadie lee el hash', $$select token_hash from public.form_links$$);
select rls_test.denied('ni escribe la tabla', $$update public.form_links set max_submissions = 1000$$);
select rls_test.denied('ni inventa respuestas', $$insert into public.form_submissions (workspace_id, node_id, answers) values ('b0000000-0000-4000-8000-000000000001', 'form', '[]')$$);
select rls_test.denied('la sesión no lee formularios por token', format($$select public.read_form(%L)$$, repeat('a', 64)));
select rls_test.denied('ni responde por la API', format($$select public.submit_form(%L, '{"f1":"x"}')$$, repeat('a', 64)));
select rls_test.denied('ni por el esquema privado', format($$select private.submit_form(%L, '{"f1":"x"}')$$, repeat('a', 64)));

select rls_test.login_anon();
select rls_test.denied('anon no ve enlaces', $$select id from public.form_links$$);
select rls_test.denied('anon no ve respuestas', $$select id from public.form_submissions$$);
select rls_test.denied('anon no escribe respuestas', $$insert into public.form_submissions (workspace_id, node_id, answers) values ('b0000000-0000-4000-8000-000000000001', 'form', '[]')$$);
select rls_test.denied('anon no lee formularios', format($$select public.read_form(%L)$$, repeat('a', 64)));
select rls_test.denied('anon no responde', format($$select public.submit_form(%L, '{"f1":"x"}')$$, repeat('a', 64)));
select rls_test.denied('anon no crea enlaces', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, now() + interval '1 day', 5)$$, repeat('b', 64)));

select rls_test.login_service();
select rls_test.ok('el servidor lee solo la estructura', (
  select f ->> 'status' = 'open' and f ->> 'title' = 'Inscripción' and jsonb_array_length(f -> 'fields') = 4
     and f::text not like '%VALOR INTERNO%' and f::text not like '%99%' and f::text not like '%Foto interna%' and f::text not like '%base64%'
  from (select public.read_form(repeat('a', 64)) f) t));
select rls_test.ok('un token desconocido no dice nada', public.read_form(repeat('f', 64)) is null and public.read_form('x') is null);
select rls_test.ok('un envío vacío no cuenta', public.submit_form(repeat('a', 64), '{}') = 'invalid' and public.submit_form(repeat('a', 64), '{"f1":"  ","f4":false}') = 'invalid');
select rls_test.ok('campos ajenos, fotos, opciones o tipos inventados no entran',
  public.submit_form(repeat('a', 64), '{"f1":"Ana","otro":"x"}') = 'invalid'
  and public.submit_form(repeat('a', 64), '{"f1":"Ana","f5":"x"}') = 'invalid'
  and public.submit_form(repeat('a', 64), '{"f3":"Noche"}') = 'invalid'
  and public.submit_form(repeat('a', 64), '{"f2":"12"}') = 'invalid'
  and public.submit_form(repeat('a', 64), '{"f1":{"a":1}}') = 'invalid'
  and public.submit_form(repeat('a', 64), '[]') = 'invalid');
select rls_test.ok('un texto enorme tampoco', public.submit_form(repeat('a', 64), jsonb_build_object('f1', repeat('x', 4001))) = 'invalid');
select rls_test.ok('nada de eso gastó cuota', (select submission_count = 0 from public.form_links where token_hash = repeat('a', 64)));
select rls_test.ok('respuesta válida', public.submit_form(repeat('a', 64), '{"f1":"Ana","f2":31,"f3":"Tarde","f4":true}') = 'ok');
select rls_test.ok('segunda respuesta', public.submit_form(repeat('a', 64), '{"f1":"Luis"}') = 'ok');
select rls_test.ok('la tercera pasa del máximo', public.submit_form(repeat('a', 64), '{"f1":"Eva"}') = 'full');
select rls_test.ok('y el formulario se muestra lleno', public.read_form(repeat('a', 64)) ->> 'status' = 'full');
select rls_test.ok('contador y respuestas coinciden', (select submission_count = 2 from public.form_links where token_hash = repeat('a', 64)) and (select count(*) = 2 from public.form_submissions where node_id = 'form'));
select rls_test.ok('la respuesta guarda la etiqueta de entonces y no toca la ficha', (
  select answers @> '[{"id":"f1","label":"Nombre","value":"Ana"},{"id":"f2","unit":"años","value":31}]' and jsonb_array_length(answers) = 4
  from public.form_submissions where answers @> '[{"value":"Ana"}]'));

select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('otro editor ve las respuestas', (select count(*) = 2 from public.form_submissions where node_id = 'form'));
select rls_test.denied('pero no las reescribe', $$update public.form_submissions set answers = '[]'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.ok('Solo lectura no las ve', not exists (select 1 from public.form_submissions) and not exists (select 1 from public.form_links));
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('un ajeno tampoco', not exists (select 1 from public.form_submissions));
select rls_test.denied('un ajeno no revoca', $$update public.form_links set revoked_at = now()$$);

-- Caducidad, revocación y pérdida de permiso.
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.ok('más enlaces', public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', repeat('b', 64), now() + interval '1 day', 5) is not null
  and public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', repeat('c', 64), now() + interval '1 day', 5) is not null
  and public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', repeat('d', 64), now() + interval '1 day', 5) is not null);
reset role;
update public.form_links set expires_at = now() - interval '1 second' where token_hash = repeat('b', 64);
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('un ajeno no revoca por la RPC', (select bool_and(not public.revoke_form_link(id)) is not false from public.form_links));
select rls_test.login('a0000000-0000-4000-8000-000000000003');
reset role;
create table rls_test.ids as select id, token_hash from public.form_links;
grant select on rls_test.ids to authenticated;
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('ni aunque adivine el id', not public.revoke_form_link((select id from rls_test.ids where token_hash = repeat('c', 64))));
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('otro editor sí lo revoca', public.revoke_form_link((select id from rls_test.ids where token_hash = repeat('c', 64))));
select rls_test.login_service();
select rls_test.ok('caducado', public.read_form(repeat('b', 64)) ->> 'status' = 'expired' and public.submit_form(repeat('b', 64), '{"f1":"x"}') = 'expired');
select rls_test.ok('revocado: como si no existiera', public.read_form(repeat('c', 64)) is null and public.submit_form(repeat('c', 64), '{"f1":"x"}') = 'closed');
select rls_test.ok('el último sigue vivo', public.read_form(repeat('d', 64)) ->> 'status' = 'open');

select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('el dueño pasa la ficha a «Solo ver»', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'form', 'space', 'view', '[]') is not null);
select rls_test.login_service();
select rls_test.ok('el enlace de quien ya no edita deja de funcionar', public.read_form(repeat('d', 64)) is null and public.submit_form(repeat('d', 64), '{"f1":"x"}') = 'closed');
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.ok('y quien ya no edita no ve las respuestas', not exists (select 1 from public.form_submissions));
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('el dueño restringe la ficha y crea su enlace', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'form', 'restricted', 'role', '[{"user_id":"a0000000-0000-4000-8000-000000000003","level":"edit"}]') is not null);
select rls_test.ok('enlace del dueño', public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', repeat('e', 64), now() + interval '1 day', 5) is not null);
select rls_test.login('a0000000-0000-4000-8000-000000000003');
select rls_test.denied('en una restringida solo el dueño crea enlaces', format($$select public.create_form_link('b0000000-0000-4000-8000-000000000001', 'form', %L, now() + interval '1 day', 5)$$, repeat('9', 64)));
select rls_test.login_service();
select rls_test.ok('el del dueño funciona', public.submit_form(repeat('e', 64), '{"f1":"Zoe"}') = 'ok');

-- Borrar y deshacer la ficha conserva enlaces y respuestas.
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.allowed('el dueño borra la ficha', $$delete from public.workspace_nodes where id = 'form'$$);
select rls_test.ok('las respuestas siguen', (select count(*) = 3 from public.form_submissions where node_id = 'form'));
select rls_test.allowed('y puede borrarlas', $$delete from public.form_submissions where answers @> '[{"value":"Luis"}]'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000002');
select rls_test.ok('tras borrar una restringida, nadie más las ve', not exists (select 1 from public.form_submissions));
select rls_test.login_service();
select rls_test.ok('sin ficha no hay formulario', public.read_form(repeat('e', 64)) is null and public.submit_form(repeat('e', 64), '{"f1":"x"}') = 'closed');

-- ----------------------------------------------------------------------------
-- 9. §18: las áreas del espacio se leen; el token público sigue oculto
-- ----------------------------------------------------------------------------
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.allowed('el dueño define las áreas', $$update public.workspaces set work_areas = '["Obra"]', owner_work_area = 'Diseño' where id = 'b0000000-0000-4000-8000-000000000001'$$);
select rls_test.ok('y las lee', (select work_areas = '["Obra"]' and owner_work_area = 'Diseño' from public.workspaces where id = 'b0000000-0000-4000-8000-000000000001'));
select rls_test.denied('pero el token público no se lee de la tabla', $$select public_share_token from public.workspaces$$);
select rls_test.login('a0000000-0000-4000-8000-000000000005');
select rls_test.ok('un miembro «Solo lectura» lee las áreas', (select work_areas = '["Obra"]' from public.workspaces where id = 'b0000000-0000-4000-8000-000000000001'));
select rls_test.denied('un miembro no lee el token', $$select public_share_token from public.workspaces$$);
select rls_test.denied('ni cambia las áreas', $$update public.workspaces set work_areas = '["X"]' where id = 'b0000000-0000-4000-8000-000000000001'$$);
select rls_test.login('a0000000-0000-4000-8000-000000000006');
select rls_test.ok('un ajeno no ve el espacio', not exists (select 1 from public.workspaces where id = 'b0000000-0000-4000-8000-000000000001'));
select rls_test.login_anon();
select rls_test.denied('anon no lee las áreas', $$select work_areas from public.workspaces$$);

-- Borrar el espacio entero sigue funcionando (cascadas y disparadores).
select rls_test.login('a0000000-0000-4000-8000-000000000001');
select rls_test.ok('se puede restringir otra vez', public.set_card_access('b0000000-0000-4000-8000-000000000001', 'secreta', 'restricted', 'role', '[]') is not null);
select rls_test.allowed('el dueño borra el espacio completo', $$delete from public.workspaces where id = 'b0000000-0000-4000-8000-000000000001'$$);

-- <<< FIN DE LAS PRUEBAS >>>
reset role;
rollback;

select 'RLS ✓ todas las pruebas pasaron' as resultado;
