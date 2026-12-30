// Netear el IVA de los cobros a cuenta corriente (distribuidores/mayoristas).
//
// Los pagos a cuenta de un cliente que FACTURA traen IVA adentro (el precio con factura
// incluye el 10%). Ese IVA no es ingreso: va a DGI. Para separarlo al cobrarse se usa la
// "fraccion de IVA" del cliente = suma(iva) / suma(total) de todas sus ventas. Los clientes
// que no facturan tienen fraccion 0, asi que el pago entero es ingreso.
//
// Mismo criterio que el Estado de resultados (Contabilidad), para que "Cobrado del periodo"
// (Ventas) e "Inicio" (Dashboard) coincidan con el.

interface VentaIva { cliente_id: number | null; total: number | null; iva: number | null }

export function fracIvaCuentaCorriente(ventasCC: VentaIva[]): Map<number, number> {
  const agg = new Map<number, { iva: number; total: number }>()
  for (const v of ventasCC) {
    if (v.cliente_id == null) continue
    const a = agg.get(v.cliente_id) ?? { iva: 0, total: 0 }
    a.iva += Number(v.iva ?? 0)
    a.total += Number(v.total ?? 0)
    agg.set(v.cliente_id, a)
  }
  const frac = new Map<number, number>()
  for (const [id, a] of agg) frac.set(id, a.total > 0 ? a.iva / a.total : 0)
  return frac
}

// Neto (sin IVA) de un pago a cuenta, segun la fraccion de IVA del cliente.
export function netoPagoCC(monto: number, clienteId: number | null, frac: Map<number, number>): number {
  const f = clienteId != null ? (frac.get(clienteId) ?? 0) : 0
  return monto * (1 - f)
}
