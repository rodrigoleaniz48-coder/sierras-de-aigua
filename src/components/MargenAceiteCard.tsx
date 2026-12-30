import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { money } from '../lib/format'

// Margen bruto del aceite vendido en el mes (criterio caja: por fecha de cobro).
// Mide la rentabilidad real del producto: precio de venta − (aceite + envasado).
// El costo del aceite por litro (USD) sale de config_global; el envasado, de cada
// presentacion (igual que los margenes de Administracion). Packs de aceite se
// expanden por sus componentes (litros y envasado).

interface Producto { id: number; categoria: string }
interface Presentacion {
  id: number
  producto_id: number
  nombre: string
  volumen_ml: number | null
  es_pack: boolean
  costo_envasado: number | null
  costo_envasado_usd: number | null
  cotizacion_usd: number | null
}
interface Componente { presentacion_pack_id: number; presentacion_componente_id: number; unidades: number }
interface ItemRow { presentacion_id: number; unidades: number; subtotal: number }

interface FilaMargen {
  nombre: string
  unidades: number
  litros: number
  ingreso: number
  envasado: number
  aceite: number
  margen: number
  pct: number
  usdL: number
}

export function MargenAceiteCard({ desde, hasta }: { desde: string; hasta: string }) {
  const [productos, setProductos] = useState<Producto[]>([])
  const [presentaciones, setPresentaciones] = useState<Presentacion[]>([])
  const [componentes, setComponentes] = useState<Componente[]>([])
  const [items, setItems] = useState<ItemRow[]>([])
  const [costoAceiteUsd, setCostoAceiteUsd] = useState<number>(9)
  const [cotBcu, setCotBcu] = useState<number>(40)
  const [cotBcuFecha, setCotBcuFecha] = useState<string>('')
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    (async () => {
      const { fetchCotizacionBCU } = await import('../lib/bcu')
      const c = await fetchCotizacionBCU()
      if (c) { setCotBcu(c.cotizacion); setCotBcuFecha(c.fecha) }
    })()
  }, [])

  useEffect(() => {
    setCargando(true)
    Promise.all([
      supabase.from('productos').select('id,categoria'),
      supabase.from('presentaciones').select('id,producto_id,nombre,volumen_ml,es_pack,costo_envasado,costo_envasado_usd,cotizacion_usd'),
      supabase.from('presentacion_componente').select('presentacion_pack_id,presentacion_componente_id,unidades'),
      supabase.from('config_global').select('value').eq('key', 'costo_aceite_por_litro_usd').maybeSingle(),
      // Items de ventas cobradas en el mes (mismo criterio caja que el estado de resultados).
      supabase.from('items_venta')
        .select('presentacion_id,unidades,subtotal,ventas!inner(fecha_cobro,estado,promocion_comercial,a_confirmar)')
        .gte('ventas.fecha_cobro', desde).lte('ventas.fecha_cobro', hasta)
        .neq('ventas.estado', 'cancelado').eq('ventas.promocion_comercial', false).eq('ventas.a_confirmar', false),
    ]).then(([p, pr, comp, cfg, it]) => {
      setProductos((p.data as Producto[]) ?? [])
      setPresentaciones((pr.data as Presentacion[]) ?? [])
      setComponentes((comp.data as Componente[]) ?? [])
      if (cfg.data?.value) setCostoAceiteUsd(Number(cfg.data.value) || 9)
      setItems(((it.data as unknown as ItemRow[]) ?? []).map((r) => ({ presentacion_id: r.presentacion_id, unidades: Number(r.unidades), subtotal: Number(r.subtotal) })))
      setCargando(false)
    })
  }, [desde, hasta])

  const { filas, totLitros, totIngreso, totEnvasado, totAceite, totMargen } = useMemo(() => {
    const prodCat = new Map(productos.map((p) => [p.id, p.categoria]))
    const presById = new Map(presentaciones.map((p) => [p.id, p]))
    // Costo envasado individual (UYU): si tiene USD, se convierte con la cotizacion congelada.
    const cotPres = (pr: Presentacion) => (pr.cotizacion_usd && Number(pr.cotizacion_usd) > 0) ? Number(pr.cotizacion_usd) : cotBcu
    const envIndiv = (pr: Presentacion) => (pr.costo_envasado_usd && Number(pr.costo_envasado_usd) > 0)
      ? Number(pr.costo_envasado_usd) * cotPres(pr)
      : Number(pr.costo_envasado || 0)
    const envTotal = (pr: Presentacion) => {
      let t = envIndiv(pr)
      if (pr.es_pack) for (const c of componentes.filter((x) => x.presentacion_pack_id === pr.id)) {
        const comp = presById.get(c.presentacion_componente_id)
        if (comp) t += envIndiv(comp) * Number(c.unidades)
      }
      return t
    }
    const litrosDe = (pr: Presentacion) => {
      if (!pr.es_pack) return Number(pr.volumen_ml ?? 0) / 1000
      let l = 0
      for (const c of componentes.filter((x) => x.presentacion_pack_id === pr.id)) {
        const comp = presById.get(c.presentacion_componente_id)
        if (comp) l += (Number(comp.volumen_ml ?? 0) / 1000) * Number(c.unidades)
      }
      return l
    }
    const esAceite = (pr: Presentacion) => prodCat.get(pr.producto_id) === 'aceite' || (pr.es_pack && componentes.some((c) => {
      if (c.presentacion_pack_id !== pr.id) return false
      const comp = presById.get(c.presentacion_componente_id)
      return comp ? prodCat.get(comp.producto_id) === 'aceite' : false
    }))

    // Agregar items por presentacion
    const agg = new Map<number, { unidades: number; ingreso: number }>()
    for (const it of items) {
      const a = agg.get(it.presentacion_id) ?? { unidades: 0, ingreso: 0 }
      a.unidades += it.unidades; a.ingreso += it.subtotal
      agg.set(it.presentacion_id, a)
    }

    // Se agrupa por nombre de presentacion (3 L, 750 ml, etc.): las distintas listas de
    // precio son la misma presentacion fisica y no indican variedad.
    const grupos = new Map<string, FilaMargen>()
    for (const [presId, a] of agg) {
      const pres = presById.get(presId)
      if (!pres || !esAceite(pres)) continue
      const litros = litrosDe(pres) * a.unidades
      const envasado = envTotal(pres) * a.unidades
      const aceite = litros * costoAceiteUsd * cotBcu
      const g = grupos.get(pres.nombre) ?? { nombre: pres.nombre, unidades: 0, litros: 0, ingreso: 0, envasado: 0, aceite: 0, margen: 0, pct: 0, usdL: 0 }
      g.unidades += a.unidades; g.litros += litros; g.ingreso += a.ingreso; g.envasado += envasado; g.aceite += aceite
      grupos.set(pres.nombre, g)
    }
    const filas = [...grupos.values()]
    for (const g of filas) {
      g.margen = g.ingreso - g.envasado - g.aceite
      g.pct = g.ingreso > 0 ? (g.margen / g.ingreso) * 100 : 0
      g.usdL = g.litros > 0 ? g.margen / g.litros / cotBcu : 0
    }
    filas.sort((x, y) => y.margen - x.margen)
    return {
      filas,
      totLitros: filas.reduce((s, f) => s + f.litros, 0),
      totIngreso: filas.reduce((s, f) => s + f.ingreso, 0),
      totEnvasado: filas.reduce((s, f) => s + f.envasado, 0),
      totAceite: filas.reduce((s, f) => s + f.aceite, 0),
      totMargen: filas.reduce((s, f) => s + f.margen, 0),
    }
  }, [items, productos, presentaciones, componentes, costoAceiteUsd, cotBcu])

  const pctTotal = totIngreso > 0 ? (totMargen / totIngreso) * 100 : 0
  const margenUsdL = totLitros > 0 ? totMargen / totLitros / cotBcu : 0

  return (
    <details className="card p-0 overflow-hidden">
      <summary className="cursor-pointer select-none px-5 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50 flex items-center justify-between gap-3">
        <span>🫒 Margen del aceite vendido (del mes)</span>
        {!cargando && totIngreso > 0 && (
          <span className="flex items-center gap-2 text-xs font-normal text-oliva-500 whitespace-nowrap">
            <span>Margen bruto</span>
            <b className={`tabular-nums ${totMargen >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(totMargen)} · {pctTotal.toFixed(0)}%</b>
          </span>
        )}
      </summary>
      <div className="px-5 pb-5 pt-3 border-t border-oliva-100 space-y-4">
        {cargando ? (
          <div className="text-sm text-oliva-600">Cargando…</div>
        ) : filas.length === 0 ? (
          <div className="text-sm text-oliva-600 italic">No hay ventas de aceite cobradas en el mes.</div>
        ) : (
          <>
            <p className="text-xs text-oliva-600">
              Margen bruto del producto: precio de venta − costo del aceite ({costoAceiteUsd} USD/L) − envasado.
              Toma las ventas de aceite <b>cobradas en el mes</b> (mismo criterio caja). No incluye miel ni cosmética.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="card p-3">
                <div className="text-[11px] uppercase tracking-wide text-oliva-600">Ingreso aceite</div>
                <div className="text-lg font-semibold tabular-nums mt-1 text-oliva-900">{money(totIngreso)}</div>
                <div className="text-[11px] text-oliva-500 mt-0.5">{totLitros.toLocaleString('es-UY', { maximumFractionDigits: 1 })} L</div>
              </div>
              <div className="card p-3">
                <div className="text-[11px] uppercase tracking-wide text-oliva-600">Costo (aceite + env.)</div>
                <div className="text-lg font-semibold tabular-nums mt-1 text-oliva-900">{money(totAceite + totEnvasado)}</div>
                <div className="text-[11px] text-oliva-500 mt-0.5">aceite {money(totAceite)} · env. {money(totEnvasado)}</div>
              </div>
              <div className={`card p-3 ${totMargen >= 0 ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
                <div className="text-[11px] uppercase tracking-wide text-oliva-600">Margen bruto</div>
                <div className={`text-lg font-semibold tabular-nums mt-1 ${totMargen >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(totMargen)}</div>
                <div className="text-[11px] text-oliva-500 mt-0.5">{pctTotal.toFixed(0)}% sobre venta</div>
              </div>
              <div className="card p-3">
                <div className="text-[11px] uppercase tracking-wide text-oliva-600">Margen por litro</div>
                <div className="text-lg font-semibold tabular-nums mt-1 text-oliva-900">{money(totMargen / (totLitros || 1))}</div>
                <div className="text-[11px] text-oliva-500 mt-0.5">≈ {margenUsdL.toFixed(2)} USD/L</div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[560px]">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-oliva-600 border-b border-oliva-100">
                    <th className="py-2 px-2">Presentación</th>
                    <th className="py-2 px-2 text-right">Uds</th>
                    <th className="py-2 px-2 text-right">Litros</th>
                    <th className="py-2 px-2 text-right">Ingreso</th>
                    <th className="py-2 px-2 text-right">Costo</th>
                    <th className="py-2 px-2 text-right">Margen</th>
                    <th className="py-2 px-2 text-right">%</th>
                  </tr>
                </thead>
                <tbody>
                  {filas.map((f) => (
                    <tr key={f.nombre} className="border-b border-oliva-100/70 last:border-0">
                      <td className="py-1.5 px-2 text-oliva-800">{f.nombre}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-oliva-700">{f.unidades}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-oliva-600">{f.litros.toLocaleString('es-UY', { maximumFractionDigits: 1 })}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-oliva-700">{money(f.ingreso)}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-oliva-500">{money(f.aceite + f.envasado)}</td>
                      <td className={`py-1.5 px-2 text-right tabular-nums font-medium ${f.margen >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(f.margen)}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-oliva-600">{f.pct.toFixed(0)}%</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-oliva-200 font-semibold">
                    <td className="py-2 px-2 text-oliva-900">Total</td>
                    <td className="py-2 px-2 text-right tabular-nums text-oliva-800">{filas.reduce((s, f) => s + f.unidades, 0)}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-oliva-700">{totLitros.toLocaleString('es-UY', { maximumFractionDigits: 1 })}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-oliva-900">{money(totIngreso)}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-oliva-700">{money(totAceite + totEnvasado)}</td>
                    <td className={`py-2 px-2 text-right tabular-nums ${totMargen >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(totMargen)}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-oliva-800">{pctTotal.toFixed(0)}%</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-oliva-400">
              Costo del aceite {costoAceiteUsd} USD/L (config) × cotización BCU $ {cotBcu.toLocaleString('es-UY', { maximumFractionDigits: 2 })}{cotBcuFecha ? ` (${cotBcuFecha})` : ''}.
              Ingreso a precio de venta. El envasado se paga durante el año; el aceite, antes de la venta (costo previo).
              Para ajustar el costo del aceite, editalo en Administración.
            </p>
          </>
        )}
      </div>
    </details>
  )
}
