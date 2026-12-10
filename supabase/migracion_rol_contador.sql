-- Migracion: rol "contador" (solo lectura de Finanzas, Contabilidad y Administracion).
-- Aplicada el 2026-12-10 via Management API. Se documenta aca para reproducibilidad.
--
-- Estrategia: al contador NO se le da ningun flag de escritura (ve_todos_gastos,
-- ve_todo_crm, puede_modificar_stock quedan false). Las politicas de ESCRITURA
-- existentes dependen de esos flags, asi que nunca lo habilitan. Solo se AGREGAN
-- politicas de SELECT (RLS combina politicas con OR) para que pueda leer esas areas.

-- 1) Valor de enum (correr solo, fuera de transaccion con su uso)
alter type rol_socio add value if not exists 'contador';

-- 2) Helper
create or replace function public.es_contador()
  returns boolean language sql stable security definer set search_path to 'public'
as $$
  select coalesce((select rol = 'contador' from public.perfiles where id = auth.uid()), false)
$$;

-- 3) Lectura adicional para contador
drop policy if exists gastos_contador_sel on public.gastos;
create policy gastos_contador_sel on public.gastos for select to authenticated using (es_contador());

drop policy if exists ingresos_contador_sel on public.ingresos;
create policy ingresos_contador_sel on public.ingresos for select to authenticated using (es_contador());

drop policy if exists pagos_contador_sel on public.pagos;
create policy pagos_contador_sel on public.pagos for select to authenticated using (es_contador());

drop policy if exists sueldos_contador_sel on public.sueldos_socio;
create policy sueldos_contador_sel on public.sueldos_socio for select to authenticated using (es_contador());

drop policy if exists ventas_contador_sel on public.ventas;
create policy ventas_contador_sel on public.ventas for select to authenticated using (es_contador());

drop policy if exists items_venta_contador_sel on public.items_venta;
create policy items_venta_contador_sel on public.items_venta for select to authenticated using (es_contador());

drop policy if exists cb_contador_sel on public.cuentas_bancarias;
create policy cb_contador_sel on public.cuentas_bancarias for select to authenticated using (es_contador());

drop policy if exists mb_contador_sel on public.movimientos_bancarios;
create policy mb_contador_sel on public.movimientos_bancarios for select to authenticated using (es_contador());

drop policy if exists jornaleros_contador_sel on public.jornaleros;
create policy jornaleros_contador_sel on public.jornaleros for select to authenticated using (es_contador());

drop policy if exists clientes_contador_sel on public.clientes;
create policy clientes_contador_sel on public.clientes for select to authenticated using (es_contador());

-- 4) Ver nombres de socios (columnas "registrado por", etc.)
alter policy perfiles_select on public.perfiles
  using ((id = auth.uid()) or es_admin() or es_contador());

-- 5) Cerrar la unica via de escritura abierta a cualquier autenticado dentro de Admin:
--    las listas de precios tenian politica ALL con "auth.uid() IS NOT NULL". Excluir contador.
--    (La lectura sigue garantizada por las politicas _sel separadas.)
alter policy lp_all on public.listas_precios
  using (auth.uid() is not null and not es_contador())
  with check (auth.uid() is not null and not es_contador());

alter policy lpi_all on public.lista_precios_items
  using (auth.uid() is not null and not es_contador())
  with check (auth.uid() is not null and not es_contador());

-- 6) Al crear el usuario en Supabase Auth, el trigger fn_nuevo_usuario crea el perfil
--    con rol 'ventas'. Despues hay que pasarlo a contador (ejemplo):
-- update public.perfiles
--   set rol = 'contador', activo = true,
--       ve_todos_gastos = false, ve_todo_crm = false,
--       puede_modificar_stock = false, puede_trasladar_stock = false
--   where id = (select id from auth.users where email = 'EMAIL_DEL_CONTADOR');
