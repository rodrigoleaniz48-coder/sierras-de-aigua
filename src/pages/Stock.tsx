import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { Dialog } from '../components/Dialog'
import { num, ordenarPresentaciones } from '../lib/format'
import { colorProducto } from '../lib/colores'
import { ubicacionesVisiblesPorSocio } from '../lib/permisos'
import { reglaMinimo } from '../lib/minimos'

interface Producto { id: number; nombre: string; categoria: string; granel: boolean }
interface Presentacion {
  id: number; producto_id: number; nombre: string; volumen_ml: number | null
  stock_minimo: number; activo: boolean; es_pack: boolean
}
interface Tanque {
  id: number; nombre: string; capacidad_litros: number
  producto_id: number | null; variedad_libre: string | null
  campana: number | null; litros_actuales: number; notas: string | null; activo: boolean
  actualizado_en?: string
}
interface StockRow { id: number; tanque_id: number | null; presentacion_id: number; unidades: number; ubicacion_id: number }
interface MovStock { id: number; stock_id: number; tipo: string; unidades: number; venta_id: number | null; nota: string | null; fecha: string; usuario_id: string | null }
interface MovGranel {
  id: number; fecha: string; tipo: string
  tanque_origen_id: number | null; tanque_destino_id: number | null
  litros: number; nota: string | null; stock_id: number | null
  usuario_id: string | null
}
interface Perfil { id: string; nombre: string }
interface Ubicacion { id: number; nombre: string; descripcion: string | null; activo: boolean }
interface Traslado {
  id: number; fecha: string
  ubicacion_origen_id: number; ubicacion_destino_id: number
  usuario_id: string | null; nota: string | null
}
interface ItemTraslado { id: number; traslado_id: number; presentacion_id: number; unidades: number }

type Tab = 'tanques' | 'envasado' | 'envases' | 'movimientos'

