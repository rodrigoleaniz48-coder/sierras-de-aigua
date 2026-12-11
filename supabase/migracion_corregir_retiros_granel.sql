-- Corregir / anular retiros de granel desde la lista de movimientos (solo admin).
--
-- Hasta ahora movimientos_granel solo tenia politicas de INSERT y SELECT, asi que
-- no se podia editar ni borrar una fila (la app solo insertaba). Para habilitar la
-- correccion de un retiro mal cargado (cambiar tipo/nota) y la anulacion (devolver
-- litros al tanque + borrar el movimiento), agregamos UPDATE y DELETE, limitados a
-- quienes pueden modificar stock (puede_modif_stock(): Rodrigo/Santiago/Emiliano
-- segun el flag puede_modificar_stock del perfil).
--
-- La devolucion de litros al tanque la hace la app (update tanques), que ya esta
-- permitido para esos mismos usuarios.

create policy mov_granel_upd on public.movimientos_granel
  for update using (puede_modif_stock()) with check (puede_modif_stock());

create policy mov_granel_del on public.movimientos_granel
  for delete using (puede_modif_stock());