export function Stock() {
  const { perfil } = useAuth()
  const puedeEscribir = !!perfil?.puede_modificar_stock
  const puedeTrasladar = puedeEscribir || !!perfil?.puede_trasladar_stock
  const ubicIdsVisibles = ubicacionesVisiblesPorSocio(perfil?.nombre)

  const [tab, setTab] = useState<Tab>('tanques')
  const [productos, setProductos] = useState<Producto[]>([])
  const [presentaciones, setPresentaciones] = useState<Presentacion[]>([])
  const [tanques, setTanques] = useState<Tanque[]>([])
  const [stock, setStock] = useState<StockRow[]>([])
  const [movsStock, setMovsStock] = useState<MovStock[]>([])
  const [perfiles, setPerfiles] = useState<Perfil[]>([])
  const [movsGranel, setMovsGranel] = useState<MovGranel[]>([])
  const [ubicaciones, setUbicaciones] = useState<Ubicacion[]>([])
  // Todas las ubicaciones (incluye las ocultas como Maldonado) solo para resolver nombres en el historial.
  const [ubicacionesAll, setUbicacionesAll] = useState<Ubicacion[]>([])
  const [traslados, setTraslados] = useState<Traslado[]>([])
  const [itemsTraslado, setItemsTraslado] = useState<ItemTraslado[]>([])
  const [cargando, setCargando] = useState(true)

  const [envasar, setEnvasar] = useState(false)
  const [ajusteEnv, setAjusteEnv] = useState(false)
  const [ajustePresId, setAjustePresId] = useState<number | null>(null)
  const [trasegar, setTrasegar] = useState(false)
  const [trasladar, setTrasladar] = useState(false)
  const [cargarCosecha, setCargarCosecha] = useState(false)
  const [mermaMuestra, setMermaMuestra] = useState(false)
  const [tanqueEdit, setTanqueEdit] = useState<Tanque | null>(null)
  const [masAccionesAbierto, setMasAccionesAbierto] = useState(false)

  async function cargar() {
    setCargando(true)
    const [p, pr, t, s, mS, mG, u, tr, it, pf] = await Promise.all([
      supabase.from('productos').select('id,nombre,categoria,granel').order('nombre'),
      supabase.from('presentaciones').select('id,producto_id,nombre,volumen_ml,stock_minimo,activo,es_pack'),
      supabase.from('tanques').select('*').order('id'),
      supabase.from('stock').select('*'),
      supabase.from('movimientos_stock').select('*').order('fecha', { ascending: false }).limit(100),
      supabase.from('movimientos_granel').select('*').order('fecha', { ascending: false }).limit(100),
      supabase.from('ubicaciones').select('*').eq('activo', true).order('id'),
      supabase.from('traslados').select('*').order('fecha', { ascending: false }).limit(100),
      supabase.from('items_traslado').select('*'),
      supabase.from('perfiles').select('id,nombre'),
    ])
    setProductos((p.data as Producto[]) ?? [])
    setPresentaciones((pr.data as Presentacion[]) ?? [])
    setTanques((t.data as Tanque[]) ?? [])
    setStock(((s.data as StockRow[]) ?? []).filter((x) => ubicIdsVisibles.includes(x.ubicacion_id)))
    setMovsStock((mS.data as MovStock[]) ?? [])
    setMovsGranel((mG.data as MovGranel[]) ?? [])
    // Filtrar ubicaciones que el socio puede ver (Maldonado queda excluido del stock de empresa)
    const allUbic = (u.data as Ubicacion[]) ?? []
    setUbicacionesAll(allUbic)
    setUbicaciones(allUbic.filter((x) => ubicIdsVisibles.includes(x.id)))
    setTraslados((tr.data as Traslado[]) ?? [])
    setItemsTraslado((it.data as ItemTraslado[]) ?? [])
    setPerfiles((pf.data as Perfil[]) ?? [])
    setCargando(false)
  }
  useEffect(() => { cargar() }, [])

  const prodPorId = useMemo(() => new Map(productos.map((x) => [x.id, x])), [productos])
  const presPorId = useMemo(() => new Map(presentaciones.map((x) => [x.id, x])), [presentaciones])
  const tanquePorId = useMemo(() => new Map(tanques.map((x) => [x.id, x])), [tanques])
  const ubicPorId = useMemo(() => new Map(ubicacionesAll.map((x) => [x.id, x])), [ubicacionesAll])

  // KPI: aceite total (granel + envasado equivalente en litros)
  const litrosGranelTotal = useMemo(() => tanques.reduce((s, t) => s + Number(t.litros_actuales), 0), [tanques])
  const litrosEnvasadosTotal = useMemo(() => {
    let total = 0
    for (const s of stock) {
      const p = presPorId.get(s.presentacion_id)
      const prod = p ? prodPorId.get(p.producto_id) : null
      if (!p || !prod || prod.categoria !== 'aceite') continue
      if (!p.volumen_ml) continue // packs y sin volumen no cuentan
      total += (s.unidades * p.volumen_ml) / 1000
    }
    return total
  }, [stock, presPorId, prodPorId])

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold text-oliva-900">Stock</h1>
          <p className="text-sm text-oliva-700 mt-1">
            Tanques de granel y stock envasado. Cada venta descuenta unidades automáticamente.
          </p>
        </div>
        {(puedeEscribir || puedeTrasladar) && (
          <>
            {/* Desktop: todos los botones inline (sm en adelante) */}
            <div className="hidden sm:flex gap-2 flex-wrap">
              {puedeEscribir && <button className="btn-secondary" onClick={() => setCargarCosecha(true)}>+ Cargar cosecha</button>}
              {puedeEscribir && <button className="btn-secondary" onClick={() => setTrasegar(true)}>Trasegar / blend</button>}
              {puedeEscribir && <button className="btn-secondary" onClick={() => setMermaMuestra(true)}>Merma / muestra</button>}
              {puedeTrasladar && <button className="btn-secondary" onClick={() => setTrasladar(true)}>Trasladar</button>}
              {puedeEscribir && <button className="btn-secondary" onClick={() => setAjusteEnv(true)}>Ajuste envasado</button>}
              {puedeEscribir && <button className="btn-primary" onClick={() => setEnvasar(true)}>Envasar</button>}
            </div>
            {/* Mobile: Envasar + Trasladar visibles, resto detras de "Mas" */}
            <div className="sm:hidden flex gap-2">
              {puedeEscribir && <button className="btn-primary text-sm px-3 py-1.5" onClick={() => setEnvasar(true)}>Envasar</button>}
              {puedeTrasladar && <button className="btn-secondary text-sm px-3 py-1.5" onClick={() => setTrasladar(true)}>Trasladar</button>}
              <button
                type="button"
                className="btn-secondary text-sm px-3 py-1.5"
                onClick={() => setMasAccionesAbierto(true)}
              >
                Más ▾
              </button>
            </div>
          </>
        )}
      </div>

      {/* KPI: aceite total */}
      <div className="card p-4 grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <div className="text-xs uppercase tracking-wide text-oliva-600">Granel en tanques</div>
          <div className="text-2xl font-semibold text-oliva-900 tabular-nums">{num(litrosGranelTotal)} L</div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-oliva-600">Envasado (aceite en botellas)</div>
          <div className="text-2xl font-semibold text-oliva-900 tabular-nums">{num(litrosEnvasadosTotal)} L</div>
        </div>
        <div className="border-t sm:border-t-0 sm:border-l border-oliva-100 pt-3 sm:pt-0 sm:pl-4">
          <div className="text-xs uppercase tracking-wide text-oliva-600">🫒 Aceite total</div>
          <div className="text-2xl font-bold text-aceite-600 tabular-nums">{num(litrosGranelTotal + litrosEnvasadosTotal)} L</div>
        </div>
      </div>

      <div className="flex gap-1 border-b border-oliva-100 overflow-x-auto">
        {(['tanques', 'envasado', 'envases', 'movimientos'] as Tab[]).map((t) => (
          <button
            key={t}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px whitespace-nowrap transition ${
              tab === t ? 'border-oliva-700 text-oliva-900' : 'border-transparent text-oliva-600 hover:text-oliva-900'
            }`}
            onClick={() => setTab(t)}
          >
            {t === 'tanques' ? 'Tanques (granel)' : t === 'envasado' ? 'Stock envasado' : t === 'envases' ? 'Envases vacíos' : 'Movimientos'}
          </button>
        ))}
      </div>

      {cargando && <div className="card p-6 text-sm text-oliva-700">Cargando…</div>}

      {!cargando && tab === 'tanques' && (
        <TanquesGrid tanques={tanques} prodPorId={prodPorId} onEditar={setTanqueEdit} puedeEditar={puedeEscribir} />
      )}

      {!cargando && tab === 'envasado' && (
        <EnvasadoView
          productos={productos.filter((p) => p.categoria !== 'envases_vacios' && p.categoria !== 'servicio')}
          presentaciones={presentaciones.filter((p) => {
            if (p.es_pack) return false
            const prod = productos.find((x) => x.id === p.producto_id)
            return prod?.categoria !== 'envases_vacios' && prod?.categoria !== 'servicio'
          })}
          stock={stock}
          ubicaciones={ubicaciones}
          puedeEditar={puedeEscribir}
          onEditar={(presId) => { setAjustePresId(presId); setAjusteEnv(true) }}
        />
      )}

      {!cargando && tab === 'envases' && (
        <EnvasadoView
          productos={productos.filter((p) => p.categoria === 'envases_vacios')}
          presentaciones={presentaciones}
          stock={stock}
          ubicaciones={ubicaciones}
          puedeEditar={puedeEscribir}
          onEditar={(presId) => { setAjustePresId(presId); setAjusteEnv(true) }}
        />
      )}

      {!cargando && tab === 'movimientos' && (
        <MovimientosView
          movsStock={movsStock}
          movsGranel={movsGranel}
          traslados={traslados}
          itemsTraslado={itemsTraslado}
          stock={stock}
          presPorId={presPorId}
          prodPorId={prodPorId}
          tanquePorId={tanquePorId}
          ubicPorId={ubicPorId}
          perfiles={perfiles}
          puedeEscribir={puedeEscribir}
          onCambio={cargar}
        />
      )}

      <EnvasarDialog
        abierto={envasar}
        tanques={tanques.filter((t) => t.activo && Number(t.litros_actuales) > 0)}
        presentaciones={presentaciones.filter((x) => x.activo && x.volumen_ml)}
        prodPorId={prodPorId}
        productos={productos}
        stock={stock}
        onCerrar={() => setEnvasar(false)}
        onOk={() => { setEnvasar(false); cargar() }}
      />

      <AjusteEnvasadoDialog
        abierto={ajusteEnv}
        presentaciones={presentaciones.filter((x) => x.activo && !x.es_pack)}
        prodPorId={prodPorId}
        stock={stock}
        tanques={tanques}
        ubicaciones={ubicaciones}
        presIdInicial={ajustePresId}
        onCerrar={() => { setAjusteEnv(false); setAjustePresId(null) }}
        onOk={() => { setAjusteEnv(false); setAjustePresId(null); cargar() }}
      />

      <TrasladarDialog
        abierto={trasladar}
        ubicaciones={ubicaciones}
        presentaciones={presentaciones.filter((x) => x.activo && !x.es_pack)}
        stock={stock}
        prodPorId={prodPorId}
        onCerrar={() => setTrasladar(false)}
        onOk={() => { setTrasladar(false); cargar() }}
      />

      <TrasegarDialog
        abierto={trasegar}
        tanques={tanques.filter((t) => t.activo)}
        prodPorId={prodPorId}
        onCerrar={() => setTrasegar(false)}
        onOk={() => { setTrasegar(false); cargar() }}
      />

      <CargarCosechaDialog
        abierto={cargarCosecha}
        tanques={tanques.filter((t) => t.activo)}
        productos={productos.filter((p) => p.granel)}
        prodPorId={prodPorId}
        onCerrar={() => setCargarCosecha(false)}
        onOk={() => { setCargarCosecha(false); cargar() }}
      />

      <MermaMuestraDialog
        abierto={mermaMuestra}
        tanques={tanques.filter((t) => t.activo && Number(t.litros_actuales) > 0)}
        prodPorId={prodPorId}
        onCerrar={() => setMermaMuestra(false)}
        onOk={() => { setMermaMuestra(false); cargar() }}
      />

      <TanqueEditDialog
        abierto={tanqueEdit !== null}
        tanque={tanqueEdit}
        productos={productos.filter((p) => p.granel)}
        onCerrar={() => setTanqueEdit(null)}
        onOk={() => { setTanqueEdit(null); cargar() }}
      />

      {/* Bottom sheet mobile: "Mas acciones" de stock. Se abre desde el boton "Mas". */}
      {masAccionesAbierto && (
        <div
          className="sm:hidden fixed inset-0 z-50 bg-black/40 flex items-end"
          onClick={() => setMasAccionesAbierto(false)}
        >
          <div
            className="w-full bg-white rounded-t-2xl shadow-xl p-3 space-y-1"
            onClick={(e) => e.stopPropagation()}
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
          >
            <div className="flex items-center justify-between px-2 py-1 mb-1 border-b border-oliva-100">
              <div className="text-xs uppercase tracking-widest text-oliva-500 font-bold">Acciones de stock</div>
              <button className="text-2xl leading-none text-oliva-500 hover:text-oliva-900" onClick={() => setMasAccionesAbierto(false)} aria-label="Cerrar">×</button>
            </div>
            {puedeEscribir && (
              <button className="w-full text-left px-3 py-3 rounded-md hover:bg-oliva-50 text-oliva-900 text-sm font-medium" onClick={() => { setMasAccionesAbierto(false); setCargarCosecha(true) }}>
                🫒 Cargar cosecha
              </button>
            )}
            {puedeEscribir && (
              <button className="w-full text-left px-3 py-3 rounded-md hover:bg-oliva-50 text-oliva-900 text-sm font-medium" onClick={() => { setMasAccionesAbierto(false); setTrasegar(true) }}>
                🔀 Trasegar / blend
              </button>
            )}
            {puedeEscribir && (
              <button className="w-full text-left px-3 py-3 rounded-md hover:bg-oliva-50 text-oliva-900 text-sm font-medium" onClick={() => { setMasAccionesAbierto(false); setMermaMuestra(true) }}>
                🧪 Merma / muestra
              </button>
            )}
            {puedeEscribir && (
              <button className="w-full text-left px-3 py-3 rounded-md hover:bg-oliva-50 text-oliva-900 text-sm font-medium" onClick={() => { setMasAccionesAbierto(false); setAjusteEnv(true) }}>
                📝 Ajuste envasado
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================
// Vistas
// ============================================================

function contenidoDe(t: Tanque, prodPorId: Map<number, Producto>) {
  if (t.producto_id) return prodPorId.get(t.producto_id)?.nombre ?? '—'
  if (t.variedad_libre) return t.variedad_libre
  return 'Vacío'
}

function TanquesGrid({
  tanques, prodPorId, onEditar, puedeEditar,
}: {
  tanques: Tanque[]
  prodPorId: Map<number, Producto>
  onEditar: (t: Tanque) => void
  puedeEditar: boolean
}) {
  if (tanques.length === 0) {
    return <div className="card p-6 text-sm text-oliva-700">No hay tanques cargados.</div>
  }
  const totalCap = tanques.reduce((s, t) => s + Number(t.capacidad_litros), 0)
  const totalActual = tanques.reduce((s, t) => s + Number(t.litros_actuales), 0)

  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap gap-6">
        <div>
          <div className="text-xs uppercase tracking-wide text-oliva-600">Total granel</div>
          <div className="text-2xl font-semibold text-oliva-900 tabular-nums">{num(totalActual)} L</div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-oliva-600">Capacidad</div>
          <div className="text-2xl font-semibold text-oliva-900 tabular-nums">{num(totalCap)} L</div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-oliva-600">Ocupación</div>
          <div className="text-2xl font-semibold text-oliva-900 tabular-nums">
            {totalCap ? Math.round((totalActual / totalCap) * 100) : 0}%
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {tanques.map((t) => (
          <TanqueCard key={t.id} tanque={t} prodPorId={prodPorId} onEditar={() => onEditar(t)} puedeEditar={puedeEditar} />
        ))}
      </div>
    </div>
  )
}

function TanqueCard({
  tanque, prodPorId, onEditar, puedeEditar,
}: {
  tanque: Tanque
  prodPorId: Map<number, Producto>
  onEditar: () => void
  puedeEditar: boolean
}) {
  const cap = Number(tanque.capacidad_litros) || 1
  const actual = Number(tanque.litros_actuales)
  const pct = Math.min(100, Math.round((actual / cap) * 100))
  const contenido = contenidoDe(tanque, prodPorId)
  const vacio = actual === 0
  const color = colorProducto(vacio ? null : contenido)

  return (
    <div className={`card p-4 flex flex-col gap-3 border-2 ${color.card} ${!tanque.activo ? 'opacity-60' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-lg font-semibold text-oliva-900">{tanque.nombre}</div>
          <div className={`text-sm ${vacio ? 'italic text-oliva-500' : 'text-oliva-800'}`}>{contenido}</div>
          {tanque.campana && !vacio && (
            <div className="text-xs text-oliva-600 mt-0.5">Campaña {tanque.campana}</div>
          )}
        </div>
        {puedeEditar && (
          <button
            className="text-xs text-oliva-700 hover:text-oliva-900 underline"
            onClick={onEditar}
          >
            Editar
          </button>
        )}
      </div>

      {/* Barra visual tipo "tanque" */}
      <div className="relative h-24 rounded-lg border-2 border-oliva-200 overflow-hidden bg-white/70">
        <div
          className={`absolute bottom-0 left-0 right-0 transition-all ${vacio ? '' : color.fill}`}
          style={{ height: `${pct}%` }}
        />
        <div className="absolute inset-0 flex items-end justify-center pb-1">
          <div className="text-xs font-medium text-oliva-900 bg-white/80 rounded px-2 py-0.5 tabular-nums">
            {num(actual)} L
          </div>
        </div>
      </div>

      <div className="flex justify-between text-xs text-oliva-600 tabular-nums">
        <span>{pct}% ocupación</span>
        <span>Cap. {num(cap)} L</span>
      </div>

      {tanque.notas && (
        <div className="text-xs text-oliva-600 italic">{tanque.notas}</div>
      )}
    </div>
  )
}

// Orden pedido: blend suave → intenso → picual → premiado → sin filtrar → resto (no-aceite al final)
function ordenProducto(p: Producto): number {
  if (p.categoria !== 'aceite') return 100
  const n = p.nombre.toLowerCase()
  if (n.includes('suave')) return 1
  if (n.includes('intenso')) return 2
  if (n.includes('picual')) return 3
  if (n.includes('premiado')) return 4
  if (n.includes('sin filtrar')) return 5
  return 50 // aceites no listados: antes de no-aceite pero después de los conocidos
}

function EnvasadoView({
  productos, presentaciones, stock, ubicaciones, puedeEditar, onEditar,
}: {
  productos: Producto[]
  presentaciones: Presentacion[]
  stock: StockRow[]
  ubicaciones: Ubicacion[]
  puedeEditar: boolean
  onEditar: (presId: number) => void
}) {
  // Agrupar: producto → presentaciones → stock por ubicación
  const grupos = useMemo(() => {
    const porPres = new Map<number, { porUbic: Map<number, number>; total: number }>()
    for (const s of stock) {
      const g = porPres.get(s.presentacion_id) ?? { porUbic: new Map(), total: 0 }
      g.porUbic.set(s.ubicacion_id, (g.porUbic.get(s.ubicacion_id) ?? 0) + s.unidades)
      g.total += s.unidades
      porPres.set(s.presentacion_id, g)
    }
    const map = new Map<number, { prod: Producto; presentaciones: { pres: Presentacion; porUbic: Map<number, number>; total: number }[]; totalProducto: number }>()
    for (const p of presentaciones) {
      const prod = productos.find((x) => x.id === p.producto_id)
      if (!prod) continue
      const g = porPres.get(p.id) ?? { porUbic: new Map<number, number>(), total: 0 }
      const entry = map.get(prod.id) ?? { prod, presentaciones: [], totalProducto: 0 }
      entry.presentaciones.push({ pres: p, porUbic: g.porUbic, total: g.total })
      entry.totalProducto += g.total
      map.set(prod.id, entry)
    }
    // Sort: presentaciones dentro de cada producto por volumen_ml asc, productos por nombre
    for (const [, e] of map) {
      e.presentaciones.sort((a, b) => (a.pres.volumen_ml ?? 0) - (b.pres.volumen_ml ?? 0))
    }
    return [...map.values()].sort((a, b) => {
      const oa = ordenProducto(a.prod)
      const ob = ordenProducto(b.prod)
      if (oa !== ob) return oa - ob
      return a.prod.nombre.localeCompare(b.prod.nombre)
    })
  }, [productos, presentaciones, stock])

  if (grupos.length === 0) {
    return <div className="card p-6 text-sm text-oliva-700">Sin presentaciones cargadas.</div>
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
      {grupos.map(({ prod, presentaciones: pres, totalProducto }) => {
        const color = colorProducto(prod.nombre)
        return (
          <div key={prod.id} className={`rounded-xl border-2 ${color.card} overflow-hidden`}>
            {/* Header producto */}
            <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-oliva-100/60">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-3 h-3 rounded-full ${color.dot} shrink-0`}></span>
                <span className="font-semibold text-oliva-900 truncate">{prod.nombre}</span>
              </div>
              <span className="text-xs text-oliva-600 tabular-nums shrink-0">{totalProducto} u</span>
            </div>
            {/* Presentaciones */}
            <div className="divide-y divide-oliva-100/60">
              {pres.map(({ pres: p, porUbic, total }) => {
                const presBaja = ubicaciones.some((u) => {
                  const r = reglaMinimo(prod.categoria, u.id)
                  return r.min > 0 && (porUbic.get(u.id) ?? 0) < r.min
                })
                return (
                  <div key={p.id} className="px-3 py-2 bg-white/60">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm text-oliva-800 font-medium truncate">{p.nombre}</div>
                      <div className="flex items-center gap-2 shrink-0">
                        {presBaja && <span className="text-[10px] rounded-full bg-red-100 text-red-800 px-1.5 py-[1px] uppercase tracking-wide">bajo</span>}
                        <span className={`text-sm tabular-nums font-semibold ${total === 0 ? 'text-oliva-400' : 'text-oliva-900'}`}>{total}</span>
                        {puedeEditar && (
                          <button
                            type="button"
                            className="text-xs text-oliva-700 hover:text-oliva-900"
                            title="Ajustar stock"
                            onClick={() => onEditar(p.id)}
                          >
                            ✎
                          </button>
                        )}
                      </div>
                    </div>
                    {/* Desglose por ubicación (chips chicos) */}
                    <div className="flex flex-wrap gap-1 mt-1">
                      {ubicaciones.map((u) => {
                        const n = porUbic.get(u.id) ?? 0
                        const r = reglaMinimo(prod.categoria, u.id)
                        const chipBaja = r.min > 0 && n < r.min
                        const cls = chipBaja
                          ? 'bg-red-100 text-red-800'
                          : n === 0 ? 'bg-oliva-100/60 text-oliva-400' : 'bg-oliva-100 text-oliva-800'
                        return (
                          <span
                            key={u.id}
                            className={`text-[10px] px-1.5 py-[1px] rounded-full ${cls}`}
                            title={r.min > 0 ? `${u.nombre} · mín ${r.min}` : u.nombre}
                          >
                            {u.nombre.slice(0, 3)} <span className="tabular-nums font-semibold">{n}</span>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function MovimientosView({
  movsStock, movsGranel, traslados, itemsTraslado, stock, presPorId, prodPorId, tanquePorId, ubicPorId, perfiles,
  puedeEscribir, onCambio,
}: {
  movsStock: MovStock[]
  movsGranel: MovGranel[]
  traslados: Traslado[]
  itemsTraslado: ItemTraslado[]
  stock: StockRow[]
  presPorId: Map<number, Presentacion>
  prodPorId: Map<number, Producto>
  tanquePorId: Map<number, Tanque>
  ubicPorId: Map<number, Ubicacion>
  perfiles: Perfil[]
  puedeEscribir: boolean
  onCambio: () => void
}) {
  const stockPorId = useMemo(() => new Map(stock.map((s) => [s.id, s])), [stock])
  const nombrePorUsr = useMemo(() => new Map(perfiles.map((p) => [p.id, p.nombre])), [perfiles])
  const usrLabel = (id: string | null | undefined): string => id ? (nombrePorUsr.get(id) ?? '?') : '—'
  // Retiro de granel que un admin puede corregir (cambiar tipo/nota) o anular (devolver litros).
  const [corregir, setCorregir] = useState<MovGranel | null>(null)

  type Row = {
    key: string; fecha: string; tipo: string; que: string
    detalle: string; cantidad: string; nota: string | null; scope: 'granel' | 'envasado' | 'traslado'
    usuario: string; granel?: MovGranel
  }

  function tanqueLabel(id: number | null): string | null {
    if (!id) return null
    const t = tanquePorId.get(id)
    if (!t) return `T${id}`
    const contenido = t.producto_id
      ? prodPorId.get(t.producto_id)?.nombre
      : t.variedad_libre
    const camp = t.campana ? ` ${t.campana}` : ''
    return contenido ? `${t.nombre} · ${contenido}${camp}` : t.nombre
  }

  const filas: Row[] = useMemo(() => {
    const gr: Row[] = movsGranel.map((m) => {
      const org = tanqueLabel(m.tanque_origen_id)
      const dest = tanqueLabel(m.tanque_destino_id)
      const detalle = m.tipo === 'trasegar' ? `${org} → ${dest}`
        : m.tipo === 'cargar'   ? `→ ${dest}`
        : m.tipo === 'envasar'  ? `${org} → envasado`
        : `${org ?? dest ?? '—'}`
      return {
        key: `g${m.id}`, fecha: m.fecha, tipo: m.tipo, que: 'granel',
        detalle, cantidad: `${Number(m.litros).toString()} L`, nota: m.nota, scope: 'granel',
        usuario: usrLabel(m.usuario_id), granel: m,
      }
    })
    const st: Row[] = movsStock.map((m) => {
      const s = stockPorId.get(m.stock_id)
      const pres = s ? presPorId.get(s.presentacion_id) : undefined
      const prod = pres ? prodPorId.get(pres.producto_id) : undefined
      const ubic = s ? ubicPorId.get(s.ubicacion_id)?.nombre : ''
      return {
        key: `s${m.id}`, fecha: m.fecha, tipo: m.tipo, que: 'envasado',
        detalle: `${prod?.nombre ?? '—'} · ${pres?.nombre ?? '—'}${ubic ? ` @ ${ubic}` : ''}`,
        cantidad: `${m.unidades > 0 ? '+' : ''}${m.unidades} u`,
        nota: m.nota, scope: 'envasado',
        usuario: usrLabel(m.usuario_id),
      }
    })
    const tr: Row[] = traslados.map((t) => {
      const org = ubicPorId.get(t.ubicacion_origen_id)?.nombre ?? '—'
      const dest = ubicPorId.get(t.ubicacion_destino_id)?.nombre ?? '—'
      const items = itemsTraslado.filter((i) => i.traslado_id === t.id)
      const resumen = items.map((i) => {
        const p = presPorId.get(i.presentacion_id)
        const prod = p ? prodPorId.get(p.producto_id) : null
        return `${i.unidades}× ${prod?.nombre ?? ''} ${p?.nombre ?? ''}`.trim()
      }).join(', ')
      const totalU = items.reduce((s, i) => s + i.unidades, 0)
      return {
        key: `t${t.id}`, fecha: t.fecha, tipo: 'traslado', que: 'traslado',
        detalle: `${org} → ${dest} · ${resumen || '(sin items)'}`,
        cantidad: `${totalU} u`,
        nota: t.nota, scope: 'traslado',
        usuario: usrLabel(t.usuario_id),
      }
    })
    return [...gr, ...st, ...tr].sort((a, b) => (a.fecha < b.fecha ? 1 : -1))
  }, [movsStock, movsGranel, traslados, itemsTraslado, stock, presPorId, prodPorId, tanquePorId, ubicPorId, stockPorId, nombrePorUsr])

  if (filas.length === 0) return <div className="card p-6 text-sm text-oliva-700">Sin movimientos todavía.</div>

  return (
    <div className="card p-0 overflow-x-auto">
      <table className="w-full text-sm min-w-[820px]">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-oliva-600 border-b border-oliva-100 bg-oliva-50">
            <th className="py-2 px-4">Fecha</th>
            <th className="py-2 px-4">Capa</th>
            <th className="py-2 px-4">Tipo</th>
            <th className="py-2 px-4">Detalle</th>
            <th className="py-2 px-4 text-right">Cantidad</th>
            <th className="py-2 px-4">Usuario</th>
            <th className="py-2 px-4">Nota</th>
            {puedeEscribir && <th className="py-2 px-4"></th>}
          </tr>
        </thead>
        <tbody>
          {filas.map((r) => (
            <tr key={r.key} className="border-b border-oliva-100/70 last:border-0">
              <td className="py-2 px-4 tabular-nums text-oliva-600 whitespace-nowrap">{new Date(r.fecha).toLocaleString('es-UY')}</td>
              <td className="py-2 px-4 text-xs text-oliva-600 uppercase">{r.scope}</td>
              <td className="py-2 px-4">
                <span className={`text-[11px] uppercase tracking-wide rounded-full px-2 py-[1px] ${badgeTipo(r.tipo)}`}>{labelTipo(r.tipo)}</span>
              </td>
              <td className="py-2 px-4 text-oliva-800">{r.detalle}</td>
              <td className={`py-2 px-4 text-right tabular-nums font-medium ${r.cantidad.startsWith('-') ? 'text-red-700' : 'text-oliva-900'}`}>{r.cantidad}</td>
              <td className="py-2 px-4 text-xs text-oliva-700 whitespace-nowrap">{r.usuario}</td>
              <td className="py-2 px-4 text-oliva-600 truncate max-w-[240px]">{r.nota ?? ''}</td>
              {puedeEscribir && (
                <td className="py-2 px-4 text-right whitespace-nowrap">
                  {r.granel && esRetiroGranel(r.tipo) ? (
                    <button className="text-xs text-oliva-700 underline hover:text-oliva-900" onClick={() => setCorregir(r.granel!)}>Corregir</button>
                  ) : (
                    <span className="text-oliva-300">—</span>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {corregir && (
        <CorregirRetiroDialog
          mov={corregir}
          tanquePorId={tanquePorId}
          onCerrar={() => setCorregir(null)}
          onOk={() => { setCorregir(null); onCambio() }}
        />
      )}
    </div>
  )
}

// Tipos de retiro de granel que descuentan aceite sin venta (todos registran costo de elaboracion).
type TipoRetiro = 'merma' | 'muestra' | 'degustacion' | 'consumo_interno'

// Solo los retiros se pueden corregir/anular desde la lista (afectan unicamente litros del tanque).
// envasar/cargar/trasegar tienen efectos sobre stock envasado o envases y no se tocan aca.
const TIPOS_RETIRO: TipoRetiro[] = ['merma', 'muestra', 'degustacion', 'consumo_interno']
function esRetiroGranel(t: string): boolean {
  return (TIPOS_RETIRO as string[]).includes(t)
}

// Dialogo para corregir un retiro de granel ya cargado (solo admin). Dos modos:
//  - Editar: cambia el tipo y/o la nota. No toca litros (todos los retiros descuentan igual).
//  - Anular: devuelve los litros al tanque de origen y borra el movimiento.
function CorregirRetiroDialog({
  mov, tanquePorId, onCerrar, onOk,
}: {
  mov: MovGranel
  tanquePorId: Map<number, Tanque>
  onCerrar: () => void
  onOk: () => void
}) {
  const [modo, setModo] = useState<'editar' | 'anular'>('editar')
  const [tipo, setTipo] = useState<TipoRetiro>(mov.tipo as TipoRetiro)
  const [nota, setNota] = useState(mov.nota ?? '')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const tanque = mov.tanque_origen_id ? tanquePorId.get(mov.tanque_origen_id) : undefined
  const litros = Number(mov.litros)

  async function guardar() {
    setGuardando(true); setError(null)

    if (modo === 'editar') {
      const { error: e } = await supabase.from('movimientos_granel')
        .update({ tipo, nota: nota.trim() || null }).eq('id', mov.id)
      if (e) { setError(e.message); setGuardando(false); return }
      setGuardando(false); onOk(); return
    }

    // Anular: devolver litros al tanque de origen y borrar el movimiento.
    if (!mov.tanque_origen_id) {
      setError('Este retiro no tiene tanque de origen; no se puede anular automáticamente.')
      setGuardando(false); return
    }
    // Leer litros frescos del tanque para no pisar cambios recientes.
    const { data: t, error: eT } = await supabase.from('tanques')
      .select('litros_actuales').eq('id', mov.tanque_origen_id).single()
    if (eT || !t) { setError(eT?.message ?? 'No se encontró el tanque de origen.'); setGuardando(false); return }
    const nuevo = Number((t as { litros_actuales: number }).litros_actuales) + litros
    const { error: e1 } = await supabase.from('tanques')
      .update({ litros_actuales: nuevo, actualizado_en: new Date().toISOString() })
      .eq('id', mov.tanque_origen_id)
    if (e1) { setError(e1.message); setGuardando(false); return }
    const { error: e2 } = await supabase.from('movimientos_granel').delete().eq('id', mov.id)
    if (e2) { setError(e2.message); setGuardando(false); return }
    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={true} onCerrar={onCerrar} titulo="Corregir retiro de granel">
      <div className="space-y-4">
        <div className="text-sm text-oliva-700">
          {labelTipo(mov.tipo)} · {litros} L{tanque ? ` · ${tanque.nombre}` : ''} · {new Date(mov.fecha).toLocaleString('es-UY')}
        </div>

        <div className="flex gap-1 border-b border-oliva-100">
          {(['editar', 'anular'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`px-3 py-1.5 text-sm font-medium border-b-2 -mb-px ${modo === m ? 'border-oliva-700 text-oliva-900' : 'border-transparent text-oliva-600 hover:text-oliva-900'}`}
              onClick={() => { setModo(m); setError(null) }}
            >
              {m === 'editar' ? 'Cambiar tipo / nota' : 'Anular'}
            </button>
          ))}
        </div>

        {modo === 'editar' ? (
          <>
            <div>
              <label className="label">Tipo</label>
              <select className="input" value={tipo} onChange={(e) => setTipo(e.target.value as TipoRetiro)}>
                <option value="merma">Merma (pérdida)</option>
                <option value="muestra">Muestra / análisis</option>
                <option value="degustacion">Degustación</option>
                <option value="consumo_interno">Consumo interno</option>
              </select>
              <p className="text-[11px] text-oliva-500 mt-1">Solo cambia la clasificación; los litros del tanque no se modifican.</p>
            </div>
            <div>
              <label className="label">Nota</label>
              <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} />
            </div>
          </>
        ) : (
          <div className="card p-3 text-sm bg-red-50 border-red-200 text-red-800">
            Se va a <b>eliminar</b> este retiro y <b>devolver {litros} L</b> al tanque{tanque ? ` ${tanque.nombre}` : ' de origen'}. Esta acción no se puede deshacer.
          </div>
        )}

        {error && <div className="text-sm text-red-700">{error}</div>}

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCerrar} disabled={guardando}>Cancelar</button>
          <button
            type="button"
            className={modo === 'anular' ? 'px-4 py-2 rounded-md text-white bg-red-600 hover:bg-red-700 text-sm font-medium disabled:opacity-50' : 'btn-primary'}
            onClick={guardar}
            disabled={guardando}
          >
            {guardando ? 'Guardando…' : modo === 'anular' ? 'Anular y devolver litros' : 'Guardar'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

// Etiqueta legible del tipo de movimiento (el valor crudo puede tener guion bajo/sin acento).
function labelTipo(t: string): string {
  switch (t) {
    case 'consumo_interno': return 'consumo interno'
    case 'degustacion':     return 'degustación'
    default:                return t
  }
}

function badgeTipo(t: string) {
  switch (t) {
    case 'envasado':
    case 'envasar':   return 'bg-oliva-100 text-oliva-800'
    case 'cargar':    return 'bg-aceite-500/15 text-aceite-600'
    case 'trasegar':  return 'bg-tierra-100 text-tierra-800'
    case 'traslado':  return 'bg-blue-100 text-blue-800'
    case 'venta':     return 'bg-aceite-500/10 text-aceite-600'
    case 'merma':     return 'bg-red-100 text-red-800'
    case 'muestra':
    case 'degustacion': return 'bg-oliva-200 text-oliva-800'
    case 'consumo_interno': return 'bg-tierra-100 text-tierra-800'
    case 'ajuste':    return 'bg-tierra-100 text-tierra-800'
    default:          return 'bg-oliva-100 text-oliva-700'
  }
}

// ============================================================
// Dialogs
// ============================================================

function EnvasarDialog({
  abierto, tanques, presentaciones, prodPorId, productos, stock, onCerrar, onOk,
}: {
  abierto: boolean
  tanques: Tanque[]
  presentaciones: Presentacion[]
  prodPorId: Map<number, Producto>
  productos: Producto[]
  stock: StockRow[]
  onCerrar: () => void
  onOk: () => void
}) {
  const [tanqueId, setTanqueId] = useState<string>('')
  const [presentacionId, setPresentacionId] = useState<string>('')
  const [unidades, setUnidades] = useState<string>('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setTanqueId(''); setPresentacionId(''); setUnidades(''); setNota(''); setError(null)
  }, [abierto])

  const tanque = tanques.find((t) => t.id === Number(tanqueId))
  const presDelTanque = tanque?.producto_id
    ? presentaciones.filter((p) => p.producto_id === tanque.producto_id && p.volumen_ml)
    : []
  const pres = presDelTanque.find((p) => p.id === Number(presentacionId))
  const litrosNecesarios = pres && unidades ? (Number(unidades) * (pres.volumen_ml ?? 0)) / 1000 : 0
  const litrosOk = tanque ? litrosNecesarios <= Number(tanque.litros_actuales) + 0.0001 : false

  // Envase vacio correspondiente al volumen de la presentacion a envasar.
  // Regla: producto categoria='envases_vacios' y nombre generico "Envases vacios"
  // (excluye specialties como "Envases Vina Eden"). Match por volumen_ml.
  const prodEnvasesGenerico = productos.find((p) => p.categoria === 'envases_vacios' && p.nombre.toLowerCase().includes('vacios') && !p.nombre.toLowerCase().includes('vina'))
  const presEnvaseVacio = (pres && prodEnvasesGenerico)
    ? presentaciones.find((p) => p.producto_id === prodEnvasesGenerico.id && p.volumen_ml === pres.volumen_ml)
    : undefined
  const stockEnvaseAlmazara = presEnvaseVacio
    ? stock.filter((s) => s.presentacion_id === presEnvaseVacio.id && s.ubicacion_id === 1).reduce((s, x) => s + Number(x.unidades), 0)
    : 0
  const nUnidades = Number(unidades) || 0
  const envasesFaltan = presEnvaseVacio ? Math.max(0, nUnidades - stockEnvaseAlmazara) : 0

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!tanque || !pres) return
    const n = Number(unidades)
    if (!n || n <= 0) { setError('Unidades > 0'); return }
    if (!litrosOk) { setError(`Faltan litros. Necesarios: ${litrosNecesarios} L; disponibles: ${tanque.litros_actuales} L.`); return }

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    // 1) Descontar del tanque
    const { error: e1 } = await supabase.from('tanques')
      .update({ litros_actuales: Number(tanque.litros_actuales) - litrosNecesarios, actualizado_en: new Date().toISOString() })
      .eq('id', tanque.id)
    if (e1) { setError(e1.message); setGuardando(false); return }

    // 2) Upsert en stock (siempre a Almazara, ubicacion_id = 1)
    const { data: existente } = await supabase.from('stock')
      .select('id,unidades').eq('tanque_id', tanque.id).eq('presentacion_id', pres.id).eq('ubicacion_id', 1).maybeSingle()
    let stockId: number
    if (existente) {
      const { error: e2 } = await supabase.from('stock')
        .update({ unidades: existente.unidades + n, actualizado_en: new Date().toISOString() })
        .eq('id', existente.id)
      if (e2) { setError(e2.message); setGuardando(false); return }
      stockId = existente.id
    } else {
      const { data: creado, error: e2 } = await supabase.from('stock')
        .insert({ tanque_id: tanque.id, presentacion_id: pres.id, unidades: n, ubicacion_id: 1 }).select('id').single()
      if (e2 || !creado) { setError(e2?.message ?? 'error'); setGuardando(false); return }
      stockId = creado.id
    }

    // 3) Movimiento de granel
    const { error: e3 } = await supabase.from('movimientos_granel').insert({
      tipo: 'envasar', tanque_origen_id: tanque.id, litros: litrosNecesarios,
      stock_id: stockId, usuario_id: user?.id ?? null, nota: nota.trim() || null,
    })
    if (e3) { setError(e3.message); setGuardando(false); return }

    // 4) Movimiento de stock (unidades +)
    await supabase.from('movimientos_stock').insert({
      stock_id: stockId, tipo: 'envasado', unidades: n,
      usuario_id: user?.id ?? null, nota: nota.trim() || `Envasado desde ${tanque.nombre}`,
    })

    // 5) Descontar envases vacios del mismo volumen (categoria envases_vacios, generico).
    //    Se hace en Almazara (donde ocurre el envasado). Puede quedar negativo si no
    //    hay stock suficiente cargado — se avisa arriba pero no bloquea.
    if (presEnvaseVacio) {
      const { data: sEnvase } = await supabase.from('stock')
        .select('id,unidades')
        .eq('presentacion_id', presEnvaseVacio.id).eq('ubicacion_id', 1).is('tanque_id', null)
        .maybeSingle()
      let envaseStockId: number | null = null
      if (sEnvase) {
        await supabase.from('stock')
          .update({ unidades: Number(sEnvase.unidades) - n, actualizado_en: new Date().toISOString() })
          .eq('id', sEnvase.id)
        envaseStockId = sEnvase.id
      } else {
        // Sin fila previa: crear con -n (queda negativo hasta que se cargue el stock real)
        const { data: creado } = await supabase.from('stock')
          .insert({ presentacion_id: presEnvaseVacio.id, ubicacion_id: 1, tanque_id: null, unidades: -n })
          .select('id').single()
        envaseStockId = creado?.id ?? null
      }
      if (envaseStockId) {
        await supabase.from('movimientos_stock').insert({
          stock_id: envaseStockId, tipo: 'envasado', unidades: -n,
          usuario_id: user?.id ?? null,
          nota: `Consumo de envase vacio por envasado de ${n} u de ${pres.nombre} desde ${tanque.nombre}`,
        })
      }
    }

    setGuardando(false)
    onOk()
  }

  const tanquesConProd = tanques.filter((t) => t.producto_id)

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Envasar (granel → unidades)" ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <div>
          <label className="label">Tanque</label>
          <select className="input" value={tanqueId} onChange={(e) => { setTanqueId(e.target.value); setPresentacionId('') }} required>
            <option value="">— Elegir tanque —</option>
            {tanquesConProd.map((t) => {
              const prod = t.producto_id ? prodPorId.get(t.producto_id) : null
              return (
                <option key={t.id} value={t.id}>
                  {t.nombre} · {prod?.nombre} {t.campana ? `· ${t.campana}` : ''} · {num(t.litros_actuales)} L
                </option>
              )
            })}
          </select>
          {tanquesConProd.length === 0 && (
            <p className="text-xs text-red-700 mt-1">Ningún tanque activo mapea a un producto vendible.</p>
          )}
        </div>

        {tanque && (
          <>
            <div>
              <label className="label">Presentación</label>
              <select className="input" value={presentacionId} onChange={(e) => setPresentacionId(e.target.value)} required>
                <option value="">— Elegir presentación —</option>
                {ordenarPresentaciones(presDelTanque, prodPorId).map((p) => (
                  <option key={p.id} value={p.id}>{p.nombre} ({p.volumen_ml} ml)</option>
                ))}
              </select>
              {presDelTanque.length === 0 && (
                <p className="text-xs text-red-700 mt-1">Sin presentaciones con volumen para este producto.</p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Unidades a envasar</label>
                <input className="input" type="number" min="1" step="1" value={unidades} onChange={(e) => setUnidades(e.target.value)} required />
              </div>
              <div>
                <label className="label">Litros que se consumen</label>
                <div className={`input flex items-center tabular-nums ${!litrosOk && unidades ? 'text-red-700' : ''}`}>
                  {num(litrosNecesarios)} L
                  <span className="ml-auto text-xs text-oliva-600">disp: {num(tanque.litros_actuales)}</span>
                </div>
              </div>
            </div>

            {/* Aviso de envases vacios (Almazara) — se descuentan automaticamente al envasar */}
            {pres && (
              <div className={`text-xs rounded-md p-2 ${
                !presEnvaseVacio ? 'bg-oliva-50 text-oliva-700 border border-oliva-200'
                : envasesFaltan > 0 ? 'bg-amber-50 text-amber-900 border border-amber-300'
                : 'bg-green-50 text-green-900 border border-green-200'
              }`}>
                {!presEnvaseVacio ? (
                  <>No hay presentacion de <b>envase vacio</b> de {pres.volumen_ml} ml cargada. Al envasar no se descontarán envases (creá la presentacion en Envases vacíos si querés control).</>
                ) : envasesFaltan > 0 ? (
                  <>⚠ Envases vacíos de {pres.volumen_ml} ml en Almazara: <b>{stockEnvaseAlmazara}</b>. Vas a envasar <b>{nUnidades}</b> → faltan <b>{envasesFaltan}</b>. Se envasa igual pero el stock quedará en <b>−{envasesFaltan}</b>. Ajustá luego desde Envases vacíos.</>
                ) : (
                  <>✓ Envases vacíos disponibles ({pres.volumen_ml} ml) en Almazara: <b>{stockEnvaseAlmazara}</b>. Se descontarán <b>{nUnidades}</b> al envasar → quedarán <b>{stockEnvaseAlmazara - nUnidades}</b>.</>
                )}
              </div>
            )}

            <div>
              <label className="label">Nota (opcional)</label>
              <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} />
            </div>
          </>
        )}

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando || !tanque || !pres}>{guardando ? 'Guardando…' : 'Envasar'}</button>
        </div>
      </form>
    </Dialog>
  )
}

function AjusteEnvasadoDialog({
  abierto, presentaciones, prodPorId, stock, tanques, ubicaciones, presIdInicial, onCerrar, onOk,
}: {
  abierto: boolean
  presentaciones: Presentacion[]
  prodPorId: Map<number, Producto>
  stock: StockRow[]
  tanques: Tanque[]
  ubicaciones: Ubicacion[]
  presIdInicial?: number | null
  onCerrar: () => void
  onOk: () => void
}) {
  const [presentacionId, setPresentacionId] = useState<string>('')
  const [tanqueId, setTanqueId] = useState<string>('')  // opcional
  const [ubicacionId, setUbicacionId] = useState<string>('1')  // Almazara por defecto
  const [delta, setDelta] = useState<string>('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setPresentacionId(presIdInicial ? String(presIdInicial) : '')
    setTanqueId(''); setUbicacionId('1'); setDelta(''); setNota(''); setError(null)
  }, [abierto, presIdInicial])

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    const pres = presentaciones.find((p) => p.id === Number(presentacionId))
    if (!pres) return
    const d = Number(delta)
    if (!d) { setError('Ingresá una cantidad distinta de 0'); return }
    const ubicNum = Number(ubicacionId) || 1

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    const tanqueNum = tanqueId ? Number(tanqueId) : null
    const existente = stock.find((s) =>
      s.presentacion_id === pres.id
      && (s.tanque_id ?? null) === tanqueNum
      && s.ubicacion_id === ubicNum
    )
    let stockId: number
    if (existente) {
      const nueva = existente.unidades + d
      if (nueva < 0) { setError(`Quedaría stock negativo (${nueva}).`); setGuardando(false); return }
      const { error: e2 } = await supabase.from('stock')
        .update({ unidades: nueva, actualizado_en: new Date().toISOString() }).eq('id', existente.id)
      if (e2) { setError(e2.message); setGuardando(false); return }
      stockId = existente.id
    } else {
      if (d < 0) { setError('No hay stock previo para ajustar negativo.'); setGuardando(false); return }
      const { data: creado, error: e2 } = await supabase.from('stock')
        .insert({ tanque_id: tanqueNum, presentacion_id: pres.id, unidades: d, ubicacion_id: ubicNum }).select('id').single()
      if (e2 || !creado) { setError(e2?.message ?? 'error'); setGuardando(false); return }
      stockId = creado.id
    }

    await supabase.from('movimientos_stock').insert({
      stock_id: stockId, tipo: 'ajuste', unidades: d,
      usuario_id: user?.id ?? null, nota: nota.trim() || 'Ajuste manual',
    })

    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Ajuste manual de stock envasado" ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <p className="text-xs text-oliva-600">
          Usalo para carga inicial (producto ya envasado antes de la app), correcciones de conteo, o mermas
          de envasado (rotura de botellas, etc.). Poné cantidades negativas para restar.
        </p>

        <div>
          <label className="label">Presentación</label>
          <select className="input" value={presentacionId} onChange={(e) => setPresentacionId(e.target.value)} required>
            <option value="">— Elegir —</option>
            {ordenarPresentaciones(presentaciones, prodPorId).map((p) => {
              const prod = prodPorId.get(p.producto_id)
              return (
                <option key={p.id} value={p.id}>{prod?.nombre} · {p.nombre}</option>
              )
            })}
          </select>
        </div>

        <div>
          <label className="label">Ubicación</label>
          <select className="input" value={ubicacionId} onChange={(e) => setUbicacionId(e.target.value)} required>
            {ubicaciones.map((u) => (
              <option key={u.id} value={u.id}>{u.nombre}</option>
            ))}
          </select>
          <p className="text-xs text-oliva-600 mt-1">
            Dónde queda ese stock físicamente (Almazara / Maldonado / Montevideo).
          </p>
        </div>

        <div>
          <label className="label">Tanque de origen (opcional)</label>
          <select className="input" value={tanqueId} onChange={(e) => setTanqueId(e.target.value)}>
            <option value="">— sin asociar (carga externa) —</option>
            {tanques.map((t) => (
              <option key={t.id} value={t.id}>{t.nombre} · {contenidoDe(t, prodPorId)}{t.campana ? ` ${t.campana}` : ''}</option>
            ))}
          </select>
          <p className="text-xs text-oliva-600 mt-1">
            Solo si querés dejar registrado de qué tanque proviene ese stock ya envasado.
          </p>
        </div>

        <div>
          <label className="label">Cantidad (+ para sumar, − para restar)</label>
          <input className="input" type="number" step="1" value={delta} onChange={(e) => setDelta(e.target.value)} required />
        </div>

        <div>
          <label className="label">Motivo / nota</label>
          <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="ej: Carga inicial Picual" />
        </div>

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Aplicar ajuste'}</button>
        </div>
      </form>
    </Dialog>
  )
}

function TrasegarDialog({
  abierto, tanques, prodPorId, onCerrar, onOk,
}: {
  abierto: boolean
  tanques: Tanque[]
  prodPorId: Map<number, Producto>
  onCerrar: () => void
  onOk: () => void
}) {
  const [origenId, setOrigenId] = useState<string>('')
  const [destinoId, setDestinoId] = useState<string>('')
  const [litros, setLitros] = useState<string>('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setOrigenId(''); setDestinoId(''); setLitros(''); setNota(''); setError(null)
  }, [abierto])

  const origen = tanques.find((t) => t.id === Number(origenId))
  const destino = tanques.find((t) => t.id === Number(destinoId))
  const L = Number(litros) || 0
  const espacioDest = destino ? Number(destino.capacidad_litros) - Number(destino.litros_actuales) : Infinity
  const okOrigen = origen ? L <= Number(origen.litros_actuales) : false
  const okDestino = destino ? L <= espacioDest : true

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!origen || !destino) return
    if (origen.id === destino.id) { setError('Origen y destino deben ser distintos.'); return }
    if (!L || L <= 0) { setError('Litros > 0'); return }
    if (!okOrigen) { setError(`El tanque origen solo tiene ${origen.litros_actuales} L.`); return }
    if (!okDestino) { setError(`En el destino solo entran ${espacioDest} L más.`); return }

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    const { error: e1 } = await supabase.from('tanques')
      .update({ litros_actuales: Number(origen.litros_actuales) - L, actualizado_en: new Date().toISOString() })
      .eq('id', origen.id)
    if (e1) { setError(e1.message); setGuardando(false); return }

    // Si destino estaba vacío, hereda contenido/campana del origen
    const patch: Partial<Tanque> = { litros_actuales: Number(destino.litros_actuales) + L, actualizado_en: new Date().toISOString() }
    if (Number(destino.litros_actuales) === 0) {
      patch.producto_id = origen.producto_id
      patch.variedad_libre = origen.variedad_libre
      patch.campana = origen.campana
    }
    const { error: e2 } = await supabase.from('tanques').update(patch).eq('id', destino.id)
    if (e2) { setError(e2.message); setGuardando(false); return }

    const { error: e3 } = await supabase.from('movimientos_granel').insert({
      tipo: 'trasegar', tanque_origen_id: origen.id, tanque_destino_id: destino.id,
      litros: L, usuario_id: user?.id ?? null, nota: nota.trim() || null,
    })
    if (e3) { setError(e3.message); setGuardando(false); return }

    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Trasegar / armar blend" ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <p className="text-xs text-oliva-600">
          Movés litros de un tanque a otro. Si el destino está vacío, hereda el contenido y campana
          del origen. Para armar un blend con varios orígenes, hacé un trasiego por cada tanque origen.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Origen</label>
            <select className="input" value={origenId} onChange={(e) => setOrigenId(e.target.value)} required>
              <option value="">— Elegir —</option>
              {tanques.filter((t) => Number(t.litros_actuales) > 0).map((t) => (
                <option key={t.id} value={t.id}>{t.nombre} · {contenidoDe(t, prodPorId)} · {num(t.litros_actuales)} L</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Destino</label>
            <select className="input" value={destinoId} onChange={(e) => setDestinoId(e.target.value)} required>
              <option value="">— Elegir —</option>
              {tanques.map((t) => (
                <option key={t.id} value={t.id}>{t.nombre} · {contenidoDe(t, prodPorId)} · {num(t.litros_actuales)}/{num(t.capacidad_litros)} L</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Litros a mover</label>
            <input className="input" type="number" min="0.01" step="0.01" value={litros} onChange={(e) => setLitros(e.target.value)} required />
          </div>
          <div>
            <label className="label">Nota</label>
            <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="ej: Armado blend intenso" />
          </div>
        </div>

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Trasegar'}</button>
        </div>
      </form>
    </Dialog>
  )
}

function CargarCosechaDialog({
  abierto, tanques, productos, prodPorId, onCerrar, onOk,
}: {
  abierto: boolean
  tanques: Tanque[]
  productos: Producto[]
  prodPorId: Map<number, Producto>
  onCerrar: () => void
  onOk: () => void
}) {
  const anio = new Date().getFullYear()
  const [tanqueId, setTanqueId] = useState<string>('')
  const [litros, setLitros] = useState<string>('')
  const [productoId, setProductoId] = useState<string>('')
  const [variedadLibre, setVariedadLibre] = useState<string>('')
  const [campana, setCampana] = useState<string>(String(anio))
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setTanqueId(''); setLitros(''); setProductoId(''); setVariedadLibre('')
    setCampana(String(anio)); setNota(''); setError(null)
  }, [abierto, anio])

  const tanque = tanques.find((t) => t.id === Number(tanqueId))
  const vacio = tanque && Number(tanque.litros_actuales) === 0
  const L = Number(litros) || 0
  const espacio = tanque ? Number(tanque.capacidad_litros) - Number(tanque.litros_actuales) : 0
  const okEspacio = tanque ? L <= espacio : true

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!tanque) return
    if (!L || L <= 0) { setError('Litros > 0'); return }
    if (!okEspacio) { setError(`No entra: capacidad libre ${espacio} L.`); return }

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    const patch: Partial<Tanque> = {
      litros_actuales: Number(tanque.litros_actuales) + L,
      actualizado_en: new Date().toISOString(),
    }
    // Si el tanque estaba vacío, tomamos contenido nuevo del formulario
    if (vacio) {
      patch.producto_id = productoId ? Number(productoId) : null
      patch.variedad_libre = productoId ? null : (variedadLibre.trim() || null)
      patch.campana = Number(campana)
    }
    const { error: e1 } = await supabase.from('tanques').update(patch).eq('id', tanque.id)
    if (e1) { setError(e1.message); setGuardando(false); return }

    const { error: e2 } = await supabase.from('movimientos_granel').insert({
      tipo: 'cargar', tanque_destino_id: tanque.id, litros: L,
      usuario_id: user?.id ?? null, nota: nota.trim() || null,
    })
    if (e2) { setError(e2.message); setGuardando(false); return }

    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Cargar cosecha en tanque" ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <div>
          <label className="label">Tanque destino</label>
          <select className="input" value={tanqueId} onChange={(e) => setTanqueId(e.target.value)} required>
            <option value="">— Elegir —</option>
            {tanques.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nombre} · {contenidoDe(t, prodPorId)} · {num(t.litros_actuales)}/{num(t.capacidad_litros)} L
              </option>
            ))}
          </select>
        </div>

        {tanque && (
          <>
            <div>
              <label className="label">Litros a cargar</label>
              <input className="input" type="number" min="0.01" step="0.01" value={litros} onChange={(e) => setLitros(e.target.value)} required />
              <p className={`text-xs mt-1 ${okEspacio ? 'text-oliva-600' : 'text-red-700'}`}>
                Espacio libre: {num(espacio)} L
              </p>
            </div>

            {vacio && (
              <div className="rounded-lg border border-oliva-100 p-3 bg-oliva-50/60 space-y-3">
                <div className="text-xs text-oliva-700 font-medium">Tanque vacío — definí el contenido nuevo:</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label">Producto vendible</label>
                    <select className="input" value={productoId} onChange={(e) => setProductoId(e.target.value)}>
                      <option value="">— ninguno (materia prima) —</option>
                      {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="label">Variedad libre (si no es vendible)</label>
                    <input className="input" value={variedadLibre} onChange={(e) => setVariedadLibre(e.target.value)} disabled={!!productoId} placeholder="ej: Coratina pura" />
                  </div>
                  <div>
                    <label className="label">Campaña</label>
                    <input className="input" type="number" min="2000" max="2100" value={campana} onChange={(e) => setCampana(e.target.value)} required />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="label">Nota</label>
              <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="ej: Cosecha 2026 primer día" />
            </div>
          </>
        )}

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando || !tanque}>{guardando ? 'Guardando…' : 'Cargar'}</button>
        </div>
      </form>
    </Dialog>
  )
}

function MermaMuestraDialog({
  abierto, tanques, prodPorId, onCerrar, onOk,
}: {
  abierto: boolean
  tanques: Tanque[]
  prodPorId: Map<number, Producto>
  onCerrar: () => void
  onOk: () => void
}) {
  const [tanqueId, setTanqueId] = useState<string>('')
  const [tipo, setTipo] = useState<TipoRetiro>('merma')
  const [litros, setLitros] = useState<string>('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setTanqueId(''); setTipo('merma'); setLitros(''); setNota(''); setError(null)
  }, [abierto])

  const tanque = tanques.find((t) => t.id === Number(tanqueId))
  const L = Number(litros) || 0
  const ok = tanque ? L <= Number(tanque.litros_actuales) : false

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!tanque) return
    if (!L || L <= 0) { setError('Litros > 0'); return }
    if (!ok) { setError(`Solo hay ${tanque.litros_actuales} L en el tanque.`); return }

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    const { error: e1 } = await supabase.from('tanques')
      .update({ litros_actuales: Number(tanque.litros_actuales) - L, actualizado_en: new Date().toISOString() })
      .eq('id', tanque.id)
    if (e1) { setError(e1.message); setGuardando(false); return }

    const { error: e2 } = await supabase.from('movimientos_granel').insert({
      tipo, tanque_origen_id: tanque.id, litros: L,
      usuario_id: user?.id ?? null, nota: nota.trim() || null,
    })
    if (e2) { setError(e2.message); setGuardando(false); return }

    // Nota: el retiro NO registra un costo aparte. Bajo criterio caja el costo del aceite ya
    // se gastó al pagar la producción, así que contabilizarlo de nuevo sería doble conteo.

    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Retiro de granel (merma, muestra, etc.)">
      <form onSubmit={guardar} className="space-y-4">
        <div>
          <label className="label">Tipo</label>
          <select className="input" value={tipo} onChange={(e) => setTipo(e.target.value as TipoRetiro)}>
            <option value="merma">Merma (pérdida)</option>
            <option value="muestra">Muestra / análisis</option>
            <option value="degustacion">Degustación</option>
            <option value="consumo_interno">Consumo interno</option>
          </select>
          <p className="text-[11px] text-oliva-500 mt-1">
            Descuenta litros del tanque y registra el movimiento. No genera un gasto: el costo del aceite ya está en los gastos de producción.
          </p>
        </div>
        <div>
          <label className="label">Tanque</label>
          <select className="input" value={tanqueId} onChange={(e) => setTanqueId(e.target.value)} required>
            <option value="">— Elegir —</option>
            {tanques.map((t) => (
              <option key={t.id} value={t.id}>{t.nombre} · {contenidoDe(t, prodPorId)} · {num(t.litros_actuales)} L</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Litros</label>
          <input className="input" type="number" min="0.01" step="0.01" value={litros} onChange={(e) => setLitros(e.target.value)} required />
        </div>
        <div>
          <label className="label">Nota</label>
          <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} />
        </div>

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Registrar'}</button>
        </div>
      </form>
    </Dialog>
  )
}

function TanqueEditDialog({
  abierto, tanque, productos, onCerrar, onOk,
}: {
  abierto: boolean
  tanque: Tanque | null
  productos: Producto[]
  onCerrar: () => void
  onOk: () => void
}) {
  const [nombre, setNombre] = useState('')
  const [cap, setCap] = useState('')
  const [productoId, setProductoId] = useState<string>('')
  const [variedadLibre, setVariedadLibre] = useState('')
  const [campana, setCampana] = useState('')
  const [notas, setNotas] = useState('')
  const [activo, setActivo] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto || !tanque) return
    setNombre(tanque.nombre)
    setCap(String(tanque.capacidad_litros))
    setProductoId(tanque.producto_id ? String(tanque.producto_id) : '')
    setVariedadLibre(tanque.variedad_libre ?? '')
    setCampana(tanque.campana ? String(tanque.campana) : '')
    setNotas(tanque.notas ?? '')
    setActivo(tanque.activo)
    setError(null)
  }, [abierto, tanque])

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!tanque) return
    setGuardando(true); setError(null)
    const { error } = await supabase.from('tanques').update({
      nombre: nombre.trim(),
      capacidad_litros: Number(cap) || tanque.capacidad_litros,
      producto_id: productoId ? Number(productoId) : null,
      variedad_libre: productoId ? null : (variedadLibre.trim() || null),
      campana: campana ? Number(campana) : null,
      notas: notas.trim() || null,
      activo,
      actualizado_en: new Date().toISOString(),
    }).eq('id', tanque.id)
    setGuardando(false)
    if (error) setError(error.message); else onOk()
  }

  if (!tanque) return null

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo={`Editar ${tanque.nombre}`} ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Nombre</label>
            <input className="input" value={nombre} onChange={(e) => setNombre(e.target.value)} required />
          </div>
          <div>
            <label className="label">Capacidad (L)</label>
            <input className="input" type="number" min="1" step="1" value={cap} onChange={(e) => setCap(e.target.value)} required />
          </div>
          <div>
            <label className="label">Producto vendible</label>
            <select className="input" value={productoId} onChange={(e) => setProductoId(e.target.value)}>
              <option value="">— ninguno —</option>
              {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Variedad libre</label>
            <input className="input" value={variedadLibre} onChange={(e) => setVariedadLibre(e.target.value)} disabled={!!productoId} />
          </div>
          <div>
            <label className="label">Campaña</label>
            <input className="input" type="number" min="2000" max="2100" value={campana} onChange={(e) => setCampana(e.target.value)} />
          </div>
          <div className="flex items-end gap-2">
            <input id="tk-act" type="checkbox" className="h-4 w-4 accent-oliva-700" checked={activo} onChange={(e) => setActivo(e.target.checked)} />
            <label htmlFor="tk-act" className="text-sm text-oliva-800">Activo</label>
          </div>
          <div className="sm:col-span-2">
            <label className="label">Notas</label>
            <textarea className="input min-h-[60px]" value={notas} onChange={(e) => setNotas(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-oliva-600">
          Los litros actuales solo se cambian con acciones (cargar/envasar/trasegar/merma).
          Si necesitás corregirlos, usá "Merma / muestra" para bajar o "Cargar cosecha" para subir.
        </p>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Dialog>
  )
}

// ============================================================
// Diálogo: Trasladar stock envasado entre ubicaciones (multi-línea)
// ============================================================

interface LineaTraslado { key: string; presentacion_id: number | null; unidades: number }

function nuevaLineaTraslado(): LineaTraslado {
  return { key: crypto.randomUUID(), presentacion_id: null, unidades: 1 }
}

function TrasladarDialog({
  abierto, ubicaciones, presentaciones, stock, prodPorId, onCerrar, onOk,
}: {
  abierto: boolean
  ubicaciones: Ubicacion[]
  presentaciones: Presentacion[]
  stock: StockRow[]
  prodPorId: Map<number, Producto>
  onCerrar: () => void
  onOk: () => void
}) {
  const [origenId, setOrigenId] = useState<string>('1')
  const [destinoId, setDestinoId] = useState<string>('')
  const [nota, setNota] = useState('')
  const [lineas, setLineas] = useState<LineaTraslado[]>([nuevaLineaTraslado()])
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) return
    setOrigenId('1'); setDestinoId(''); setNota('')
    setLineas([nuevaLineaTraslado()]); setError(null)
  }, [abierto])

  const origen = Number(origenId)
  const destino = Number(destinoId)

  // Presentaciones disponibles en el origen (con stock > 0)
  const presDisponibles = useMemo(() => {
    const stockPorPres = new Map<number, number>()
    for (const s of stock) {
      if (s.ubicacion_id !== origen) continue
      stockPorPres.set(s.presentacion_id, (stockPorPres.get(s.presentacion_id) ?? 0) + s.unidades)
    }
    return presentaciones
      .filter((p) => (stockPorPres.get(p.id) ?? 0) > 0)
      .map((p) => ({ pres: p, prod: prodPorId.get(p.producto_id), disp: stockPorPres.get(p.id) ?? 0 }))
      .sort((a, b) => {
        const catOrden: Record<string, number> = { aceite: 0, aceituna: 100, miel: 200, vinagre: 300, jabon: 400, servicio: 500 }
        const ca = catOrden[a.prod?.categoria ?? ''] ?? 999, cb = catOrden[b.prod?.categoria ?? ''] ?? 999
        if (ca !== cb) return ca - cb
        const na = a.prod?.nombre ?? '', nb = b.prod?.nombre ?? ''
        if (na !== nb) return na.localeCompare(nb)
        return (b.pres.volumen_ml ?? 0) - (a.pres.volumen_ml ?? 0)
      })
  }, [stock, presentaciones, prodPorId, origen])

  function disponibleEnOrigen(presId: number | null): number {
    if (!presId) return 0
    return stock.filter((s) => s.ubicacion_id === origen && s.presentacion_id === presId).reduce((a, b) => a + b.unidades, 0)
  }

  function actualizarLinea(key: string, patch: Partial<LineaTraslado>) {
    setLineas((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  }
  function borrarLinea(key: string) {
    setLineas((prev) => (prev.length === 1 ? prev : prev.filter((l) => l.key !== key)))
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!origen || !destino) { setError('Elegí origen y destino.'); return }
    if (origen === destino) { setError('Origen y destino deben ser distintos.'); return }

    // Validar líneas + acumular por presentación (permite duplicados)
    const necesidad = new Map<number, number>()
    for (const l of lineas) {
      if (!l.presentacion_id) { setError('Todas las líneas necesitan una presentación.'); return }
      if (l.unidades <= 0) { setError('Las unidades deben ser > 0.'); return }
      necesidad.set(l.presentacion_id, (necesidad.get(l.presentacion_id) ?? 0) + l.unidades)
    }
    if (necesidad.size === 0) { setError('Agregá al menos una línea.'); return }

    for (const [presId, need] of necesidad) {
      const disp = disponibleEnOrigen(presId)
      if (need > disp) {
        const p = presentaciones.find((x) => x.id === presId)
        const prod = p ? prodPorId.get(p.producto_id) : null
        setError(`En ${ubicaciones.find((u) => u.id === origen)?.nombre} hay ${disp} u de ${prod?.nombre ?? ''} ${p?.nombre ?? ''}, pedís ${need}.`)
        return
      }
    }

    setGuardando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()

    // 1) Crear cabecera del traslado
    const { data: tr, error: eT } = await supabase.from('traslados').insert({
      ubicacion_origen_id: origen, ubicacion_destino_id: destino,
      usuario_id: user?.id ?? null, nota: nota.trim() || null,
    }).select('id').single()
    if (eT || !tr) { setError(eT?.message ?? 'error creando traslado'); setGuardando(false); return }

    // 2) Por cada presentación acumulada: descontar del origen (FIFO por id) y sumar al destino (upsert)
    for (const [presId, need] of necesidad) {
      let restante = need
      const filasOrig = stock
        .filter((s) => s.ubicacion_id === origen && s.presentacion_id === presId && s.unidades > 0)
        .sort((a, b) => a.id - b.id)
      for (const s of filasOrig) {
        if (restante <= 0) break
        const desc = Math.min(s.unidades, restante)
        await supabase.from('stock').update({ unidades: s.unidades - desc, actualizado_en: new Date().toISOString() }).eq('id', s.id)
        await supabase.from('movimientos_stock').insert({
          stock_id: s.id, tipo: 'ajuste', unidades: -desc,
          usuario_id: user?.id ?? null, nota: `Traslado #${tr.id} → ${ubicaciones.find((u) => u.id === destino)?.nombre}`,
        })
        restante -= desc
      }
      // Upsert destino (tanque_id = null en destino — no propagamos trazabilidad de tanque)
      const { data: dest } = await supabase.from('stock')
        .select('id,unidades')
        .eq('ubicacion_id', destino).eq('presentacion_id', presId).is('tanque_id', null)
        .maybeSingle()
      let destStockId: number
      if (dest) {
        await supabase.from('stock').update({ unidades: dest.unidades + need, actualizado_en: new Date().toISOString() }).eq('id', dest.id)
        destStockId = dest.id
      } else {
        const { data: creado } = await supabase.from('stock')
          .insert({ ubicacion_id: destino, presentacion_id: presId, tanque_id: null, unidades: need })
          .select('id').single()
        destStockId = creado?.id ?? 0
      }
      if (destStockId) {
        await supabase.from('movimientos_stock').insert({
          stock_id: destStockId, tipo: 'ajuste', unidades: need,
          usuario_id: user?.id ?? null, nota: `Traslado #${tr.id} ← ${ubicaciones.find((u) => u.id === origen)?.nombre}`,
        })
      }
    }

    // 3) Guardar items del traslado (para trazabilidad)
    const payload = [...necesidad.entries()].map(([presentacion_id, unidades]) => ({
      traslado_id: tr.id, presentacion_id, unidades,
    }))
    await supabase.from('items_traslado').insert(payload)

    setGuardando(false); onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo="Trasladar stock entre ubicaciones" ancho="lg">
      <form onSubmit={guardar} className="space-y-4">
        <p className="text-xs text-oliva-600">
          Por ejemplo, Gonzalo lleva unidades de Almazara a Maldonado, o Rodrigo/Santiago llevan de Almazara a Montevideo.
          El envasado nuevo entra siempre por Almazara y desde ahí se distribuye.
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Origen</label>
            <select className="input" value={origenId} onChange={(e) => setOrigenId(e.target.value)} required>
              {ubicaciones.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Destino</label>
            <select className="input" value={destinoId} onChange={(e) => setDestinoId(e.target.value)} required>
              <option value="">— elegir —</option>
              {ubicaciones.filter((u) => u.id !== origen).map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <div className="text-sm font-medium text-oliva-800">Presentaciones a trasladar</div>
            <button type="button" className="text-xs text-oliva-700 underline" onClick={() => setLineas((p) => [...p, nuevaLineaTraslado()])}>
              + agregar línea
            </button>
          </div>
          {lineas.map((l) => {
            const disp = disponibleEnOrigen(l.presentacion_id)
            const excede = l.unidades > disp
            return (
              <div key={l.key} className="grid grid-cols-12 gap-2 items-end p-2 rounded-lg border border-oliva-100 bg-oliva-50/60">
                <div className="col-span-8">
                  <label className="label">Presentación</label>
                  <select
                    className="input"
                    value={l.presentacion_id ?? ''}
                    onChange={(e) => actualizarLinea(l.key, { presentacion_id: e.target.value ? Number(e.target.value) : null })}
                    required
                  >
                    <option value="">— elegir —</option>
                    {presDisponibles.map(({ pres, prod, disp: d }) => (
                      <option key={pres.id} value={pres.id}>{prod?.nombre} · {pres.nombre} · disp {d}</option>
                    ))}
                  </select>
                </div>
                <div className="col-span-3">
                  <label className="label">Unidades</label>
                  <input
                    className={`input tabular-nums ${excede ? 'border-red-400 text-red-700' : ''}`}
                    type="number" min="1" step="1"
                    value={l.unidades}
                    onChange={(e) => actualizarLinea(l.key, { unidades: Number(e.target.value) || 0 })}
                    required
                  />
                </div>
                <div className="col-span-1 flex justify-end">
                  <button
                    type="button"
                    className="text-red-700 hover:text-red-900 text-lg leading-none pb-1"
                    onClick={() => borrarLinea(l.key)}
                    aria-label="Quitar línea"
                  >×</button>
                </div>
              </div>
            )
          })}
          {presDisponibles.length === 0 && (
            <p className="text-xs text-red-700">No hay stock en {ubicaciones.find((u) => u.id === origen)?.nombre ?? 'esta ubicación'}.</p>
          )}
        </div>

        <div>
          <label className="label">Nota</label>
          <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="ej: viaje del sábado" />
        </div>

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Trasladar'}</button>
        </div>
      </form>
    </Dialog>
  )
}
