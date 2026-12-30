import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { guardarObj, guardarFlag } from '../lib/persistencia'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { Dialog } from '../components/Dialog'
import { money, fFecha } from '../lib/format'
import { normalizarTelWA, usuarioDatosBancarios } from '../lib/config'
import { parsearExtractoBROU } from '../lib/parserBROU'
import { parsearExcelBanco, type ResultadoParseo } from '../lib/parserExcelBanco'
import { ConectarGmailCard } from '../components/ConectarGmailCard'
import { MargenAceiteCard } from '../components/MargenAceiteCard'
import {
  intercambiarCodigoGmail,
  sincronizarGmail,
  obtenerCorreosSincronizados,
  obtenerCuentaCorreo,
  type CuentaCorreo,
} from '../lib/gmail'
import {
  procesarCorreos,
  estadoDisplay,
  categoriaLabel,
  type Obligacion,
  type EstadoManual,
} from '../lib/obligaciones'

type Tab = 'resultados' | 'conciliacion' | 'mail'

interface Cuenta {
  id: number
  nombre: string
  banco: string
  moneda: 'UYU' | 'USD'
  numero_cuenta: string | null
  activo: boolean
  tipo: 'cta_cte' | 'caja_ahorro' | null
}
interface MovBancario {
  id: number
  cuenta_id: number
  fecha: string
  descripcion: string | null
  numero_doc: string | null
  asunto: string | null
  dependencia: string | null
  debito: number
  credito: number
  monto: number
  saldo: number | null
  conciliado_gasto_id: number | null
  conciliado_venta_id: number | null
  conciliado_ingreso_id: number | null
  conciliado_pago_id: number | null
  categoria_manual: string | null
  es_transferencia_interna: boolean
  nota: string | null
  hash_unico: string
}
interface Venta { id: number; fecha: string; total: number; con_factura: boolean; ubicacion_id: number; cliente_id: number | null; moneda?: string | null; cotizacion?: number | null; forma_pago?: string | null; entregado?: boolean; fecha_entrega?: string | null; conciliado_mov_id?: number | null }
interface Gasto { id: number; fecha: string; monto: number; moneda: 'UYU' | 'USD'; descripcion: string | null; categoria: string; socio_id: string; es_adelanto?: boolean; reembolsable?: boolean; conciliado_mov_id?: number | null; amortiza_anios?: number | null; amortiza_residual_pct?: number | null }
interface Ingreso { id: number; fecha: string; monto: number; moneda: string; descripcion: string | null; categoria_id: number | null; cuenta_id?: number | null; conciliado_mov_id?: number | null }
interface Pago { id: number; cliente_id: number | null; fecha: string; monto: number; moneda: string; medio_pago: string | null; nota: string | null; cuenta_id?: number | null }
interface CategoriaGasto { id: number; slug: string; nombre: string }
interface CategoriaIngreso { id: number; nombre: string }
interface Cliente { id: number; nombre: string; tipo?: string; telefono?: string | null; whatsapp?: string | null; saldo_inicial?: number; saldo_inicial_usd?: number; saldo_inicial_fecha?: string | null }

export function Contabilidad() {
  const { perfil } = useAuth()
  const veTodos = !!perfil?.ve_todos_gastos
  // El contador entra en modo solo lectura (ve_todos_gastos queda false a proposito).
  const soloLectura = perfil?.rol === 'contador'
  const [tab, setTabState] = useState<Tab>(() => {
    try {
      const s = sessionStorage.getItem('contabilidad_tab')
      if (s === 'resultados' || s === 'conciliacion' || s === 'mail') return s
    } catch { /* ignore */ }
    return 'resultados'
  })
  function setTab(t: Tab) {
    setTabState(t)
    try { sessionStorage.setItem('contabilidad_tab', t) } catch { /* ignore */ }
  }
  const [gmailMsg, setGmailMsg] = useState<{ ok?: boolean; error?: string } | null>(null)

  // Callback OAuth de Gmail: leer code/state de sessionStorage (guardados en main.tsx
  // antes de que Supabase o React Router pudieran limpiar la URL)
  useEffect(() => {
    const code = sessionStorage.getItem('gmail_oauth_code')
    const state = sessionStorage.getItem('gmail_oauth_state')
    if (!code || !state) return

    sessionStorage.removeItem('gmail_oauth_code')
    sessionStorage.removeItem('gmail_oauth_state')

    setTab('mail')
    setGmailMsg({ ok: undefined })
    intercambiarCodigoGmail(code, state).then((res) => {
      if (res.error) {
        setGmailMsg({ error: res.error })
      } else {
        setGmailMsg({ ok: true })
      }
    })
  }, [])

  if (!veTodos && !soloLectura) {
    return (
      <div className="card p-6 text-sm text-oliva-700">
        Esta sección es solo para administración. Si necesitás acceso, hablá con Rodrigo.
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-oliva-900">Contabilidad</h1>
        <p className="text-sm text-oliva-700 mt-1">
          Estado de resultados, conciliación bancaria y obligaciones fiscales.
        </p>
      </div>

      <div className="flex gap-1 border-b border-oliva-100 overflow-x-auto">
        {(soloLectura ? ['resultados', 'conciliacion'] as Tab[] : ['resultados', 'conciliacion', 'mail'] as Tab[]).map((t) => (
          <button
            key={t}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px whitespace-nowrap transition ${
              tab === t ? 'border-oliva-700 text-oliva-900' : 'border-transparent text-oliva-600 hover:text-oliva-900'
            }`}
            onClick={() => setTab(t)}
          >
            {t === 'resultados' ? 'Estado de resultados' : t === 'conciliacion' ? 'Conciliación bancaria' : 'Mail'}
          </button>
        ))}
      </div>

      {tab === 'resultados' && <EstadoResultados />}
      {tab === 'conciliacion' && <Conciliacion />}
      {tab === 'mail' && <Obligaciones gmailMsg={gmailMsg} />}
    </div>
  )
}

// ============================================================
// Obligaciones (facturas, impuestos, proveedores — solo con monto)
// ============================================================
function Obligaciones({ gmailMsg }: { gmailMsg: { ok?: boolean; error?: string } | null }) {
  const [cuenta, setCuenta] = useState<CuentaCorreo | null>(null)
  const [obligaciones, setObligaciones] = useState<Obligacion[]>([])
  const [sincronizando, setSincronizando] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [cargando, setCargando] = useState(true)
  const [detalle, setDetalle] = useState<Obligacion | null>(null)
  const [filtroOrg, setFiltroOrg] = useState<string>('todos')
  const [filtroEstado, setFiltroEstado] = useState<string>('activas')
  const [filtroMoneda, setFiltroMoneda] = useState<string>('todas')

  const hoy = new Date().toISOString().slice(0, 10)

  async function cargarDatos() {
    setCargando(true)
    const [c, emails] = await Promise.all([
      obtenerCuentaCorreo(),
      obtenerCorreosSincronizados(200),
    ])
    setCuenta(c)
    setObligaciones(procesarCorreos(emails, hoy))
    setCargando(false)
  }

  useEffect(() => { cargarDatos() }, [])
  useEffect(() => { if (gmailMsg?.ok) cargarDatos() }, [gmailMsg?.ok])

  async function handleSync(deep = false) {
    setSincronizando(true)
    setSyncMsg(null)
    setSyncError(null)
    const res = await sincronizarGmail(deep)
    setSincronizando(false)
    if (res.error) { setSyncError(res.error); return }
    setSyncMsg(
      res.primera_sync
        ? `Primera sincronizacion: ${res.correos_nuevos} correos fiscales importados.`
        : deep
          ? `Re-escaneo (60 dias): ${res.correos_nuevos} correos fiscales revisados.`
          : `${res.correos_nuevos} correos nuevos sincronizados.`,
    )
    cargarDatos()
  }

  async function cambiarEstadoManual(ob: Obligacion, nuevoEstado: EstadoManual) {
    const { error } = await supabase
      .from('correos_sincronizados')
      .update({ estado_manual: nuevoEstado })
      .eq('id', ob.id)
    if (error) return
    setObligaciones(prev => prev.map(o =>
      o.id === ob.id ? { ...o, estado_manual: nuevoEstado } : o,
    ))
    if (detalle?.id === ob.id) setDetalle({ ...detalle, estado_manual: nuevoEstado })
  }

  const organismos = useMemo(() => {
    const set = new Set(obligaciones.map(o => o.organismo))
    return [...set].sort()
  }, [obligaciones])

  const filtradas = useMemo(() => {
    return obligaciones.filter(ob => {
      if (filtroOrg !== 'todos' && ob.organismo !== filtroOrg) return false
      if (filtroMoneda !== 'todas' && ob.moneda !== filtroMoneda) return false
      const estadoEfectivo = ob.estado_manual ?? ob.estado
      if (filtroEstado === 'activas') return estadoEfectivo !== 'descartada' && estadoEfectivo !== 'pagada'
      if (filtroEstado === 'pendiente') return estadoEfectivo === 'pendiente' || ob.estado_manual === 'pendiente'
      if (filtroEstado === 'vencido') return ob.estado === 'vencido' && !ob.estado_manual
      if (filtroEstado === 'posible_pago') return ob.estado === 'posible_pago' && !ob.estado_manual
      if (filtroEstado === 'revisar') return estadoEfectivo === 'revisar'
      if (filtroEstado === 'pagada') return ob.estado_manual === 'pagada'
      if (filtroEstado === 'descartada') return ob.estado_manual === 'descartada'
      return true
    })
  }, [obligaciones, filtroOrg, filtroEstado, filtroMoneda])

  const activas = obligaciones.filter(o => o.estado_manual !== 'descartada' && o.estado_manual !== 'pagada')
  const vencidas = activas.filter(o => o.estado === 'vencido' && (!o.estado_manual || o.estado_manual === 'pendiente'))
  const porVencer = activas.filter(o => {
    if (!o.fecha_vencimiento || o.estado === 'vencido' || (o.estado_manual && o.estado_manual !== 'pendiente')) return false
    const diff = (new Date(o.fecha_vencimiento).getTime() - new Date(hoy).getTime()) / 86400000
    return diff >= 0 && diff <= 7
  })
  const pendientesRevision = activas.filter(o => (o.estado_manual === 'revisar' || o.estado === 'revisar'))
  const pendientesPago = activas.filter(o => o.estado !== 'posible_pago' && (!o.estado_manual || o.estado_manual === 'pendiente'))
  const totalPendienteUYU = pendientesPago.filter(o => o.moneda !== 'USD').reduce((s, o) => s + (o.importe ?? 0), 0)
  const totalPendienteUSD = pendientesPago.filter(o => o.moneda === 'USD').reduce((s, o) => s + (o.importe ?? 0), 0)

  function formatFecha(f: string) {
    return new Date(f + 'T12:00:00').toLocaleDateString('es-UY')
  }

  return (
    <div className="space-y-4">
      {gmailMsg && gmailMsg.ok === undefined && (
        <div className="card p-4 text-sm text-oliva-600">Conectando cuenta de Gmail…</div>
      )}
      {gmailMsg?.ok && (
        <div className="card p-3 text-sm text-green-700 bg-green-50 border-green-200">
          Cuenta de Gmail conectada correctamente.
        </div>
      )}
      {gmailMsg?.error && (
        <div className="card p-3 text-sm text-red-700 bg-red-50 border-red-200">
          Error al conectar Gmail: {gmailMsg.error}
        </div>
      )}

      <ConectarGmailCard recargar={gmailMsg?.ok === true} />

      {cuenta && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-oliva-700">
              {cuenta.ultima_sync
                ? `Ultima sync: ${new Date(cuenta.ultima_sync).toLocaleString('es-UY')}`
                : 'Sin sincronizar todavia'}
              {obligaciones.length > 0 && ` · ${obligaciones.length} obligacion${obligaciones.length === 1 ? '' : 'es'}`}
            </div>
            <div className="flex gap-2 items-center">
              <button className="btn-primary" onClick={() => handleSync(false)} disabled={sincronizando}>
                {sincronizando ? 'Sincronizando…' : cuenta.ultima_sync ? 'Sincronizar nuevas' : 'Primera sincronizacion'}
              </button>
              {cuenta.ultima_sync && (
                <button className="btn-secondary text-xs" onClick={() => handleSync(true)} disabled={sincronizando} title="Vuelve a revisar los últimos 60 días (recupera facturas que no se habían reconocido)">
                  🔄 Re-escanear 60 días
                </button>
              )}
            </div>
          </div>

          {syncMsg && <div className="card p-3 text-sm text-green-700 bg-green-50 border-green-200">{syncMsg}</div>}
          {syncError && <div className="card p-3 text-sm text-red-700 bg-red-50 border-red-200">{syncError}</div>}

          {obligaciones.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="card p-3">
                <div className="text-[11px] uppercase tracking-wide text-oliva-600">Activas</div>
                <div className="text-lg font-semibold tabular-nums mt-1 text-oliva-900">{activas.length}</div>
              </div>
              {vencidas.length > 0 && (
                <button onClick={() => setFiltroEstado('vencido')} className="card p-3 bg-red-50 border-red-200 text-left hover:bg-red-100 transition">
                  <div className="text-[11px] uppercase tracking-wide text-red-600">Vencidas</div>
                  <div className="text-lg font-semibold tabular-nums mt-1 text-red-700">{vencidas.length}</div>
                </button>
              )}
              {porVencer.length > 0 && (
                <button onClick={() => setFiltroEstado('pendiente')} className="card p-3 bg-amber-50 border-amber-200 text-left hover:bg-amber-100 transition">
                  <div className="text-[11px] uppercase tracking-wide text-amber-700">Vencen en 7 dias</div>
                  <div className="text-lg font-semibold tabular-nums mt-1 text-amber-800">{porVencer.length}</div>
                </button>
              )}
              {pendientesRevision.length > 0 && (
                <button onClick={() => setFiltroEstado('revisar')} className="card p-3 bg-purple-50 border-purple-200 text-left hover:bg-purple-100 transition">
                  <div className="text-[11px] uppercase tracking-wide text-purple-700">Revisar</div>
                  <div className="text-lg font-semibold tabular-nums mt-1 text-purple-800">{pendientesRevision.length}</div>
                </button>
              )}
              {(totalPendienteUYU > 0 || totalPendienteUSD > 0) && (
                <div className="card p-3">
                  <div className="text-[11px] uppercase tracking-wide text-oliva-600">Total pendiente</div>
                  {totalPendienteUYU > 0 && <div className="text-lg font-semibold tabular-nums mt-1 text-oliva-900">$ {totalPendienteUYU.toLocaleString('es-UY')}</div>}
                  {totalPendienteUSD > 0 && <div className={`${totalPendienteUYU > 0 ? 'text-sm' : 'text-lg'} font-semibold tabular-nums mt-0.5 text-oliva-700`}>US$ {totalPendienteUSD.toLocaleString('es-UY')}</div>}
                </div>
              )}
            </div>
          )}

          {obligaciones.length > 0 && (
            <div className="card p-3 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="label">Organismo</label>
                <select className="input" value={filtroOrg} onChange={e => setFiltroOrg(e.target.value)}>
                  <option value="todos">Todos</option>
                  {organismos.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Estado</label>
                <select className="input" value={filtroEstado} onChange={e => setFiltroEstado(e.target.value)}>
                  <option value="activas">Activas (sin pagadas/descartadas)</option>
                  <option value="todos">Todos</option>
                  <option value="pendiente">Pendientes</option>
                  <option value="vencido">Vencidas</option>
                  <option value="posible_pago">Posible pago</option>
                  <option value="revisar">Revisar</option>
                  <option value="pagada">Pagadas</option>
                  <option value="descartada">Descartadas</option>
                </select>
              </div>
              <div>
                <label className="label">Moneda</label>
                <select className="input" value={filtroMoneda} onChange={e => setFiltroMoneda(e.target.value)}>
                  <option value="todas">Todas</option>
                  <option value="UYU">UYU</option>
                  <option value="USD">USD</option>
                </select>
              </div>
            </div>
          )}

          {cargando ? (
            <div className="card p-4 text-sm text-oliva-600">Cargando obligaciones…</div>
          ) : obligaciones.length === 0 ? (
            <div className="card p-5 text-sm text-oliva-600 text-center">
              {cuenta.ultima_sync
                ? 'No se encontraron correos fiscales.'
                : 'Hace click en "Primera sincronizacion" para importar correos de los ultimos 30 dias.'}
            </div>
          ) : filtradas.length === 0 ? (
            <div className="card p-5 text-sm text-oliva-600 text-center">
              No hay obligaciones con los filtros seleccionados.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-xs text-oliva-600">{filtradas.length} obligacion{filtradas.length === 1 ? '' : 'es'}</div>
              {filtradas.map(ob => {
                const est = estadoDisplay(ob)
                const vencido = ob.estado === 'vencido' && !ob.estado_manual
                const proxVenc = !vencido && ob.fecha_vencimiento && (() => {
                  const diff = (new Date(ob.fecha_vencimiento!).getTime() - new Date(hoy).getTime()) / 86400000
                  return diff >= 0 && diff <= 7
                })()
                return (
                  <button
                    key={ob.id}
                    className={`card p-0 overflow-hidden w-full text-left hover:bg-oliva-50/60 transition ${
                      vencido ? 'border-red-200' : proxVenc ? 'border-amber-200' : ''
                    }`}
                    onClick={() => setDetalle(ob)}
                  >
                    <div className="px-4 py-3 flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-[10px] font-medium rounded-full px-2 py-[1px] ${est.bg} ${est.color}`}>
                            {est.label}
                          </span>
                          {ob.categoria && (
                            <span className="text-[10px] font-medium rounded-full px-2 py-[1px] bg-oliva-100 text-oliva-700">
                              {categoriaLabel(ob.categoria)}
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-oliva-900 font-medium truncate mt-1">{ob.concepto}</div>
                        <div className="flex items-center gap-2 flex-wrap mt-1">
                          <span className="text-xs text-oliva-700">{ob.organismo}</span>
                          {ob.periodo && (
                            <>
                              <span className="text-xs text-oliva-400">·</span>
                              <span className="text-xs text-oliva-600">Per. {ob.periodo}</span>
                            </>
                          )}
                          <span className="text-xs text-oliva-400">·</span>
                          <span className="text-xs tabular-nums text-oliva-600">
                            {new Date(ob.fecha_correo).toLocaleDateString('es-UY')}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        {ob.importe != null ? (
                          <div className="text-sm font-semibold tabular-nums text-oliva-900">
                            {ob.moneda === 'USD' ? 'US$ ' : '$ '}{ob.importe.toLocaleString('es-UY')}
                          </div>
                        ) : (
                          <div className="text-[11px] text-oliva-400">sin monto</div>
                        )}
                        {ob.fecha_vencimiento && (
                          <div className={`text-[11px] tabular-nums mt-0.5 ${
                            vencido ? 'text-red-700 font-medium' : proxVenc ? 'text-amber-700 font-medium' : 'text-oliva-600'
                          }`}>
                            {vencido ? 'Vencida' : proxVenc ? 'Vence' : 'Venc.'} {formatFecha(ob.fecha_vencimiento)}
                          </div>
                        )}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {detalle && (
            <DetalleObligacion ob={detalle} onCerrar={() => setDetalle(null)} onCambiarEstado={cambiarEstadoManual} onEditado={(cambios) => { setDetalle((d) => d ? { ...d, ...cambios } : d); cargarDatos() }} />
          )}
        </>
      )}
    </div>
  )
}

function DetalleObligacion({ ob, onCerrar, onCambiarEstado, onEditado }: {
  ob: Obligacion; onCerrar: () => void; onCambiarEstado: (ob: Obligacion, estado: EstadoManual) => void
  onEditado?: (cambios: { importe: number | null; moneda: 'UYU' | 'USD'; fecha_vencimiento: string | null }) => void
}) {
  const { perfil } = useAuth()
  const navigate = useNavigate()
  const est = estadoDisplay(ob)
  const [editando, setEditando] = useState(false)
  const [impEdit, setImpEdit] = useState('')
  const [monedaEdit, setMonedaEdit] = useState<'UYU' | 'USD'>('UYU')
  const [vencEdit, setVencEdit] = useState('')
  const [guardandoEdit, setGuardandoEdit] = useState(false)

  function abrirEdicion() {
    setImpEdit(ob.importe != null ? String(ob.importe) : '')
    setMonedaEdit(ob.moneda === 'USD' ? 'USD' : 'UYU')
    setVencEdit(ob.fecha_vencimiento ?? '')
    setEditando(true)
  }
  async function guardarEdicion() {
    setGuardandoEdit(true)
    const importe = impEdit.trim() === '' ? null : Number(impEdit)
    const cambios = { importe: importe != null && !isNaN(importe) ? importe : null, moneda: monedaEdit, fecha_vencimiento: vencEdit || null }
    const { error } = await supabase.from('correos_sincronizados').update({
      monto_detectado: cambios.importe, moneda_detectada: cambios.moneda, fecha_vencimiento: cambios.fecha_vencimiento,
    }).eq('id', ob.id)
    setGuardandoEdit(false)
    if (error) { alert('No se pudo guardar: ' + error.message); return }
    setEditando(false)
    onEditado?.(cambios)
  }
  function formatFecha(f: string) { return new Date(f + 'T12:00:00').toLocaleDateString('es-UY') }

  function cargarComoGasto() {
    if (!perfil) return
    const desc = [ob.organismo, ob.concepto, ob.periodo ? `Per. ${ob.periodo}` : null, ob.numero_documento ? `Doc ${ob.numero_documento}` : null]
      .filter(Boolean).join(' - ')
    const esUTE = ob.organismo?.toUpperCase() === 'UTE'
    guardarObj('borrador:nuevo-gasto', {
      fecha: new Date().toISOString().slice(0, 10),
      categoria: 'impuestos_aportes',
      monto: ob.importe != null ? String(ob.importe) : '',
      moneda: ob.moneda ?? 'UYU',
      descripcion: desc,
      metodoPago: esUTE ? 'debito_automatico' : 'transferencia',
      tipo: 'normal' as const,
      reembolsado: false,
      cuentaId: esUTE ? '1' : (perfil.cuenta_default_id ? String(perfil.cuenta_default_id) : ''),
      correoId: ob.id,
    })
    guardarFlag('dialog:nuevo-gasto', true)
    navigate('/finanzas')
  }

  const yaCargado = ob.estado_manual === 'pagada'

  return (
    <Dialog abierto={true} onCerrar={onCerrar} titulo="Detalle de obligacion" ancho="lg">
      <div className="space-y-4">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-xs font-medium rounded-full px-3 py-1 ${est.bg} ${est.color}`}>{est.label}</span>
          {ob.categoria && <span className="text-xs font-medium rounded-full px-3 py-1 bg-oliva-100 text-oliva-700">{categoriaLabel(ob.categoria)}</span>}
          {ob.tipo_obligacion && <span className="text-xs rounded-full px-2 py-[2px] bg-oliva-50 text-oliva-600">{ob.tipo_obligacion.replace(/_/g, ' ')}</span>}
          <span className="text-xs text-oliva-500 ml-auto">Confianza: {Math.round(ob.confianza * 100)}%</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <CampoDetalle label="Organismo" valor={ob.organismo} />
          <CampoDetalle label="Concepto" valor={ob.concepto} />
          <CampoDetalle label="Periodo" valor={ob.periodo ?? '—'} />
          <CampoDetalle label="Importe" valor={ob.importe != null ? `${ob.moneda === 'USD' ? 'US$ ' : '$ '}${ob.importe.toLocaleString('es-UY')}` : '—'} destaca />
          <CampoDetalle label="Moneda" valor={ob.moneda ?? '—'} />
          <CampoDetalle
            label="Vencimiento"
            valor={ob.fecha_vencimiento ? formatFecha(ob.fecha_vencimiento) : '—'}
            color={ob.estado === 'vencido' && !ob.estado_manual ? 'text-red-700' : ob.fecha_vencimiento ? 'text-amber-700' : undefined}
          />
          <CampoDetalle label="N° documento" valor={ob.numero_documento ?? '—'} />
          <CampoDetalle label="Fecha deteccion" valor={new Date(ob.fecha_correo).toLocaleDateString('es-UY')} />
          <CampoDetalle label="Remitente" valor={ob.remitente} small />
        </div>

        {/* Corregir importe/moneda/vencimiento si la detección salió mal */}
        {!editando ? (
          <button type="button" className="text-xs text-oliva-700 underline hover:text-oliva-900" onClick={abrirEdicion}>
            ✏️ Corregir importe / vencimiento
          </button>
        ) : (
          <div className="rounded-lg border border-oliva-200 bg-oliva-50 p-3 space-y-3">
            <div className="text-[11px] uppercase tracking-wide text-oliva-500">Corregir datos detectados</div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="label">Importe</label>
                <input type="number" step="0.01" className="input tabular-nums" value={impEdit} onChange={(e) => setImpEdit(e.target.value)} />
              </div>
              <div>
                <label className="label">Moneda</label>
                <select className="input" value={monedaEdit} onChange={(e) => setMonedaEdit(e.target.value as 'UYU' | 'USD')}>
                  <option value="UYU">UYU</option>
                  <option value="USD">USD</option>
                </select>
              </div>
              <div className="col-span-3">
                <label className="label">Vencimiento</label>
                <input type="date" className="input" value={vencEdit} onChange={(e) => setVencEdit(e.target.value)} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary text-xs" onClick={() => setEditando(false)} disabled={guardandoEdit}>Cancelar</button>
              <button type="button" className="text-xs px-3 py-2 rounded-lg bg-oliva-800 text-oliva-50 hover:bg-oliva-900 disabled:opacity-50" onClick={guardarEdicion} disabled={guardandoEdit}>
                {guardandoEdit ? 'Guardando…' : 'Guardar corrección'}
              </button>
            </div>
          </div>
        )}

        {ob.snippet && (
          <div>
            <div className="text-[10px] uppercase tracking-wide text-oliva-500 mb-1">Resumen del correo</div>
            <div className="text-xs text-oliva-700 leading-relaxed bg-oliva-50 rounded-lg p-3">{ob.snippet}</div>
          </div>
        )}

        <a href={ob.enlace_gmail} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-700 underline hover:text-blue-900 block">
          Ver correo original en Gmail
        </a>

        <div className="border-t border-oliva-100 pt-3">
          <button
            className="btn-primary w-full"
            onClick={cargarComoGasto}
            disabled={yaCargado}
          >
            {yaCargado
              ? 'Ya cargada como gasto'
              : ob.importe != null
                ? `Pago realizado — cargar a gastos (${ob.moneda === 'USD' ? 'US$ ' : '$ '}${ob.importe.toLocaleString('es-UY')})`
                : 'Pago realizado — cargar a gastos (ingresar monto)'}
          </button>
          <div className="text-[10px] text-oliva-500 mt-1 text-center">
            {ob.importe != null
              ? 'Se abre el formulario de gastos pre-llenado para revisar antes de guardar'
              : 'No se detectó el monto (p.ej. PDF de BSE/BPS). Se abre el formulario pre-llenado para que ingreses el importe.'}
          </div>
        </div>

        <div className="border-t border-oliva-100 pt-3">
          <div className="text-[10px] uppercase tracking-wide text-oliva-500 mb-2">Cambiar estado manualmente</div>
          <div className="flex flex-wrap gap-2">
            <button
              className={`text-xs px-3 py-1.5 rounded-lg border transition ${ob.estado_manual === 'pagada' ? 'bg-green-100 border-green-300 text-green-800' : 'border-oliva-200 text-oliva-700 hover:bg-green-50'}`}
              onClick={() => onCambiarEstado(ob, ob.estado_manual === 'pagada' ? null : 'pagada')}
            >{ob.estado_manual === 'pagada' ? 'Marcada como pagada' : 'Marcar pagada'}</button>
            <button
              className={`text-xs px-3 py-1.5 rounded-lg border transition ${ob.estado_manual === 'descartada' ? 'bg-gray-100 border-gray-300 text-gray-700' : 'border-oliva-200 text-oliva-700 hover:bg-gray-50'}`}
              onClick={() => onCambiarEstado(ob, ob.estado_manual === 'descartada' ? null : 'descartada')}
            >{ob.estado_manual === 'descartada' ? 'Marcada como descartada' : 'Descartar'}</button>
            <button
              className={`text-xs px-3 py-1.5 rounded-lg border transition ${ob.estado_manual === 'revisar' ? 'bg-purple-100 border-purple-300 text-purple-800' : 'border-oliva-200 text-oliva-700 hover:bg-purple-50'}`}
              onClick={() => onCambiarEstado(ob, ob.estado_manual === 'revisar' ? null : 'revisar')}
            >{ob.estado_manual === 'revisar' ? 'Marcada para revisar' : 'Marcar revisar'}</button>
            <button
              className={`text-xs px-3 py-1.5 rounded-lg border transition ${ob.estado_manual === 'pendiente' ? 'bg-amber-100 border-amber-300 text-amber-800' : 'border-oliva-200 text-oliva-700 hover:bg-amber-50'}`}
              onClick={() => onCambiarEstado(ob, ob.estado_manual === 'pendiente' ? null : 'pendiente')}
            >{ob.estado_manual === 'pendiente' ? 'Marcada como pendiente' : 'Marcar pendiente'}</button>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button className="btn-secondary" onClick={onCerrar}>Cerrar</button>
        </div>
      </div>
    </Dialog>
  )
}

function CampoDetalle({ label, valor, destaca, color, small }: {
  label: string; valor: string; destaca?: boolean; color?: string; small?: boolean
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-oliva-500">{label}</div>
      <div className={`mt-0.5 ${destaca ? 'text-sm font-semibold tabular-nums' : small ? 'text-[11px]' : 'text-xs'} ${color ?? 'text-oliva-800'}`}>{valor}</div>
    </div>
  )
}

// ============================================================
// Estado de resultados
// ============================================================
interface VentaMon { id: number; fecha: string; total: number; iva: number; con_factura: boolean; ubicacion_id: number; cliente_id: number | null; moneda?: 'UYU' | 'USD' | null; cotizacion?: number | null }
interface IngresoMan { id: number; fecha: string; monto: number; moneda: 'UYU' | 'USD'; categoria_id: number | null; socio_id: string | null }

// Clasificacion de ingresos/egresos para el analisis de sostenibilidad (por slug, estable).
const INGRESO_NEGOCIO_SLUGS = new Set(['ventas_aceite', 'venta_feria']) // nucleo: aceite y productos
const INGRESO_EXTRA_SLUGS = new Set(['venta_maquinaria', 'aportes_capital']) // no operativo (venta de activo / financiacion)
// El resto de categorias de ingreso se consideran "paralelos" (campo/otros operativos).
const GASTO_CAPEX_SLUGS = new Set(['olivos_inversion', 'inversion_-_almazara', 'inersion_-_casas', 'inversion_-_mejoras_fijas_alambrados_etc', 'inversion_-_maquinaria']) // inversiones (no operativo)

// Barra horizontal simple para el resumen visual (magnitud; una sola escala por grupo).
function FilaBarra({ label, valor, max, clase, moneda = 'UYU' }: { label: string; valor: number; max: number; clase: string; moneda?: 'UYU' | 'USD' }) {
  const pct = max > 0 && valor > 0 ? Math.max(2, (valor / max) * 100) : 0
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="text-oliva-800">{label}</span>
        <span className="tabular-nums text-oliva-700">{money(valor, moneda)}</span>
      </div>
      <div className="h-2.5 bg-oliva-100 rounded overflow-hidden">
        <div className={`h-full ${clase} rounded`} style={{ width: pct + '%' }} />
      </div>
    </div>
  )
}

function EstadoResultados() {
  const hoy = new Date()
  const [mes, setMes] = useState<string>(String(hoy.getMonth() + 1).padStart(2, '0'))
  const [anio, setAnio] = useState<string>(String(hoy.getFullYear()))
  const [ventas, setVentas] = useState<VentaMon[]>([])
  const [ingresos, setIngresos] = useState<IngresoMan[]>([])
  const [gastos, setGastos] = useState<Gasto[]>([])
  // Activos amortizables (inversiones con plan de amortizacion), de cualquier mes: la
  // depreciacion de un activo comprado hace anios sigue impactando los meses actuales.
  const [activos, setActivos] = useState<Gasto[]>([])
  const [ccIds, setCcIds] = useState<Set<number>>(new Set())
  const [pagos, setPagos] = useState<{ cliente_id: number | null; monto: number; moneda: string }[]>([])
  const [catIng, setCatIng] = useState<Map<number, { slug: string; nombre: string }>>(new Map())
  // Fraccion de IVA por cliente de cuenta corriente (IVA/total de sus ventas). Sirve para separar
  // el IVA de los pagos a cuenta de los que facturan; los que no facturan tienen fraccion 0.
  const [fracIvaCC, setFracIvaCC] = useState<Map<number, number>>(new Map())
  const [cargando, setCargando] = useState(true)

  const desde = `${anio}-${mes}-01`
  const ult = new Date(Number(anio), Number(mes), 0).getDate()
  const hasta = `${anio}-${mes}-${String(ult).padStart(2, '0')}`

  useEffect(() => {
    setCargando(true)
    Promise.all([
      // Reportes mensuales: las ventas cuentan en el mes de COBRO real (no de la fecha de venta).
      // Ventas "a confirmar" (potenciales) NO se incluyen.
      supabase.from('ventas').select('id,fecha,total,iva,con_factura,ubicacion_id,cliente_id,moneda,cotizacion').gte('fecha_cobro', desde).lte('fecha_cobro', hasta).neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false),
      supabase.from('gastos').select('id,fecha,monto,moneda,descripcion,categoria,socio_id,amortiza_anios,amortiza_residual_pct').gte('fecha', desde).lte('fecha', hasta).eq('es_adelanto', false),
      supabase.from('ingresos').select('id,fecha,monto,moneda,categoria_id,socio_id').gte('fecha', desde).lte('fecha', hasta),
      // Clientes de cuenta corriente: su ingreso se reconoce por el PAGO a cuenta, no por la venta.
      supabase.from('clientes').select('id').in('tipo', ['distribuidor', 'mayorista']),
      supabase.from('pagos').select('cliente_id,monto,moneda').gte('fecha', desde).lte('fecha', hasta),
      supabase.from('categorias_ingreso').select('id,slug,nombre'),
      // Todos los activos con plan de amortizacion (cualquier fecha) para la depreciacion del mes.
      supabase.from('gastos').select('id,fecha,monto,moneda,descripcion,categoria,socio_id,amortiza_anios,amortiza_residual_pct').not('amortiza_anios', 'is', null).eq('es_adelanto', false),
    ]).then(([v, g, i, cc, p, ci, act]) => {
      setVentas((v.data as VentaMon[]) ?? [])
      setGastos((g.data as Gasto[]) ?? [])
      setActivos((act.data as Gasto[]) ?? [])
      setIngresos((i.data as IngresoMan[]) ?? [])
      setCcIds(new Set(((cc.data as { id: number }[]) ?? []).map((c) => c.id)))
      setPagos((p.data as { cliente_id: number | null; monto: number; moneda: string }[]) ?? [])
      setCatIng(new Map(((ci.data as { id: number; slug: string; nombre: string }[]) ?? []).map((c) => [c.id, { slug: c.slug, nombre: c.nombre }])))
      setCargando(false)
    })
  }, [desde, hasta])

  // Fraccion de IVA de cada cliente de cuenta corriente (no depende del mes: se calcula sobre
  // todas sus ventas reales). Permite separar, al cobrarse, el IVA incluido en sus pagos.
  useEffect(() => {
    (async () => {
      const { data: cc } = await supabase.from('clientes').select('id').in('tipo', ['distribuidor', 'mayorista'])
      const ids = ((cc as { id: number }[] | null) ?? []).map((c) => c.id)
      if (ids.length === 0) { setFracIvaCC(new Map()); return }
      const { data: vs } = await supabase.from('ventas').select('cliente_id,total,iva')
        .in('cliente_id', ids).neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false)
      const agg = new Map<number, { iva: number; total: number }>()
      for (const v of ((vs as { cliente_id: number; total: number; iva: number }[] | null) ?? [])) {
        const a = agg.get(v.cliente_id) ?? { iva: 0, total: 0 }
        a.iva += Number(v.iva ?? 0); a.total += Number(v.total ?? 0)
        agg.set(v.cliente_id, a)
      }
      const frac = new Map<number, number>()
      for (const [id, a] of agg) frac.set(id, a.total > 0 ? a.iva / a.total : 0)
      setFracIvaCC(frac)
    })()
  }, [])

  // Los totales en BD (ventas.total) están en UYU e INCLUYEN IVA cuando la venta es "con factura".
  // El IVA no es ingreso (se le paga a DGI): el ingreso real es el neto = total − iva.
  // Ventas sin factura: iva = 0, así que neto = total.
  const ventaEsUSD = (v: VentaMon) => (v.moneda ?? 'UYU') === 'USD' && !!v.cotizacion && Number(v.cotizacion) > 0
  const ventaNetoUyu = (v: VentaMon) => Number(v.total) - Number(v.iva ?? 0)
  const ventaUSD = (v: VentaMon) => ventaNetoUyu(v) / Number(v.cotizacion) // neto en USD

  // Para distribuidores/mayoristas el ingreso NO cuenta por la venta (se cuenta por el pago a
  // cuenta), asi que se excluyen sus ventas y en su lugar se suman los pagos recibidos en el mes.
  const esCC = (v: VentaMon) => !!v.cliente_id && ccIds.has(v.cliente_id)
  const ventasRev = ventas.filter((v) => !esCC(v))
  const pagosCC = pagos.filter((p) => p.cliente_id && ccIds.has(p.cliente_id))
  // Los pagos a cuenta de clientes que FACTURAN traen IVA adentro: se separa por la fraccion de
  // IVA del cliente (IVA/total de sus ventas). pagosCC* = NETO (ingreso); ivaPagosCC* va a DGI.
  // Los que no facturan (Gonzalo) tienen fraccion 0, asi que el pago entero es ingreso.
  let pagosCCUYU = 0, pagosCCUSD = 0, ivaPagosCCUYU = 0, ivaPagosCCUSD = 0, facturadoCCUYU = 0
  for (const p of pagosCC) {
    const frac = fracIvaCC.get(p.cliente_id!) ?? 0
    const monto = Number(p.monto), iva = monto * frac, neto = monto - iva
    if (p.moneda === 'USD') { pagosCCUSD += neto; ivaPagosCCUSD += iva }
    else { pagosCCUYU += neto; ivaPagosCCUYU += iva; if (frac > 0) facturadoCCUYU += neto }
  }

  // Ingresos (ventas minoristas NETAS de IVA + pagos a cuenta de distribuidores NETOS + ingresos manuales) por moneda
  const ventasUYU = ventasRev.filter((v) => !ventaEsUSD(v)).reduce((s, v) => s + ventaNetoUyu(v), 0)
  const ventasUSD = ventasRev.filter((v) => ventaEsUSD(v)).reduce((s, v) => s + ventaUSD(v), 0)
  const ingresosManUYU = ingresos.filter((i) => i.moneda === 'UYU').reduce((s, i) => s + Number(i.monto), 0)
  const ingresosManUSD = ingresos.filter((i) => i.moneda === 'USD').reduce((s, i) => s + Number(i.monto), 0)
  const totalIngresosUYU = ventasUYU + ingresosManUYU + pagosCCUYU
  const totalIngresosUSD = ventasUSD + ingresosManUSD + pagosCCUSD

  // IVA cobrado en ventas con factura (minoristas + lo facturado a cuenta corriente al cobrarse) — NO es ingreso: se le paga a DGI.
  const ivaCobradoUYU = ventasRev.filter((v) => !ventaEsUSD(v)).reduce((s, v) => s + Number(v.iva ?? 0), 0) + ivaPagosCCUYU
  const ivaCobradoUSD = ventasRev.filter((v) => ventaEsUSD(v)).reduce((s, v) => s + Number(v.iva ?? 0) / Number(v.cotizacion), 0) + ivaPagosCCUSD
  const ventasConFactura = ventasRev.reduce((s, v) => s + (v.con_factura ? ventaNetoUyu(v) : 0), 0) + facturadoCCUYU

  // Egresos por moneda
  const gastosUYU = gastos.filter((g) => g.moneda === 'UYU').reduce((s, g) => s + Number(g.monto), 0)
  const gastosUSD = gastos.filter((g) => g.moneda === 'USD').reduce((s, g) => s + Number(g.monto), 0)
  const margenUYU = totalIngresosUYU - gastosUYU
  const margenUSD = totalIngresosUSD - gastosUSD

  // --- Analisis de sostenibilidad: separar negocio / paralelos / no operativo (pesos y dolares) ---
  type Par = { uyu: number; usd: number }
  const grupoIngreso = (categoriaId: number | null): 'negocio' | 'paralelo' | 'extra' => {
    const slug = categoriaId != null ? catIng.get(categoriaId)?.slug : undefined
    if (slug && INGRESO_NEGOCIO_SLUGS.has(slug)) return 'negocio'
    if (slug && INGRESO_EXTRA_SLUGS.has(slug)) return 'extra'
    return 'paralelo'
  }
  let ingNegocioManUYU = 0, ingNegocioManUSD = 0
  const paraleloPorCat = new Map<string, Par>()
  const extraPorCat = new Map<string, Par>()
  for (const i of ingresos) {
    const usd = i.moneda === 'USD'
    const monto = Number(i.monto)
    const nom = (i.categoria_id != null ? catIng.get(i.categoria_id)?.nombre : null) ?? 'Otros'
    const g = grupoIngreso(i.categoria_id)
    if (g === 'negocio') { if (usd) ingNegocioManUSD += monto; else ingNegocioManUYU += monto; continue }
    const map = g === 'extra' ? extraPorCat : paraleloPorCat
    const cur = map.get(nom) ?? { uyu: 0, usd: 0 }
    if (usd) cur.usd += monto; else cur.uyu += monto
    map.set(nom, cur)
  }
  // Negocio (productos) = ventas minoristas + cobros a cuenta de distribuidores + ingresos de categoria producto.
  const negocioVentasUYU = ventasUYU, negocioVentasUSD = ventasUSD
  const negocioDistribUYU = pagosCCUYU, negocioDistribUSD = pagosCCUSD
  const ingNegocioUYU = negocioVentasUYU + negocioDistribUYU + ingNegocioManUYU
  const ingNegocioUSD = negocioVentasUSD + negocioDistribUSD + ingNegocioManUSD
  const sum = (m: Map<string, Par>, k: 'uyu' | 'usd') => [...m.values()].reduce((s, v) => s + v[k], 0)
  const ingParaleloUYU = sum(paraleloPorCat, 'uyu'), ingParaleloUSD = sum(paraleloPorCat, 'usd')
  const ingExtraUYU = sum(extraPorCat, 'uyu'), ingExtraUSD = sum(extraPorCat, 'usd')
  // Egresos: operativos vs inversiones (capex). Las inversiones con plan de amortizacion
  // NO se cuentan enteras aca: se reparten como depreciacion mensual (ver mas abajo).
  let egCapexUYU = 0, egCapexUSD = 0, egOpexUYU = 0, egOpexUSD = 0
  for (const g of gastos) {
    const usd = g.moneda === 'USD', m = Number(g.monto), capex = GASTO_CAPEX_SLUGS.has(g.categoria)
    if (capex) {
      if (g.amortiza_anios != null) continue // amortizable: va por depreciacion, no entero
      if (usd) egCapexUSD += m; else egCapexUYU += m
    } else { if (usd) egOpexUSD += m; else egOpexUYU += m }
  }
  // Depreciacion del mes: suma lineal de los activos cuyo plan de amortizacion esta activo
  // este mes (idx de mes dentro de [0, anios*12)). Base = monto * (1 - residual%).
  const selY = Number(anio), selM = Number(mes)
  let depreUYU = 0, depreUSD = 0
  for (const a of activos) {
    const anios = Number(a.amortiza_anios) || 0
    if (anios <= 0) continue
    const fy = Number(a.fecha.slice(0, 4)), fm = Number(a.fecha.slice(5, 7))
    const idx = (selY - fy) * 12 + (selM - fm)
    if (idx < 0 || idx >= anios * 12) continue
    const mensual = (Number(a.monto) * (1 - (Number(a.amortiza_residual_pct) || 0) / 100)) / (anios * 12)
    if (a.moneda === 'USD') depreUSD += mensual; else depreUYU += mensual
  }
  const ingOperativoUYU = ingNegocioUYU + ingParaleloUYU, ingOperativoUSD = ingNegocioUSD + ingParaleloUSD
  const resultadoOperativoUYU = ingOperativoUYU - egOpexUYU
  const resultadoOperativoUSD = ingOperativoUSD - egOpexUSD
  const hayNoOperativo = ingExtraUYU > 0 || ingExtraUSD > 0 || egCapexUYU > 0 || egCapexUSD > 0 || depreUYU > 0 || depreUSD > 0
  const analisisUSD = ingNegocioUSD !== 0 || ingParaleloUSD !== 0 || ingExtraUSD !== 0 || egOpexUSD !== 0 || egCapexUSD !== 0 || depreUSD !== 0
  // Resultado neto economico: reparte las inversiones amortizadas como depreciacion
  // (en vez de contarlas enteras). Las headline del mes siguen en base caja.
  const netoEcoUYU = resultadoOperativoUYU + ingExtraUYU - egCapexUYU - depreUYU
  const netoEcoUSD = resultadoOperativoUSD + ingExtraUSD - egCapexUSD - depreUSD

  // Registro de activos: valor en libros y depreciacion acumulada al mes seleccionado.
  const activosCalc = activos.map((a) => {
    const anios = Number(a.amortiza_anios) || 0
    const residual = Number(a.amortiza_residual_pct) || 0
    const totalMeses = anios * 12
    const base = Number(a.monto) * (1 - residual / 100)
    const mensual = totalMeses > 0 ? base / totalMeses : 0
    const fy = Number(a.fecha.slice(0, 4)), fm = Number(a.fecha.slice(5, 7))
    const idx = (selY - fy) * 12 + (selM - fm) // 0 = mes de compra (ya deprecia)
    const mesesCorridos = idx < 0 ? 0 : Math.min(idx + 1, totalMeses)
    const acumulada = mensual * mesesCorridos
    const enLibros = Number(a.monto) - acumulada
    const estado: 'futuro' | 'en_curso' | 'amortizado' = idx < 0 ? 'futuro' : mesesCorridos >= totalMeses ? 'amortizado' : 'en_curso'
    return { a, anios, residual, mensual, anual: mensual * 12, acumulada, enLibros, estado }
  }).sort((x, y) => (x.a.fecha < y.a.fecha ? 1 : -1))
  const paraleloArr = [...paraleloPorCat.entries()].sort((a, b) => (b[1].uyu + b[1].usd) - (a[1].uyu + a[1].usd))
  const extraArr = [...extraPorCat.entries()].sort((a, b) => (b[1].uyu + b[1].usd) - (a[1].uyu + a[1].usd))
  // Muestra "$pesos", "US$dolares" o "$pesos · US$dolares" segun corresponda.
  const parMonto = (uyu: number, usd: number) => usd !== 0 && uyu === 0 ? money(usd, 'USD') : usd !== 0 ? `${money(uyu)} · ${money(usd, 'USD')}` : money(uyu)

  // Egresos por categoría (UYU + USD separados)
  const porCatUYU = new Map<string, number>()
  const porCatUSD = new Map<string, number>()
  for (const g of gastos) {
    const map = g.moneda === 'USD' ? porCatUSD : porCatUYU
    map.set(g.categoria, (map.get(g.categoria) ?? 0) + Number(g.monto))
  }
  const allCats = new Set([...porCatUYU.keys(), ...porCatUSD.keys()])
  const catArr = [...allCats].map(cat => ({
    cat,
    uyu: porCatUYU.get(cat) ?? 0,
    usd: porCatUSD.get(cat) ?? 0,
  })).sort((a, b) => b.uyu - a.uyu || b.usd - a.usd)

  // Datos para el resumen visual (pesos): ingresos vs egresos y fuentes de ingreso.
  const maxIE = Math.max(totalIngresosUYU, gastosUYU, 1)
  const ingresoFuentes = [
    { label: 'Ventas', valor: ventasUYU },
    { label: 'Cobros a cuenta (distrib.)', valor: pagosCCUYU },
    { label: 'Otros ingresos', valor: ingresosManUYU },
  ].filter((f) => f.valor > 0)
  // Mismo resumen visual en dólares (solo si hay movimiento en USD).
  const maxIEUsd = Math.max(totalIngresosUSD, gastosUSD, 1)
  const ingresoFuentesUsd = [
    { label: 'Ventas', valor: ventasUSD },
    { label: 'Cobros a cuenta (distrib.)', valor: pagosCCUSD },
    { label: 'Otros ingresos', valor: ingresosManUSD },
  ].filter((f) => f.valor > 0)
  const hayUSD = totalIngresosUSD > 0 || gastosUSD > 0

  return (
    <div className="space-y-4">
      <div className="card p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
        <div>
          <label className="label">Mes</label>
          <select className="input" value={mes} onChange={(e) => setMes(e.target.value)}>
            {['01','02','03','04','05','06','07','08','09','10','11','12'].map((m) => (
              <option key={m} value={m}>{new Date(2000, Number(m) - 1, 1).toLocaleString('es-UY', { month: 'long' })}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Año</label>
          <select className="input" value={anio} onChange={(e) => setAnio(e.target.value)}>
            {[hoy.getFullYear() - 1, hoy.getFullYear(), hoy.getFullYear() + 1].map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Metodología — referencia para el contador. Desplegable para no estorbar. */}
      <details className="card p-0 overflow-hidden">
        <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50">
          ℹ️ Metodología contable (cómo se arman estos números)
        </summary>
        <div className="px-4 pb-4 pt-1 text-sm text-oliva-700 space-y-3 border-t border-oliva-100">
          <p><b>Criterio general: base caja.</b> Un ingreso o egreso cuenta en el mes en que efectivamente <b>se cobró o se pagó</b>, no en el mes de la venta o de la factura. Las ventas usan la <b>fecha de cobro</b>; los gastos, la fecha del gasto.</p>
          <div>
            <div className="font-semibold text-oliva-800">Ingresos — se agrupan en tres:</div>
            <ul className="list-disc pl-5 space-y-0.5 mt-1">
              <li><b>Negocio (aceite y productos):</b> ventas directas del catálogo + cobros a distribuidores + ingresos cargados en categorías de producto.</li>
              <li><b>Paralelos (campo y otros):</b> lana, venta ovina, arrendamientos, alquileres de casas, eventos. Son operativos pero no del core de aceite.</li>
              <li><b>No operativo:</b> venta de maquinaria (venta de un activo) y aportes de capital/préstamos (financiación). <b>No</b> se consideran resultado del negocio.</li>
            </ul>
          </div>
          <div>
            <div className="font-semibold text-oliva-800">Distribuidores / mayoristas (cuenta corriente):</div>
            <p>La <b>venta</b> a un distribuidor no se cuenta como ingreso: solo arma su <b>deuda</b>. El ingreso se reconoce cuando el distribuidor <b>paga</b> (efectivo, transferencia o en especie), en el mes del pago.</p>
          </div>
          <div>
            <div className="font-semibold text-oliva-800">Egresos:</div>
            <ul className="list-disc pl-5 space-y-0.5 mt-1">
              <li><b>Operativos (opex):</b> gastos corrientes del mes.</li>
              <li><b>Inversiones (capex):</b> mejoras fijas, maquinaria, obras en casas. Se muestran aparte, no restan al resultado operativo. Si al cargarlas elegís <b>amortizarlas</b>, en vez de contarse enteras se reparten como <b>depreciación</b> mes a mes durante su vida útil.</li>
              <li>Los <b>adelantos de sueldo</b> no son gasto (se descuentan del sueldo del socio). Los <b>reembolsables</b> sí son gasto, una sola vez.</li>
              <li><b>Promociones/regalos:</b> ingreso $0; solo se registra su <b>costo</b> (envasado + aceite) como gasto.</li>
            </ul>
          </div>
          <div>
            <div className="font-semibold text-oliva-800">Resultados que se muestran:</div>
            <ul className="list-disc pl-5 space-y-0.5 mt-1">
              <li><b>Resultado operativo</b> = (Negocio + Paralelos) − Egresos operativos. Es la métrica de si el negocio se sostiene.</li>
              <li><b>Resultado neto económico</b> = incluye además lo no operativo (ventas de activos, aportes), las inversiones no amortizadas (enteras) y la <b>depreciación</b> del mes de las que sí se amortizan.</li>
            </ul>
          </div>
          <div>
            <div className="font-semibold text-oliva-800">IVA:</div>
            <p>La mayoría de las ventas son <b>sin factura (sin IVA)</b>: ahí el total es todo ingreso. Las ventas marcadas <b>“con factura”</b> llevan IVA incluido en el precio; ese IVA <b>no es ingreso</b> (se le paga a DGI). Por eso los ingresos se muestran <b>netos de IVA</b> y el <b>IVA cobrado</b> se informa aparte. (No se computa el IVA de las compras/gastos, así que no es una liquidación de IVA.)</p>
          </div>
          <p className="text-xs text-oliva-500"><b>Nota para el contador:</b> es un resultado de <b>gestión</b> (criterio caja). Los ingresos van <b>netos de IVA</b>; el IVA cobrado en ventas con factura se muestra por separado. No es una liquidación fiscal (no netea IVA compras). Pesos y dólares se muestran por separado (sin convertir).</p>
        </div>
      </details>

      {cargando ? (
        <div className="card p-6 text-sm text-oliva-700">Cargando…</div>
      ) : (
        <>
          {/* Resumen total del mes en pesos */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="card p-5 space-y-2">
              <div className="text-xs uppercase tracking-wide text-oliva-600">Ingresos del mes (pesos)</div>
              <div className="text-3xl font-semibold text-oliva-900 tabular-nums">{money(totalIngresosUYU, 'UYU')}</div>
              <div className="text-xs text-oliva-600 space-y-0.5">
                <div>Ventas (neto): <b className="tabular-nums">{money(ventasUYU, 'UYU')}</b> ({ventasRev.filter((v) => !ventaEsUSD(v)).length} vta.)</div>
                {pagosCCUYU > 0 && <div>Cobros a cuenta (distrib.): <b className="tabular-nums">{money(pagosCCUYU, 'UYU')}</b></div>}
                <div>Otros ingresos: <b className="tabular-nums">{money(ingresosManUYU, 'UYU')}</b></div>
                {ivaCobradoUYU > 0 && <div className="text-oliva-500">+ IVA cobrado (para DGI, no es ingreso): {money(ivaCobradoUYU, 'UYU')} · {money(ventasConFactura, 'UYU')} facturado</div>}
              </div>
            </div>
            <div className="card p-5 space-y-2">
              <div className="text-xs uppercase tracking-wide text-oliva-600">Egresos del mes (pesos)</div>
              <div className="text-3xl font-semibold text-oliva-900 tabular-nums">{money(gastosUYU, 'UYU')}</div>
              <div className="text-xs text-oliva-600">
                {gastos.filter((g) => g.moneda === 'UYU').length} gasto{gastos.filter((g) => g.moneda === 'UYU').length === 1 ? '' : 's'} — todos los usuarios
              </div>
            </div>
            <div className={`card p-5 space-y-2 ${margenUYU >= 0 ? 'bg-oliva-50/60' : 'bg-red-50 border-red-200'}`}>
              <div className="text-xs uppercase tracking-wide text-oliva-600">Margen del mes (pesos)</div>
              <div className={`text-3xl font-semibold tabular-nums ${margenUYU >= 0 ? 'text-oliva-900' : 'text-red-700'}`}>{money(margenUYU, 'UYU')}</div>
              <div className="text-xs text-oliva-600">Ingresos − Egresos</div>
            </div>
          </div>

          {/* Resumen total del mes en dólares (solo si hay movimiento) */}
          {(totalIngresosUSD > 0 || gastosUSD > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="card p-5 space-y-2">
                <div className="text-xs uppercase tracking-wide text-oliva-600">Ingresos del mes (dólares)</div>
                <div className="text-3xl font-semibold text-oliva-900 tabular-nums">{money(totalIngresosUSD, 'USD')}</div>
                <div className="text-xs text-oliva-600 space-y-0.5">
                  <div>Ventas (neto): <b className="tabular-nums">{money(ventasUSD, 'USD')}</b> ({ventasRev.filter((v) => ventaEsUSD(v)).length} vta.)</div>
                  {pagosCCUSD > 0 && <div>Cobros a cuenta (distrib.): <b className="tabular-nums">{money(pagosCCUSD, 'USD')}</b></div>}
                  <div>Otros ingresos: <b className="tabular-nums">{money(ingresosManUSD, 'USD')}</b></div>
                  {ivaCobradoUSD > 0 && <div className="text-oliva-500">+ IVA cobrado (para DGI, no es ingreso): {money(ivaCobradoUSD, 'USD')}</div>}
                </div>
              </div>
              <div className="card p-5 space-y-2">
                <div className="text-xs uppercase tracking-wide text-oliva-600">Egresos del mes (dólares)</div>
                <div className="text-3xl font-semibold text-oliva-900 tabular-nums">{money(gastosUSD, 'USD')}</div>
                <div className="text-xs text-oliva-600">
                  {gastos.filter((g) => g.moneda === 'USD').length} gasto{gastos.filter((g) => g.moneda === 'USD').length === 1 ? '' : 's'}
                </div>
              </div>
              <div className={`card p-5 space-y-2 ${margenUSD >= 0 ? 'bg-oliva-50/60' : 'bg-red-50 border-red-200'}`}>
                <div className="text-xs uppercase tracking-wide text-oliva-600">Margen del mes (dólares)</div>
                <div className={`text-3xl font-semibold tabular-nums ${margenUSD >= 0 ? 'text-oliva-900' : 'text-red-700'}`}>{money(margenUSD, 'USD')}</div>
                <div className="text-xs text-oliva-600">Ingresos − Egresos</div>
              </div>
            </div>
          )}

          {/* Analisis operativo / sostenibilidad (pesos y dolares) */}
          <details className="card p-0 overflow-hidden">
            <summary className="cursor-pointer select-none px-5 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50 flex items-center justify-between gap-3">
              <span>⚖️ ¿Se sostiene? · Análisis operativo</span>
              <span className="flex items-center gap-2 text-xs font-normal text-oliva-500 whitespace-nowrap">
                <span>Result. op.</span>
                <b className={`tabular-nums ${resultadoOperativoUYU >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(resultadoOperativoUYU)}{analisisUSD ? ` · ${money(resultadoOperativoUSD, 'USD')}` : ''}</b>
              </span>
            </summary>
            <div className="px-5 pb-5 pt-3 border-t border-oliva-100 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Ingresos operativos */}
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wide text-oliva-500">Ingresos operativos</div>
                <div className="flex justify-between gap-3 text-sm"><span className="text-oliva-800">🫒 Negocio (aceite/productos)</span><b className="tabular-nums text-right">{parMonto(ingNegocioUYU, ingNegocioUSD)}</b></div>
                <div className="pl-4 text-xs text-oliva-600 space-y-0.5">
                  <div className="flex justify-between gap-3"><span>Ventas directas</span><span className="tabular-nums text-right">{parMonto(negocioVentasUYU, negocioVentasUSD)}</span></div>
                  {(negocioDistribUYU > 0 || negocioDistribUSD > 0) && <div className="flex justify-between gap-3"><span>Cobros a distribuidores</span><span className="tabular-nums text-right">{parMonto(negocioDistribUYU, negocioDistribUSD)}</span></div>}
                  {(ingNegocioManUYU > 0 || ingNegocioManUSD > 0) && <div className="flex justify-between gap-3"><span>Ingresos cargados (producto)</span><span className="tabular-nums text-right">{parMonto(ingNegocioManUYU, ingNegocioManUSD)}</span></div>}
                </div>
                <div className="flex justify-between gap-3 text-sm pt-1"><span className="text-oliva-800">🌾 Paralelos (campo/otros)</span><b className="tabular-nums text-right">{parMonto(ingParaleloUYU, ingParaleloUSD)}</b></div>
                {paraleloArr.length > 0 && (
                  <div className="pl-4 text-xs text-oliva-600 space-y-0.5">
                    {paraleloArr.map(([nom, val]) => (
                      <div key={nom} className="flex justify-between gap-3"><span>{nom}</span><span className="tabular-nums text-right">{parMonto(val.uyu, val.usd)}</span></div>
                    ))}
                  </div>
                )}
                <div className="flex justify-between gap-3 text-sm pt-1.5 border-t border-oliva-100"><span className="font-medium text-oliva-800">Total ingresos operativos</span><b className="tabular-nums text-right">{parMonto(ingOperativoUYU, ingOperativoUSD)}</b></div>
              </div>
              {/* Egresos operativos + resultado */}
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wide text-oliva-500">Egresos operativos</div>
                <div className="flex justify-between gap-3 text-sm"><span className="text-oliva-800">Gastos operativos</span><b className="tabular-nums text-right">{parMonto(egOpexUYU, egOpexUSD)}</b></div>
                <div className="text-[11px] text-oliva-500">No incluye inversiones (se muestran abajo).</div>
                <div className={`mt-2 rounded-lg p-3 ${resultadoOperativoUYU >= 0 ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'}`}>
                  <div className="text-[11px] uppercase tracking-wide text-oliva-600">Resultado operativo</div>
                  <div className={`text-2xl font-semibold tabular-nums ${resultadoOperativoUYU >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(resultadoOperativoUYU)}</div>
                  {analisisUSD && <div className={`text-sm font-semibold tabular-nums ${resultadoOperativoUSD >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(resultadoOperativoUSD, 'USD')}</div>}
                  <div className="text-[11px] text-oliva-600">{resultadoOperativoUYU >= 0 ? 'Ingresos operativos cubren el gasto operativo.' : 'El gasto operativo supera a los ingresos operativos.'}</div>
                </div>
              </div>
            </div>
            {hayNoOperativo && (
              <div className="rounded-lg border border-oliva-100 bg-oliva-50/50 p-3 text-xs text-oliva-700 space-y-1">
                <div className="text-[11px] uppercase tracking-wide text-oliva-500">No operativo (no cuenta para la sostenibilidad)</div>
                {extraArr.map(([nom, val]) => (
                  <div key={nom} className="flex justify-between gap-3"><span>+ {nom}</span><span className="tabular-nums text-right">{parMonto(val.uyu, val.usd)}</span></div>
                ))}
                {(egCapexUYU > 0 || egCapexUSD > 0) && <div className="flex justify-between gap-3"><span>− Inversiones (capex, enteras)</span><span className="tabular-nums text-right">{parMonto(egCapexUYU, egCapexUSD)}</span></div>}
                {(depreUYU > 0 || depreUSD > 0) && <div className="flex justify-between gap-3"><span>− Depreciación/amortización del mes</span><span className="tabular-nums text-right">{parMonto(depreUYU, depreUSD)}</span></div>}
                <div className="flex justify-between gap-3 pt-1 border-t border-oliva-100"><span className="font-medium">Resultado neto económico del mes</span><b className="tabular-nums text-right text-oliva-900">{parMonto(netoEcoUYU, netoEcoUSD)}</b></div>
                {(depreUYU > 0 || depreUSD > 0) && <div className="text-[11px] text-oliva-500">Reparte las inversiones amortizadas como depreciación; la caja del mes (arriba) las cuenta enteras cuando se pagan.</div>}
              </div>
            )}
            </div>
          </details>

          {/* Margen bruto del aceite vendido (mismo criterio caja, mes seleccionado) */}
          <MargenAceiteCard desde={desde} hasta={hasta} />
        </>
      )}

      {!cargando && activos.length > 0 && (
        <details className="card p-0 overflow-hidden">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50">
            🏗️ Activos y amortizaciones ({activos.length})
          </summary>
          <div className="px-4 pb-4 pt-3 border-t border-oliva-100 space-y-2">
            <p className="text-[11px] text-oliva-500">Valor en libros y depreciación acumulada al mes seleccionado ({mes}/{anio}). La depreciación de cada activo activo este mes suma al resultado neto económico de arriba.</p>
            {activosCalc.map(({ a, anios, residual, anual, acumulada, enLibros, estado }) => (
              <div key={a.id} className="rounded-lg border border-oliva-100 p-3 space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-oliva-800 truncate">{a.descripcion || a.categoria.replace(/_/g, ' ')}</div>
                    <div className="text-[11px] text-oliva-500">{fFecha(a.fecha)} · {anios} año{anios === 1 ? '' : 's'}{residual > 0 ? ` · residual ${residual}%` : ''}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-semibold tabular-nums text-oliva-900">{money(Number(a.monto), a.moneda)}</div>
                    <span className={`text-[10px] uppercase tracking-wide ${estado === 'amortizado' ? 'text-oliva-400' : estado === 'futuro' ? 'text-aceite-600' : 'text-green-700'}`}>{estado === 'amortizado' ? 'amortizado' : estado === 'futuro' ? 'no empezó' : 'en curso'}</span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 text-[11px] text-oliva-600 pt-1 border-t border-oliva-50">
                  <div><div className="text-oliva-400">Deprec./año</div><div className="tabular-nums text-oliva-800">{money(anual, a.moneda)}</div></div>
                  <div><div className="text-oliva-400">Acumulada</div><div className="tabular-nums text-oliva-800">{money(acumulada, a.moneda)}</div></div>
                  <div><div className="text-oliva-400">En libros</div><div className="tabular-nums font-medium text-oliva-900">{money(enLibros, a.moneda)}</div></div>
                </div>
              </div>
            ))}
            <p className="text-[11px] text-oliva-400">Para cambiar el plan de amortización, editá la inversión desde Finanzas → Egresos.</p>
          </div>
        </details>
      )}

      {!cargando && (totalIngresosUYU > 0 || gastosUYU > 0 || hayUSD) && (
        <details className="card p-0 overflow-hidden">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50">
            📊 Resumen visual del mes (ingresos, egresos y fuentes)
          </summary>
          <div className="px-4 pb-4 pt-3 border-t border-oliva-100 space-y-5">
            {(totalIngresosUYU > 0 || gastosUYU > 0) && (
              <div className="space-y-4">
                {hayUSD && <div className="text-[11px] uppercase tracking-wide text-oliva-500">Pesos</div>}
                <div className="space-y-2">
                  <FilaBarra label="Ingresos" valor={totalIngresosUYU} max={maxIE} clase="bg-green-600" />
                  <FilaBarra label="Egresos" valor={gastosUYU} max={maxIE} clase="bg-rose-500" />
                  <div className="flex justify-between text-sm pt-2 border-t border-oliva-100">
                    <span className="text-oliva-800 font-medium">Resultado (margen)</span>
                    <span className={`tabular-nums font-semibold ${margenUYU >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(margenUYU)}</span>
                  </div>
                </div>
                {ingresoFuentes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] uppercase tracking-wide text-oliva-500">Ingresos por fuente</div>
                    {ingresoFuentes.map((f) => (
                      <FilaBarra key={f.label} label={f.label} valor={f.valor} max={totalIngresosUYU} clase="bg-green-500" />
                    ))}
                  </div>
                )}
              </div>
            )}
            {hayUSD && (
              <div className="space-y-4">
                <div className="text-[11px] uppercase tracking-wide text-oliva-500">Dólares</div>
                <div className="space-y-2">
                  <FilaBarra label="Ingresos" valor={totalIngresosUSD} max={maxIEUsd} clase="bg-green-600" moneda="USD" />
                  <FilaBarra label="Egresos" valor={gastosUSD} max={maxIEUsd} clase="bg-rose-500" moneda="USD" />
                  <div className="flex justify-between text-sm pt-2 border-t border-oliva-100">
                    <span className="text-oliva-800 font-medium">Resultado (margen)</span>
                    <span className={`tabular-nums font-semibold ${margenUSD >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(margenUSD, 'USD')}</span>
                  </div>
                </div>
                {ingresoFuentesUsd.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] uppercase tracking-wide text-oliva-500">Ingresos por fuente</div>
                    {ingresoFuentesUsd.map((f) => (
                      <FilaBarra key={f.label} label={f.label} valor={f.valor} max={totalIngresosUSD} clase="bg-green-500" moneda="USD" />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </details>
      )}

      {!cargando && (
        <details className="card p-0 overflow-hidden">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-oliva-800 hover:bg-oliva-50 flex items-center justify-between gap-3">
            <span>Gastos por categoría</span>
            <span className="text-xs font-normal text-oliva-500 tabular-nums whitespace-nowrap">{parMonto(gastosUYU, gastosUSD)}</span>
          </summary>
          <div className="px-4 pb-4 pt-3 border-t border-oliva-100">
            {catArr.length === 0 ? (
              <div className="text-sm text-oliva-600 italic">Sin gastos en el período.</div>
            ) : (
              <div className="space-y-1.5">
                {catArr.map(({ cat, uyu, usd }) => {
                  const pct = gastosUYU > 0 && uyu > 0 ? (uyu / gastosUYU) * 100 : 0
                  return (
                    <div key={cat}>
                      <div className="flex justify-between text-sm">
                        <span className="text-oliva-800 capitalize">{cat.replace(/_/g, ' ')}</span>
                        <span className="tabular-nums text-oliva-700">
                          {uyu > 0 && <>{money(uyu)}</>}
                          {uyu > 0 && usd > 0 && ' + '}
                          {usd > 0 && <>{money(usd, 'USD')}</>}
                          {pct > 0 && <span className="text-xs text-oliva-500 ml-1">({pct.toFixed(0)}%)</span>}
                        </span>
                      </div>
                      {pct > 0 && (
                        <div className="h-2 bg-oliva-100 rounded overflow-hidden">
                          <div className="h-full bg-oliva-500" style={{ width: pct + '%' }} />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

// ============================================================
// Conciliación bancaria
// ============================================================

// Sugerencia de conciliacion automatica con nivel de confianza (semaforo).
type Semaforo = 'verde' | 'amarillo' | 'rojo'
interface Sugerencia {
  mov: MovBancario
  tipo: 'gasto' | 'venta' | 'ingreso'
  candidatoId: number
  etiqueta: string
  candFecha: string
  candMonto: number
  diffDias: number
  alternativas: number
  color: Semaforo
  motivo: string
}

function Conciliacion() {
  const { perfil } = useAuth()
  // El contador ve la conciliación pero no concilia ni carga movimientos (solo lectura).
  const soloLectura = perfil?.rol === 'contador'
  const hoy = new Date()
  // El filtro (cuenta/mes/año) se recuerda en localStorage para no perderlo al
  // cambiar de pestaña — los movimientos pueden ser de un mes distinto al actual.
  const filtroGuardado = (() => {
    try { return JSON.parse(localStorage.getItem('concil:filtro') ?? 'null') as { cuentaId?: string; mes?: string; anio?: string } | null } catch { return null }
  })()
  const [cuentas, setCuentas] = useState<Cuenta[]>([])
  const [cuentaId, setCuentaId] = useState<string>(filtroGuardado?.cuentaId ?? '')
  // Las conciliaciones son siempre a meses vencidos: por defecto arranca en el mes anterior (el ultimo cerrado).
  const mesPrevio = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)
  const [mes, setMes] = useState<string>(filtroGuardado?.mes ?? String(mesPrevio.getMonth() + 1).padStart(2, '0'))
  const [anio, setAnio] = useState<string>(filtroGuardado?.anio ?? String(mesPrevio.getFullYear()))
  const [movs, setMovs] = useState<MovBancario[]>([])
  const [ventas, setVentas] = useState<Venta[]>([])
  const [gastos, setGastos] = useState<Gasto[]>([])
  const [ingresos, setIngresos] = useState<Ingreso[]>([])
  const [pagos, setPagos] = useState<Pago[]>([])
  const [catGasto, setCatGasto] = useState<CategoriaGasto[]>([])
  const [catIngreso, setCatIngreso] = useState<CategoriaIngreso[]>([])
  const [clientes, setClientes] = useState<Cliente[]>([])
  const [cargando, setCargando] = useState(true)
  const [cargarAbierto, setCargarAbierto] = useState(false)
  const [registrar, setRegistrar] = useState<MovBancario | null>(null)
  const [conciliarCon, setConciliarCon] = useState<MovBancario | null>(null)
  const [conciliarVarios, setConciliarVarios] = useState<MovBancario | null>(null)
  const [cobroCuenta, setCobroCuenta] = useState<MovBancario | null>(null)
  const [verResumen, setVerResumen] = useState(false)
  const [refsTodas, setRefsTodas] = useState<{ g: Set<number>; v: Set<number>; i: Set<number> }>({ g: new Set(), v: new Set(), i: new Set() })
  // Revision de conciliacion automatica (semaforo)
  const [revisarAbierto, setRevisarAbierto] = useState(false)
  const [sugerencias, setSugerencias] = useState<Sugerencia[]>([])
  const [seleccion, setSeleccion] = useState<Set<number>>(new Set())
  const [aplicando, setAplicando] = useState(false)

  const desde = `${anio}-${mes}-01`
  const ult = new Date(Number(anio), Number(mes), 0).getDate()
  const hasta = `${anio}-${mes}-${String(ult).padStart(2, '0')}`
  // Para conciliar cobros que llegan meses despues de la venta (p.ej. venta de
  // agosto cobrada en setiembre), los candidatos se cargan desde 2 meses antes.
  const dA = new Date(Number(anio), Number(mes) - 1 - 2, 1)
  const desdeAmplio = `${dA.getFullYear()}-${String(dA.getMonth() + 1).padStart(2, '0')}-01`

  useEffect(() => {
    supabase.from('cuentas_bancarias').select('*').eq('activo', true).order('id').then(({ data }) => {
      const arr = (data as Cuenta[]) ?? []
      setCuentas(arr)
      if (arr.length > 0 && !arr.some((c) => String(c.id) === cuentaId)) setCuentaId(String(arr[0].id))
    })
    supabase.from('categorias_gasto').select('id,slug,nombre').eq('activo', true).order('orden').order('nombre').then(({ data }) => setCatGasto((data as CategoriaGasto[]) ?? []))
    supabase.from('categorias_ingreso').select('id,nombre').eq('activo', true).order('orden').then(({ data }) => setCatIngreso((data as CategoriaIngreso[]) ?? []))
  }, [])

  // Recordar el filtro elegido.
  useEffect(() => {
    try { localStorage.setItem('concil:filtro', JSON.stringify({ cuentaId, mes, anio })) } catch { /* nada */ }
  }, [cuentaId, mes, anio])

  async function cargar() {
    if (!cuentaId) return
    setCargando(true)
    const [mb, v, g, ing, pg, cl, refs] = await Promise.all([
      supabase.from('movimientos_bancarios').select('*').eq('cuenta_id', Number(cuentaId)).gte('fecha', desde).lte('fecha', hasta).order('fecha'),
      // Se cargan todas (incl. efectivo) para mostrarlas en el resumen; el efectivo se marca "no aplica".
      supabase.from('ventas').select('id,fecha,total,con_factura,ubicacion_id,cliente_id,forma_pago,conciliado_mov_id').gte('fecha', desdeAmplio).lte('fecha', hasta).neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false),
      // Se cargan todos (incl. adelantos/reembolsables) para mostrarlos en el resumen como "en sueldo".
      supabase.from('gastos').select('id,fecha,monto,moneda,descripcion,categoria,socio_id,es_adelanto,reembolsable,conciliado_mov_id').gte('fecha', desdeAmplio).lte('fecha', hasta),
      supabase.from('ingresos').select('id,fecha,monto,moneda,descripcion,categoria_id,cuenta_id,conciliado_mov_id').gte('fecha', desdeAmplio).lte('fecha', hasta),
      supabase.from('pagos').select('id,cliente_id,fecha,monto,moneda,medio_pago,nota').gte('fecha', desdeAmplio).lte('fecha', hasta),
      supabase.from('clientes').select('id,nombre,tipo'),
      // Referencias de conciliacion de TODAS las cuentas (para el resumen, que es global).
      supabase.from('movimientos_bancarios').select('conciliado_gasto_id,conciliado_venta_id,conciliado_ingreso_id'),
    ])
    setMovs((mb.data as MovBancario[]) ?? [])
    setVentas((v.data as Venta[]) ?? [])
    setGastos((g.data as Gasto[]) ?? [])
    setIngresos((ing.data as Ingreso[]) ?? [])
    setPagos((pg.data as Pago[]) ?? [])
    setClientes((cl.data as Cliente[]) ?? [])
    const rr = (refs.data ?? []) as { conciliado_gasto_id: number | null; conciliado_venta_id: number | null; conciliado_ingreso_id: number | null }[]
    setRefsTodas({
      g: new Set(rr.map((x) => x.conciliado_gasto_id).filter(Boolean) as number[]),
      v: new Set(rr.map((x) => x.conciliado_venta_id).filter(Boolean) as number[]),
      i: new Set(rr.map((x) => x.conciliado_ingreso_id).filter(Boolean) as number[]),
    })
    setCargando(false)
  }
  useEffect(() => { cargar() }, [cuentaId, desde, hasta])

  const cuenta = cuentas.find((c) => c.id === Number(cuentaId))
  const clientePorId = useMemo(() => new Map(clientes.map((c) => [c.id, c])), [clientes])
  // Clientes de cuenta corriente: sus cobros van por "Cobro a cuenta" (pago), nunca atados a una venta.
  const ccIds = useMemo(() => new Set(clientes.filter((c) => c.tipo === 'distribuidor' || c.tipo === 'mayorista').map((c) => c.id)), [clientes])

  // Conciliacion automatica con semaforo: NO escribe directo (eso daba errores). Para cada
  // movimiento pendiente calcula el mejor candidato (monto exacto + fecha cercana) y le asigna
  // un nivel de confianza (verde/amarillo/rojo) para que el usuario confirme antes de aplicar.
  // Cada candidato se reserva (no se sugiere dos veces) para evitar doble vinculacion.
  function calcularSugerencias(): Sugerencia[] {
    const out: Sugerencia[] = []
    const usados = { gasto: new Set<number>(), venta: new Set<number>(), ingreso: new Set<number>() }
    const dias = (f: string, ref: number) => Math.abs(new Date(f).getTime() - ref) / 86400000
    type Cand = { tipo: 'gasto' | 'venta' | 'ingreso'; id: number; fecha: string; monto: number; etiqueta: string; diff: number }
    for (const m of movs) {
      if (estaConciliado(m)) continue
      const monto = Math.abs(Number(m.monto))
      const fechaM = new Date(m.fecha).getTime()
      const cands: Cand[] = []
      if (Number(m.debito) > 0) {
        // Egreso bancario → gasto (adelantos/reembolsables van en sueldo; promos no mueven dinero).
        for (const g of gastos) {
          if (usados.gasto.has(g.id) || g.conciliado_mov_id) continue
          if (g.es_adelanto || g.reembolsable || g.categoria === 'promociones_comerciales') continue
          if ((g.descripcion ?? '').startsWith('Retiro granel')) continue
          if (g.moneda !== cuenta?.moneda) continue
          if (Math.abs(Number(g.monto) - monto) > 0.01) continue
          const d = dias(g.fecha, fechaM)
          if (d > 10) continue
          cands.push({ tipo: 'gasto', id: g.id, fecha: g.fecha, monto: Number(g.monto), etiqueta: g.descripcion ?? g.categoria, diff: d })
        }
      } else if (Number(m.credito) > 0) {
        // Credito bancario → venta (no efectivo ni cta cte) o ingreso depositado en banco.
        for (const v of ventas) {
          if (usados.venta.has(v.id) || v.conciliado_mov_id) continue
          if (v.forma_pago === 'efectivo' || (v.cliente_id && ccIds.has(v.cliente_id))) continue
          if (Math.abs(Number(v.total) - monto) > 0.01) continue
          const d = dias(v.fecha, fechaM)
          if (d > 10) continue
          const cli = v.cliente_id ? (clientePorId.get(v.cliente_id)?.nombre ?? '') : ''
          cands.push({ tipo: 'venta', id: v.id, fecha: v.fecha, monto: Number(v.total), etiqueta: `Venta #${v.id}${cli ? ` · ${cli}` : ''}`, diff: d })
        }
        for (const i of ingresos) {
          if (usados.ingreso.has(i.id) || i.conciliado_mov_id) continue
          if (i.cuenta_id == null || i.moneda !== cuenta?.moneda) continue
          if (Math.abs(Number(i.monto) - monto) > 0.01) continue
          const d = dias(i.fecha, fechaM)
          if (d > 10) continue
          cands.push({ tipo: 'ingreso', id: i.id, fecha: i.fecha, monto: Number(i.monto), etiqueta: i.descripcion ?? 'Ingreso', diff: d })
        }
      }
      if (cands.length === 0) continue
      cands.sort((a, b) => a.diff - b.diff)
      const best = cands[0], segundo = cands[1], alternativas = cands.length
      const rd = Math.round(best.diff)
      const diffTxt = best.diff < 1 ? 'misma fecha' : `${rd} día${rd === 1 ? '' : 's'} de diferencia`
      let color: Semaforo, motivo: string
      if (alternativas === 1 && best.diff <= 2) {
        color = 'verde'; motivo = `Monto exacto, ${diffTxt}. Único candidato.`
      } else if (alternativas === 1 && best.diff <= 7) {
        color = 'amarillo'; motivo = `Monto exacto, ${diffTxt}. Único candidato.`
      } else if (alternativas > 1 && segundo && segundo.diff - best.diff >= 2 && best.diff <= 5) {
        color = 'amarillo'; motivo = `${alternativas} candidatos con el mismo monto; éste es el más cercano (${diffTxt}).`
      } else {
        color = 'rojo'
        motivo = alternativas > 1
          ? `${alternativas} candidatos con el mismo monto y fechas parecidas — revisá cuál es.`
          : `Monto exacto pero ${diffTxt}. Confirmá que sea éste.`
      }
      usados[best.tipo].add(best.id)
      out.push({ mov: m, tipo: best.tipo, candidatoId: best.id, etiqueta: best.etiqueta, candFecha: best.fecha, candMonto: best.monto, diffDias: best.diff, alternativas, color, motivo })
    }
    const peso: Record<Semaforo, number> = { verde: 0, amarillo: 1, rojo: 2 }
    return out.sort((a, b) => peso[a.color] - peso[b.color] || a.diffDias - b.diffDias)
  }

  function abrirRevision() {
    const sug = calcularSugerencias()
    setSugerencias(sug)
    // Pre-seleccionadas solo las verdes (alta confianza); amarillas y rojas se marcan a mano.
    setSeleccion(new Set(sug.filter((s) => s.color === 'verde').map((s) => s.mov.id)))
    setRevisarAbierto(true)
  }

  async function aplicarSeleccion() {
    setAplicando(true)
    let n = 0
    for (const s of sugerencias) {
      if (!seleccion.has(s.mov.id)) continue
      const col = s.tipo === 'gasto' ? 'conciliado_gasto_id' : s.tipo === 'venta' ? 'conciliado_venta_id' : 'conciliado_ingreso_id'
      const { error } = await supabase.from('movimientos_bancarios').update({ [col]: s.candidatoId }).eq('id', s.mov.id)
      if (!error) n++
    }
    setAplicando(false)
    setRevisarAbierto(false)
    if (n > 0) cargar()
  }

  // Estadísticas
  const totalDebitos = movs.reduce((s, m) => s + Number(m.debito), 0)
  const totalCreditos = movs.reduce((s, m) => s + Number(m.credito), 0)
  // Registros vinculados a un movimiento por la via "varios" (p.ej. un sueldo repartido en
  // categorias, o un deposito que cubre varias ventas/ingresos).
  const registrosDeMov = (m: MovBancario) => ({
    gastos: gastos.filter((g) => g.conciliado_mov_id === m.id),
    ventas: ventas.filter((v) => v.conciliado_mov_id === m.id),
    ingresos: ingresos.filter((i) => i.conciliado_mov_id === m.id),
  })
  const cantVarios = (m: MovBancario) => { const r = registrosDeMov(m); return r.gastos.length + r.ventas.length + r.ingresos.length }
  const estaConciliado = (m: MovBancario) => m.conciliado_gasto_id || m.conciliado_venta_id || m.conciliado_ingreso_id || m.conciliado_pago_id || m.es_transferencia_interna || cantVarios(m) > 0
  const conciliados = movs.filter(estaConciliado)
  const pendientes = movs.filter((m) => !estaConciliado(m))
  const pagoPorId = useMemo(() => new Map(pagos.map((p) => [p.id, p])), [pagos])

  // Para el resumen del mes (global, no cambia al cambiar de cuenta): un registro esta
  // conciliado si lo referencia cualquier movimiento (de cualquier cuenta) o tiene conciliado_mov_id.
  const ventasConc = useMemo(() => new Set([...refsTodas.v, ...ventas.filter((v) => v.conciliado_mov_id).map((v) => v.id)]), [refsTodas, ventas])
  const ingresosConc = useMemo(() => new Set([...refsTodas.i, ...ingresos.filter((i) => i.conciliado_mov_id).map((i) => i.id)]), [refsTodas, ingresos])
  const gastosConc = useMemo(() => new Set([...refsTodas.g, ...gastos.filter((g) => g.conciliado_mov_id).map((g) => g.id)]), [refsTodas, gastos])
  // El resumen muestra solo los registros del mes (los candidatos incluyen meses previos).
  const ventasMes = ventas.filter((v) => v.fecha >= desde)
  const ingresosMes = ingresos.filter((i) => i.fecha >= desde)
  const gastosMes = gastos.filter((g) => g.fecha >= desde)

  async function toggleTransferencia(m: MovBancario) {
    await supabase.from('movimientos_bancarios').update({
      es_transferencia_interna: !m.es_transferencia_interna,
      conciliado_gasto_id: null, conciliado_venta_id: null, conciliado_ingreso_id: null, conciliado_pago_id: null,
    }).eq('id', m.id)
    cargar()
  }

  async function desconciliar(m: MovBancario) {
    await supabase.from('movimientos_bancarios').update({
      conciliado_gasto_id: null, conciliado_venta_id: null, conciliado_ingreso_id: null, conciliado_pago_id: null, es_transferencia_interna: false,
    }).eq('id', m.id)
    // Liberar tambien los registros vinculados por "varios".
    const r = registrosDeMov(m)
    if (r.gastos.length) await supabase.from('gastos').update({ conciliado_mov_id: null }).in('id', r.gastos.map((g) => g.id))
    if (r.ventas.length) await supabase.from('ventas').update({ conciliado_mov_id: null }).in('id', r.ventas.map((v) => v.id))
    if (r.ingresos.length) await supabase.from('ingresos').update({ conciliado_mov_id: null }).in('id', r.ingresos.map((i) => i.id))
    cargar()
  }

  return (
    <div className="space-y-4">
      <div className="card p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
        <div className="sm:col-span-2">
          <label className="label">Cuenta</label>
          <select className="input" value={cuentaId} onChange={(e) => setCuentaId(e.target.value)}>
            {cuentas.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nombre}{c.tipo ? ` · ${c.tipo === 'cta_cte' ? 'cta cte' : 'caja ahorro'}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Mes</label>
          <select className="input" value={mes} onChange={(e) => setMes(e.target.value)}>
            {['01','02','03','04','05','06','07','08','09','10','11','12'].map((m) => (
              <option key={m} value={m}>{new Date(2000, Number(m) - 1, 1).toLocaleString('es-UY', { month: 'long' })}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Año</label>
          <select className="input" value={anio} onChange={(e) => setAnio(e.target.value)}>
            {[hoy.getFullYear() - 1, hoy.getFullYear()].map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 justify-between items-center">
        <div className="text-sm text-oliva-700">
          {movs.length} movimientos · <b>{conciliados.length}</b> conciliados · <b className="text-red-700">{pendientes.length}</b> pendientes
        </div>
        {!soloLectura && (
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={abrirRevision} disabled={pendientes.length === 0}>🚦 Revisar automática</button>
          <button className="btn-primary" onClick={() => setCargarAbierto(true)}>+ Cargar movimientos del banco</button>
        </div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Kpi titulo="Débitos (banco)" valor={money(totalDebitos)} tono="rojo" />
        <Kpi titulo="Créditos (banco)" valor={money(totalCreditos)} tono="verde" />
        <Kpi titulo="Saldo mes (banco)" valor={money(totalCreditos - totalDebitos)} />
        <Kpi titulo="Pendientes" valor={String(pendientes.length)} tono={pendientes.length > 0 ? 'aceite' : undefined} />
      </div>

      {cargando ? (
        <div className="card p-6 text-sm text-oliva-700">Cargando…</div>
      ) : movs.length === 0 ? (
        <div className="card p-6 text-sm text-oliva-700">
          Sin movimientos cargados para este mes. Usá <b>+ Cargar movimientos del banco</b> para importar el extracto.
        </div>
      ) : (
        <div className="card p-0 overflow-x-auto">
          <table className="w-full text-sm min-w-[880px]">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-oliva-600 border-b border-oliva-100 bg-oliva-50">
                <th className="py-2 px-3">Fecha</th>
                <th className="py-2 px-3">Descripción</th>
                <th className="py-2 px-3">Asunto</th>
                <th className="py-2 px-3 text-right">Débito</th>
                <th className="py-2 px-3 text-right">Crédito</th>
                <th className="py-2 px-3">Estado</th>
                <th className="py-2 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {movs.map((m) => {
                const rv = registrosDeMov(m)
                const nVarios = rv.gastos.length + rv.ventas.length + rv.ingresos.length
                const montoVarios = [...rv.gastos.map((x) => Number(x.monto)), ...rv.ventas.map((x) => Number(x.total)), ...rv.ingresos.map((x) => Number(x.monto))].reduce((s, x) => s + x, 0)
                const conciliado = m.conciliado_gasto_id || m.conciliado_venta_id || m.conciliado_ingreso_id || m.conciliado_pago_id || nVarios > 0
                const g = m.conciliado_gasto_id ? gastos.find((x) => x.id === m.conciliado_gasto_id) : null
                const v = m.conciliado_venta_id ? ventas.find((x) => x.id === m.conciliado_venta_id) : null
                const ing = m.conciliado_ingreso_id ? ingresos.find((x) => x.id === m.conciliado_ingreso_id) : null
                const pg = m.conciliado_pago_id ? pagoPorId.get(m.conciliado_pago_id) : null
                return (
                  <tr key={m.id} className={`border-b border-oliva-100/70 last:border-0 ${m.es_transferencia_interna ? 'bg-blue-50/40' : conciliado ? 'bg-oliva-50/40' : ''}`}>
                    <td className="py-2 px-3 tabular-nums text-oliva-700 whitespace-nowrap">{fFecha(m.fecha)}</td>
                    <td className="py-2 px-3 text-oliva-800 text-xs">{m.descripcion}</td>
                    <td className="py-2 px-3 text-oliva-700 text-xs truncate max-w-[220px]">{m.asunto ?? ''}</td>
                    <td className="py-2 px-3 text-right tabular-nums text-red-700">{Number(m.debito) > 0 ? money(m.debito) : ''}</td>
                    <td className="py-2 px-3 text-right tabular-nums text-green-700">{Number(m.credito) > 0 ? money(m.credito) : ''}</td>
                    <td className="py-2 px-3 text-xs">
                      {m.es_transferencia_interna ? (
                        <span className="text-blue-800 bg-blue-100 rounded-full px-2 py-[1px]">🔄 interna</span>
                      ) : g ? (
                        <span className="text-oliva-800">✅ Gasto: {g.descripcion ?? g.categoria}</span>
                      ) : v ? (
                        <span className="text-oliva-800">✅ Venta #{v.id} {v.cliente_id ? `· ${clientePorId.get(v.cliente_id)?.nombre ?? ''}` : ''}</span>
                      ) : ing ? (
                        <span className="text-oliva-800">✅ Ingreso: {ing.descripcion ?? 'registrado'}</span>
                      ) : pg ? (
                        <span className="text-oliva-800">✅ Cobro a cuenta: {pg.cliente_id ? (clientePorId.get(pg.cliente_id)?.nombre ?? '') : ''}</span>
                      ) : nVarios > 0 ? (
                        <span className="text-oliva-800">✅ {nVarios} registros · {money(montoVarios)}</span>
                      ) : conciliado ? (
                        // El registro vinculado quedo fuera de la ventana cargada (p.ej. una
                        // venta/ingreso/pago de otro mes). Esta conciliado igual: lo mostramos.
                        <span className="text-oliva-800">✅ Conciliado{m.conciliado_venta_id ? ` · venta #${m.conciliado_venta_id}` : m.conciliado_pago_id ? ' · cobro a cuenta' : m.conciliado_ingreso_id ? ' · ingreso' : m.conciliado_gasto_id ? ' · gasto' : ''}</span>
                      ) : (
                        <span className="text-red-700">🔴 sin conciliar</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {soloLectura ? (
                        <span className="text-oliva-300">—</span>
                      ) : conciliado || m.es_transferencia_interna ? (
                        <button className="text-xs text-oliva-700 underline" onClick={() => desconciliar(m)}>Desconciliar</button>
                      ) : (
                        <div className="flex gap-2 justify-end flex-wrap">
                          <button className="text-xs text-oliva-700 underline" onClick={() => setConciliarCon(m)}>Conciliar con…</button>
                          <button className="text-xs text-oliva-700 underline" onClick={() => setConciliarVarios(m)}>Con varios…</button>
                          {Number(m.credito) > 0 && (
                            <button className="text-xs text-aceite-600 underline" onClick={() => setCobroCuenta(m)}>Cobro a cuenta…</button>
                          )}
                          <button
                            className="text-xs text-green-700 underline"
                            onClick={() => setRegistrar(m)}
                          >
                            {Number(m.debito) > 0 ? 'Registrar egreso' : 'Registrar ingreso'}
                          </button>
                          <button className="text-xs text-blue-700 underline" onClick={() => toggleTransferencia(m)}>Interna</button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Resumen del mes: todas las ventas, ingresos y egresos con su estado de conciliacion */}
      <div className="card p-0 overflow-hidden">
        <button
          type="button"
          onClick={() => setVerResumen((v) => !v)}
          className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-oliva-50/60"
        >
          <span className="text-sm font-semibold text-oliva-900">
            📊 Resumen del mes · ventas, ingresos y egresos
          </span>
          <span className="text-xs text-oliva-600">
            {ventasMes.length + ingresosMes.length + gastosMes.length} registros · {verResumen ? 'ocultar' : 'ver'}
          </span>
        </button>
        {verResumen && (
          <div className="border-t border-oliva-100 p-3 grid grid-cols-1 lg:grid-cols-3 gap-3">
            <ResumenLista
              titulo="Ventas"
              filas={[...ventasMes].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id).map((v) => {
                const na = v.forma_pago === 'efectivo' ? 'efectivo' : (v.cliente_id && ccIds.has(v.cliente_id)) ? 'cta cte' : null
                return {
                  id: v.id, fecha: v.fecha, monto: Number(v.total), moneda: 'UYU',
                  etiqueta: `#${v.id}${v.cliente_id ? ` · ${clientePorId.get(v.cliente_id)?.nombre ?? ''}` : ''}`,
                  estado: na ? 'na' : ventasConc.has(v.id) ? 'ok' : 'pendiente', motivo: na ?? undefined,
                }
              })}
            />
            <ResumenLista
              titulo="Ingresos"
              filas={[...ingresosMes].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id).map((i) => {
                const na = i.cuenta_id == null ? 'efectivo' : null
                return {
                  id: i.id, fecha: i.fecha, monto: Number(i.monto), moneda: i.moneda,
                  etiqueta: i.descripcion ?? 'Ingreso',
                  estado: na ? 'na' : ingresosConc.has(i.id) ? 'ok' : 'pendiente', motivo: na ?? undefined,
                }
              })}
            />
            <ResumenLista
              titulo="Egresos"
              filas={gastosMes.filter((g) => g.categoria !== 'promociones_comerciales').sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id).map((g) => {
                const sueldo = g.es_adelanto ? 'adelanto' : g.reembolsable ? 'reembolso' : null
                return {
                  id: g.id, fecha: g.fecha, monto: Number(g.monto), moneda: g.moneda,
                  etiqueta: g.descripcion ?? g.categoria,
                  estado: sueldo ? 'sueldo' : gastosConc.has(g.id) ? 'ok' : 'pendiente', motivo: sueldo ?? undefined,
                }
              })}
            />
          </div>
        )}
      </div>

      <CargarMovimientosDialog
        abierto={cargarAbierto}
        cuenta={cuenta ?? null}
        onCerrar={() => setCargarAbierto(false)}
        onOk={() => { setCargarAbierto(false); cargar() }}
      />

      <ConciliarConExistenteDialog
        mov={conciliarCon}
        cuenta={cuenta ?? null}
        clientePorId={clientePorId}
        onCerrar={() => setConciliarCon(null)}
        onOk={() => { setConciliarCon(null); cargar() }}
      />

      <CobroACuentaDialog
        mov={cobroCuenta}
        cuenta={cuenta ?? null}
        clientes={clientes}
        onCerrar={() => setCobroCuenta(null)}
        onOk={() => { setCobroCuenta(null); cargar() }}
      />

      <ConciliarVariosDialog
        mov={conciliarVarios}
        cuenta={cuenta ?? null}
        clientePorId={clientePorId}
        onCerrar={() => setConciliarVarios(null)}
        onOk={() => { setConciliarVarios(null); cargar() }}
      />

      <RegistrarMovimientoDialog
        mov={registrar}
        cuenta={cuenta ?? null}
        catGasto={catGasto}
        catIngreso={catIngreso}
        onCerrar={() => setRegistrar(null)}
        onOk={() => { setRegistrar(null); cargar() }}
      />

      {/* Revisión de conciliación automática con semáforo: confirmar antes de aplicar. */}
      <Dialog abierto={revisarAbierto} onCerrar={() => setRevisarAbierto(false)} titulo="🚦 Revisión de conciliación automática" ancho="lg">
        {sugerencias.length === 0 ? (
          <div className="text-sm text-oliva-700 space-y-2">
            <p>No se encontraron coincidencias automáticas para los {pendientes.length} movimientos pendientes (mismo monto y fecha cercana).</p>
            <p className="text-oliva-500 text-xs">Conciliá a mano con <b>Conciliar con…</b>, <b>Con varios…</b> o <b>Registrar</b>.</p>
            <div className="flex justify-end"><button className="btn-secondary" onClick={() => setRevisarAbierto(false)}>Cerrar</button></div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg bg-oliva-50 border border-oliva-100 p-3 text-xs text-oliva-700 space-y-1">
              <p>La app sugiere, <b>vos confirmás</b>. Nada se concilia hasta que apretés el botón de abajo.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-green-500" /> Alta confianza (único, fecha muy cercana)</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Media (revisá rápido)</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Baja/ambiguo (confirmá a mano)</span>
              </div>
              <p className="text-oliva-500">Vienen pre-marcadas solo las verdes.</p>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <button type="button" className="text-oliva-700 underline" onClick={() => setSeleccion(new Set(sugerencias.filter((s) => s.color === 'verde').map((s) => s.mov.id)))}>Solo verdes</button>
              <button type="button" className="text-oliva-700 underline" onClick={() => setSeleccion(new Set(sugerencias.map((s) => s.mov.id)))}>Todas</button>
              <button type="button" className="text-oliva-700 underline" onClick={() => setSeleccion(new Set())}>Ninguna</button>
            </div>

            <div className="space-y-2 max-h-[52vh] overflow-y-auto pr-1">
              {sugerencias.map((s) => {
                const sel = seleccion.has(s.mov.id)
                const dot = s.color === 'verde' ? 'bg-green-500' : s.color === 'amarillo' ? 'bg-amber-400' : 'bg-red-500'
                const esDebito = Number(s.mov.debito) > 0
                return (
                  <label key={s.mov.id} className={`flex gap-2.5 items-start p-2.5 rounded-lg border cursor-pointer ${sel ? 'border-oliva-300 bg-oliva-50/60' : 'border-oliva-100'}`}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 mt-1 accent-oliva-700 shrink-0"
                      checked={sel}
                      onChange={(e) => setSeleccion((prev) => { const n = new Set(prev); if (e.target.checked) n.add(s.mov.id); else n.delete(s.mov.id); return n })}
                    />
                    <span className={`h-3 w-3 rounded-full mt-1 shrink-0 ${dot}`} />
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="text-oliva-700 break-words min-w-0">{fFecha(s.mov.fecha)} · {s.mov.descripcion}{s.mov.asunto ? ` · ${s.mov.asunto}` : ''}{s.mov.numero_doc ? ` · doc ${s.mov.numero_doc}` : ''}</span>
                        <span className={`tabular-nums font-semibold shrink-0 ${esDebito ? 'text-red-700' : 'text-green-700'}`}>{money(Math.abs(Number(s.mov.monto)))}</span>
                      </div>
                      <div className="text-oliva-900 mt-0.5">→ {s.tipo === 'gasto' ? 'Gasto' : s.tipo === 'venta' ? 'Venta' : 'Ingreso'}: <b>{s.etiqueta}</b> <span className="text-oliva-500">· {fFecha(s.candFecha)}</span></div>
                      <div className="text-oliva-500 mt-0.5">{s.motivo}</div>
                    </div>
                  </label>
                )
              })}
            </div>

            <div className="flex justify-between items-center gap-2 pt-2 border-t border-oliva-100">
              <span className="text-xs text-oliva-600">{seleccion.size} de {sugerencias.length} seleccionadas</span>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary" onClick={() => setRevisarAbierto(false)} disabled={aplicando}>Cancelar</button>
                <button type="button" className="btn-primary" onClick={aplicarSeleccion} disabled={aplicando || seleccion.size === 0}>
                  {aplicando ? 'Aplicando…' : `Confirmar ${seleccion.size} conciliación${seleccion.size === 1 ? '' : 'es'}`}
                </button>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  )
}

// Registrar un movimiento bancario pendiente como egreso (gasto) o ingreso,
// con la fecha del movimiento, y conciliarlo en el acto.
function RegistrarMovimientoDialog({
  mov, cuenta, catGasto, catIngreso, onCerrar, onOk,
}: {
  mov: MovBancario | null
  cuenta: Cuenta | null
  catGasto: CategoriaGasto[]
  catIngreso: CategoriaIngreso[]
  onCerrar: () => void
  onOk: () => void
}) {
  const { perfil } = useAuth()
  const esEgreso = !!mov && Number(mov.debito) > 0
  const [fecha, setFecha] = useState('')
  const [monto, setMonto] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [categoria, setCategoria] = useState('') // slug (gasto) o id (ingreso)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!mov) return
    setFecha(mov.fecha)
    setMonto(String(Number(mov.debito) > 0 ? mov.debito : mov.credito))
    const desc = [mov.descripcion, mov.asunto].filter(Boolean).join(' · ')
    setDescripcion(desc)
    setCategoria('')
    setError(null)
  }, [mov])

  async function guardar() {
    if (!mov || !cuenta || !perfil) return
    if (!categoria) { setError('Elegí una categoría.'); return }
    const m = Number(monto)
    if (!(m > 0)) { setError('El monto debe ser mayor a cero.'); return }
    setGuardando(true); setError(null)

    if (esEgreso) {
      const { data, error: e } = await supabase.from('gastos').insert({
        fecha,
        socio_id: perfil.id,
        categoria,
        monto: m,
        moneda: cuenta.moneda,
        descripcion: descripcion.trim() || null,
        metodo_pago: 'transferencia',
        reembolsable: false,
        reembolsado: false,
        es_adelanto: false,
        cuenta_id: cuenta.id,
        actualizado_en: new Date().toISOString(),
      }).select('id').single()
      if (e || !data) { setGuardando(false); setError(e?.message ?? 'No se pudo guardar'); return }
      await supabase.from('movimientos_bancarios').update({ conciliado_gasto_id: data.id }).eq('id', mov.id)
    } else {
      const { data, error: e } = await supabase.from('ingresos').insert({
        fecha,
        socio_id: perfil.id,
        categoria_id: Number(categoria),
        monto: m,
        moneda: cuenta.moneda,
        descripcion: descripcion.trim() || null,
        cuenta_id: cuenta.id,
        actualizado_en: new Date().toISOString(),
      }).select('id').single()
      if (e || !data) { setGuardando(false); setError(e?.message ?? 'No se pudo guardar'); return }
      await supabase.from('movimientos_bancarios').update({ conciliado_ingreso_id: data.id }).eq('id', mov.id)
    }
    setGuardando(false)
    onOk()
  }

  if (!mov) return null

  return (
    <Dialog abierto={mov !== null} onCerrar={onCerrar} titulo={esEgreso ? 'Registrar egreso' : 'Registrar ingreso'} ancho="sm">
      <div className="space-y-4">
        <p className="text-xs text-oliva-600">
          Se registra como {esEgreso ? 'gasto (egreso)' : 'ingreso'} con la fecha del movimiento y queda conciliado automáticamente.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Fecha</label>
            <input type="date" className="input" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </div>
          <div>
            <label className="label">Monto ({cuenta?.moneda ?? 'UYU'})</label>
            <input type="number" className="input tabular-nums" min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="label">Categoría</label>
          <select className="input" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            <option value="">Elegí…</option>
            {esEgreso
              ? catGasto.map((c) => <option key={c.id} value={c.slug}>{c.nombre}</option>)
              : catIngreso.map((c) => <option key={c.id} value={String(c.id)}>{c.nombre}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Descripción</label>
          <input className="input" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} />
        </div>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primary" onClick={guardar} disabled={guardando}>
            {guardando ? 'Guardando…' : (esEgreso ? 'Registrar egreso' : 'Registrar ingreso')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

// Conciliar un movimiento con VARIOS registros: un egreso con varios gastos
// (p.ej. un sueldo repartido en categorias) o un credito con varias ventas/ingresos
// (p.ej. un deposito que cubre varias ventas). Vincula cada uno via conciliado_mov_id.
interface CandVarios { tipo: 'gasto' | 'venta' | 'ingreso' | 'pago'; id: number; fecha: string; monto: number; etiqueta: string }

// Trae candidatos a conciliar de los ULTIMOS 18 MESES, EXCLUYENDO lo ya conciliado
// (por otro movimiento de cualquier cuenta, o ya enlazado por "varios").
// Egreso -> gastos; Credito -> ventas + ingresos. Montos en la moneda de la cuenta.
async function fetchCandidatosConc(esEgreso: boolean, monedaCta: string, clientePorId: Map<number, Cliente>, incluirPagos = false): Promise<CandVarios[]> {
  const d = new Date(); d.setMonth(d.getMonth() - 18)
  const piso = d.toISOString().slice(0, 10)
  const { data: refs } = await supabase.from('movimientos_bancarios').select('conciliado_gasto_id,conciliado_venta_id,conciliado_ingreso_id,conciliado_pago_id')
  const gRef = new Set<number>(), vRef = new Set<number>(), iRef = new Set<number>(), pRef = new Set<number>()
  for (const r of (refs ?? []) as Record<string, number | null>[]) {
    if (r.conciliado_gasto_id) gRef.add(r.conciliado_gasto_id)
    if (r.conciliado_venta_id) vRef.add(r.conciliado_venta_id)
    if (r.conciliado_ingreso_id) iRef.add(r.conciliado_ingreso_id)
    if (r.conciliado_pago_id) pRef.add(r.conciliado_pago_id)
  }
  if (esEgreso) {
    // No se concilian: promociones comerciales (regalos, sin movimiento real), adelantos ni
    // reembolsables (se liquidan dentro del sueldo), ni los costos de retiro de granel
    // (merma/muestra/etc.: costo nocional de elaboracion, no mueve dinero).
    const { data } = await supabase.from('gastos').select('id,fecha,monto,moneda,descripcion,categoria,conciliado_mov_id').eq('es_adelanto', false).eq('reembolsable', false).neq('categoria', 'promociones_comerciales').is('conciliado_mov_id', null).eq('moneda', monedaCta).gte('fecha', piso).order('fecha', { ascending: false })
    return ((data ?? []) as Record<string, any>[]).filter((g) => !gRef.has(g.id) && !(g.descripcion ?? '').startsWith('Retiro granel')).map((g) => ({ tipo: 'gasto' as const, id: g.id, fecha: g.fecha, monto: Number(g.monto), etiqueta: g.descripcion ?? g.categoria }))
  }
  const [vR, iR] = await Promise.all([
    // Ventas no-efectivo (las de efectivo se llevan como adelanto, no van al banco).
    supabase.from('ventas').select('id,fecha,total,cliente_id,moneda,cotizacion,conciliado_mov_id').neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false).or('forma_pago.is.null,forma_pago.neq.efectivo').is('conciliado_mov_id', null).gte('fecha', piso).order('fecha', { ascending: false }),
    // Ingresos depositados en banco (con cuenta); los de efectivo no se concilian.
    supabase.from('ingresos').select('id,fecha,monto,moneda,descripcion,conciliado_mov_id').is('conciliado_mov_id', null).not('cuenta_id', 'is', null).eq('moneda', monedaCta).gte('fecha', piso).order('fecha', { ascending: false }),
  ])
  const ventaMontoCta = (v: Record<string, any>) => { const esUSD = (v.moneda ?? 'UYU') === 'USD' && Number(v.cotizacion) > 0; return monedaCta === 'USD' ? (esUSD ? Number(v.total) / Number(v.cotizacion) : 0) : (esUSD ? 0 : Number(v.total)) }
  // Las ventas de distribuidores/mayoristas NO se concilian contra el banco: su cobro va por
  // "Cobro a cuenta" (pago), que baja el saldo. Por eso se excluyen de los candidatos.
  const esCC = (cid: number | null) => { const c = cid ? clientePorId.get(cid) : null; return c?.tipo === 'distribuidor' || c?.tipo === 'mayorista' }
  const vs = ((vR.data ?? []) as Record<string, any>[]).filter((v) => !vRef.has(v.id) && ventaMontoCta(v) > 0 && !esCC(v.cliente_id)).map((v) => ({ tipo: 'venta' as const, id: v.id, fecha: v.fecha, monto: ventaMontoCta(v), etiqueta: `Venta #${v.id}${v.cliente_id ? ` · ${clientePorId.get(v.cliente_id)?.nombre ?? ''}` : ''}` }))
  const is = ((iR.data ?? []) as Record<string, any>[]).filter((i) => !iRef.has(i.id)).map((i) => ({ tipo: 'ingreso' as const, id: i.id, fecha: i.fecha, monto: Number(i.monto), etiqueta: i.descripcion ?? 'Ingreso' }))
  let ps: CandVarios[] = []
  if (incluirPagos) {
    // Pagos a cuenta ya registrados (p.ej. desde Cuentas corrientes) sin conciliar: para enlazar
    // el credito del banco a ese pago en vez de crear uno nuevo (evita duplicar el ingreso).
    const { data: pR } = await supabase.from('pagos').select('id,fecha,monto,moneda,cliente_id,nota,medio_pago').eq('moneda', monedaCta).gte('fecha', piso).order('fecha', { ascending: false })
    // Los pagos en especie no movieron dinero: no se concilian contra un movimiento bancario.
    ps = ((pR ?? []) as Record<string, any>[]).filter((p) => !pRef.has(p.id) && p.medio_pago !== 'especie').map((p) => ({ tipo: 'pago' as const, id: p.id, fecha: p.fecha, monto: Number(p.monto), etiqueta: `Pago · ${p.cliente_id ? (clientePorId.get(p.cliente_id)?.nombre ?? '') : ''}${p.nota ? ` (${p.nota})` : ''}` }))
  }
  return [...vs, ...is, ...ps]
}

// Conciliar un movimiento con VARIOS registros: un egreso con varios gastos
// (p.ej. un sueldo repartido en categorias) o un credito con varias ventas/ingresos.
function ConciliarVariosDialog({
  mov, cuenta, clientePorId, onCerrar, onOk,
}: {
  mov: MovBancario | null
  cuenta: Cuenta | null
  clientePorId: Map<number, Cliente>
  onCerrar: () => void
  onOk: () => void
}) {
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [candidatos, setCandidatos] = useState<CandVarios[]>([])
  const [cargando, setCargando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mesFiltro, setMesFiltro] = useState<string>('todos')

  const esEgreso = !!mov && Number(mov.debito) > 0
  const movMonto = mov ? Math.abs(esEgreso ? Number(mov.debito) : Number(mov.credito)) : 0
  const monedaCta = cuenta?.moneda ?? 'UYU'

  useEffect(() => {
    setSel(new Set()); setError(null); setCandidatos([]); setMesFiltro('todos')
    if (!mov) return
    const fechaM = new Date(mov.fecha).getTime()
    setCargando(true)
    fetchCandidatosConc(esEgreso, monedaCta, clientePorId)
      .then((cs) => setCandidatos(cs.sort((a, b) => Math.abs(a.monto - movMonto) - Math.abs(b.monto - movMonto) || Math.abs(new Date(a.fecha).getTime() - fechaM) - Math.abs(new Date(b.fecha).getTime() - fechaM))))
      .catch((e) => setError(String(e)))
      .finally(() => setCargando(false))
  }, [mov])

  const mesesCand = useMemo(() => [...new Set(candidatos.map((c) => c.fecha.slice(0, 7)))].sort().reverse(), [candidatos])

  if (!mov) return null

  const mesLabel = (k: string) => { const [y, m] = k.split('-').map(Number); return `${new Date(y, m - 1, 1).toLocaleString('es-UY', { month: 'long' })} ${y}` }
  // El filtro de mes solo oculta filas; la selección y el total se mantienen entre meses,
  // así se puede conciliar un movimiento con registros de meses distintos (pagos diferidos).
  const visibles = mesFiltro === 'todos' ? candidatos : candidatos.filter((c) => c.fecha.slice(0, 7) === mesFiltro)

  const key = (c: CandVarios) => `${c.tipo}-${c.id}`
  const sumSel = candidatos.filter((c) => sel.has(key(c))).reduce((s, c) => s + c.monto, 0)
  const coincide = Math.abs(sumSel - movMonto) < 0.01

  function toggle(k: string) {
    setSel((prev) => { const s = new Set(prev); if (s.has(k)) s.delete(k); else s.add(k); return s })
  }

  async function guardar() {
    if (sel.size === 0) { setError('Elegí al menos un registro.'); return }
    setGuardando(true); setError(null)
    const elegidos = candidatos.filter((c) => sel.has(key(c)))
    const porTabla = { gasto: 'gastos', venta: 'ventas', ingreso: 'ingresos' } as const
    for (const t of ['gasto', 'venta', 'ingreso'] as const) {
      const ids = elegidos.filter((c) => c.tipo === t).map((c) => c.id)
      if (ids.length === 0) continue
      const { error: e } = await supabase.from(porTabla[t]).update({ conciliado_mov_id: mov!.id }).in('id', ids)
      if (e) { setGuardando(false); setError(e.message); return }
    }
    setGuardando(false)
    onOk()
  }

  return (
    <Dialog abierto={mov !== null} onCerrar={onCerrar} titulo={esEgreso ? 'Conciliar con varios gastos' : 'Conciliar con varias ventas/ingresos'} ancho="md">
      <div className="space-y-3">
        <div className="text-sm text-oliva-700">
          {esEgreso ? 'Egreso' : 'Crédito'}: <b>{mov.fecha}</b> · {mov.descripcion}{mov.asunto ? ` · ${mov.asunto}` : ''} · <b className={esEgreso ? 'text-red-700' : 'text-green-700'}>{money(movMonto, monedaCta === 'USD' ? 'USD' : 'UYU')}</b>
        </div>
        <p className="text-xs text-oliva-600">
          {esEgreso ? 'Marcá los gastos que paga este movimiento (p.ej. un sueldo repartido en categorías).' : 'Marcá las ventas o ingresos que cubre este depósito. Podés elegir varios.'}
        </p>
        <div className={`text-sm font-semibold ${coincide ? 'text-green-700' : 'text-oliva-700'}`}>
          {sel.size} seleccionado{sel.size === 1 ? '' : 's'} · {money(sumSel, monedaCta === 'USD' ? 'USD' : 'UYU')}
          {sel.size > 0 && (coincide ? ' · coincide ✅' : ` · ${sumSel > movMonto ? 'excede' : 'faltan'} ${money(Math.abs(movMonto - sumSel), monedaCta === 'USD' ? 'USD' : 'UYU')}`)}
        </div>
        {mesesCand.length > 1 && (
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-oliva-600 shrink-0">Ver mes:</label>
            <select className="input text-sm py-1" value={mesFiltro} onChange={(e) => setMesFiltro(e.target.value)}>
              <option value="todos">Todos los meses ({candidatos.length})</option>
              {mesesCand.map((k) => <option key={k} value={k}>{mesLabel(k)} ({candidatos.filter((c) => c.fecha.slice(0, 7) === k).length})</option>)}
            </select>
            <span className="text-[11px] text-oliva-500">La selección se mantiene al cambiar de mes (podés mezclar meses).</span>
          </div>
        )}
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="max-h-[45vh] overflow-y-auto rounded-lg border border-oliva-100 divide-y divide-oliva-100/70">
          {cargando ? (
            <div className="px-3 py-4 text-sm text-oliva-500">Buscando…</div>
          ) : visibles.length === 0 ? (
            <div className="px-3 py-4 text-sm text-oliva-500">No hay {esEgreso ? 'gastos' : 'ventas ni ingresos'} sin conciliar{mesFiltro === 'todos' ? ` en ${monedaCta}` : ' en ese mes'}.</div>
          ) : visibles.map((c) => (
            <label key={key(c)} className="flex items-start gap-2 px-3 py-2 text-sm hover:bg-oliva-50 cursor-pointer">
              <input type="checkbox" className="h-4 w-4 accent-oliva-700 mt-0.5 shrink-0" checked={sel.has(key(c))} onChange={() => toggle(key(c))} />
              {!esEgreso && <span className="text-[10px] uppercase tracking-wide rounded-full px-1.5 py-[1px] bg-oliva-100 text-oliva-700 shrink-0 mt-0.5">{c.tipo}</span>}
              <span className="tabular-nums text-oliva-500 shrink-0 mt-0.5">{c.fecha.slice(5)}</span>
              <span className="flex-1 min-w-0 break-words text-oliva-800">{c.etiqueta}</span>
              <span className="tabular-nums text-oliva-900 shrink-0 mt-0.5">{money(c.monto, monedaCta === 'USD' ? 'USD' : 'UYU')}</span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primary" onClick={guardar} disabled={guardando || sel.size === 0}>{guardando ? 'Guardando…' : `Conciliar ${sel.size || ''}`}</button>
        </div>
      </div>
    </Dialog>
  )
}

// Lista compacta de un tipo de registro (ventas/ingresos/egresos) con su estado de conciliacion.
// estado: 'ok' = conciliado · 'pendiente' = falta conciliar (pasó por el banco) · 'sueldo' = se
// salda dentro del sueldo (adelantos/reembolsables) · 'na' = no aplica (efectivo, cuenta corriente).
interface FilaResumen { id: number; fecha: string; monto: number; moneda: string; etiqueta: string; estado: 'ok' | 'pendiente' | 'sueldo' | 'na'; motivo?: string }
function ResumenLista({ titulo, filas }: { titulo: string; filas: FilaResumen[] }) {
  const ok = filas.filter((f) => f.estado === 'ok').length
  const pend = filas.filter((f) => f.estado === 'pendiente').length
  const icono = (e: FilaResumen['estado']) => e === 'ok' ? '✅' : e === 'pendiente' ? '🔴' : e === 'sueldo' ? '💼' : '⚪'
  const titulos: Record<FilaResumen['estado'], string> = { ok: 'Conciliado', pendiente: 'Falta conciliar', sueldo: 'Se salda en el sueldo', na: 'No aplica' }
  return (
    <div className="rounded-lg border border-oliva-100 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 bg-oliva-50 border-b border-oliva-100">
        <span className="text-xs font-semibold uppercase tracking-wide text-oliva-700">{titulo}</span>
        <span className="text-[11px] text-oliva-600">{ok}/{ok + pend} conc.{pend > 0 ? ` · ${pend} falta${pend === 1 ? '' : 'n'}` : ''}</span>
      </div>
      {filas.length === 0 ? (
        <div className="px-3 py-3 text-xs text-oliva-500">Sin registros.</div>
      ) : (
        <div className="max-h-72 overflow-y-auto divide-y divide-oliva-100/70">
          {filas.map((f) => (
            <div key={f.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
              <span title={`${titulos[f.estado]}${f.motivo ? ` (${f.motivo})` : ''}`} className="shrink-0">{icono(f.estado)}</span>
              <span className="tabular-nums text-oliva-500 shrink-0">{f.fecha.slice(5)}</span>
              <span className="flex-1 truncate text-oliva-800">{f.etiqueta}{(f.estado === 'na' || f.estado === 'sueldo') && f.motivo ? <span className="text-oliva-400"> · {f.motivo}</span> : null}</span>
              <span className="tabular-nums text-oliva-900 shrink-0">{money(f.monto, f.moneda === 'USD' ? 'USD' : 'UYU')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Conciliar manualmente un movimiento pendiente con UN registro ya existente
// (venta/ingreso para creditos; gasto para debitos). Busca en 18 meses y excluye lo ya conciliado.
function ConciliarConExistenteDialog({
  mov, cuenta, clientePorId, onCerrar, onOk,
}: {
  mov: MovBancario | null
  cuenta: Cuenta | null
  clientePorId: Map<number, Cliente>
  onCerrar: () => void
  onOk: () => void
}) {
  const [candidatos, setCandidatos] = useState<CandVarios[]>([])
  const [cargando, setCargando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mesFiltro, setMesFiltro] = useState<string>('todos')

  const esEgreso = !!mov && Number(mov.debito) > 0
  const movMonto = mov ? Math.abs(esEgreso ? Number(mov.debito) : Number(mov.credito)) : 0
  const monedaCta = cuenta?.moneda ?? 'UYU'

  useEffect(() => {
    setError(null); setCandidatos([]); setMesFiltro('todos')
    if (!mov) return
    const fechaM = new Date(mov.fecha).getTime()
    setCargando(true)
    fetchCandidatosConc(esEgreso, monedaCta, clientePorId, true)
      .then((cs) => setCandidatos(cs.sort((a, b) => Math.abs(a.monto - movMonto) - Math.abs(b.monto - movMonto) || Math.abs(new Date(a.fecha).getTime() - fechaM) - Math.abs(new Date(b.fecha).getTime() - fechaM))))
      .catch((e) => setError(String(e)))
      .finally(() => setCargando(false))
  }, [mov])

  // Meses disponibles entre los candidatos (para el selector), más reciente primero.
  const mesesCand = useMemo(() => [...new Set(candidatos.map((c) => c.fecha.slice(0, 7)))].sort().reverse(), [candidatos])

  if (!mov) return null

  const mesLabel = (k: string) => { const [y, m] = k.split('-').map(Number); return `${new Date(y, m - 1, 1).toLocaleString('es-UY', { month: 'long' })} ${y}` }
  // Se mantiene el orden por coincidencia; el filtro de mes solo oculta los de otros meses.
  const visibles = mesFiltro === 'todos' ? candidatos : candidatos.filter((c) => c.fecha.slice(0, 7) === mesFiltro)

  async function enlazar(c: CandVarios) {
    setGuardando(true); setError(null)
    const patch =
      c.tipo === 'venta' ? { conciliado_venta_id: c.id, conciliado_gasto_id: null, conciliado_ingreso_id: null, conciliado_pago_id: null, es_transferencia_interna: false }
      : c.tipo === 'ingreso' ? { conciliado_ingreso_id: c.id, conciliado_venta_id: null, conciliado_gasto_id: null, conciliado_pago_id: null, es_transferencia_interna: false }
      : c.tipo === 'pago' ? { conciliado_pago_id: c.id, conciliado_venta_id: null, conciliado_gasto_id: null, conciliado_ingreso_id: null, es_transferencia_interna: false }
      : { conciliado_gasto_id: c.id, conciliado_venta_id: null, conciliado_ingreso_id: null, conciliado_pago_id: null, es_transferencia_interna: false }
    const { error: e } = await supabase.from('movimientos_bancarios').update(patch).eq('id', mov!.id)
    setGuardando(false)
    if (e) { setError(e.message); return }
    onOk()
  }

  return (
    <Dialog abierto={mov !== null} onCerrar={onCerrar} titulo="Conciliar con un registro existente" ancho="md">
      <div className="space-y-3">
        <div className="text-sm text-oliva-700">
          Movimiento: <b>{mov.fecha}</b> · {mov.descripcion}{mov.asunto ? ` · ${mov.asunto}` : ''} ·{' '}
          <b className={esEgreso ? 'text-red-700' : 'text-green-700'}>{money(movMonto, monedaCta === 'USD' ? 'USD' : 'UYU')}</b>
        </div>
        <p className="text-xs text-oliva-600">
          Elegí el {esEgreso ? 'gasto' : 'venta o ingreso'} que corresponde. Muestra solo lo <b>no conciliado</b> (últimos 18 meses), con los de monto parecido primero. Podés filtrar por mes para no marearte.
        </p>
        {mesesCand.length > 1 && (
          <div className="flex items-center gap-2">
            <label className="text-xs text-oliva-600 shrink-0">Mes del registro:</label>
            <select className="input text-sm py-1" value={mesFiltro} onChange={(e) => setMesFiltro(e.target.value)}>
              <option value="todos">Todos los meses ({candidatos.length})</option>
              {mesesCand.map((k) => <option key={k} value={k}>{mesLabel(k)} ({candidatos.filter((c) => c.fecha.slice(0, 7) === k).length})</option>)}
            </select>
          </div>
        )}
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-oliva-100 divide-y divide-oliva-100/70">
          {cargando ? (
            <div className="px-3 py-4 text-sm text-oliva-500">Buscando…</div>
          ) : visibles.length === 0 ? (
            <div className="px-3 py-4 text-sm text-oliva-500">No hay {esEgreso ? 'gastos' : 'ventas ni ingresos'} sin conciliar{mesFiltro === 'todos' ? ` en ${monedaCta}` : ' en ese mes'}.</div>
          ) : visibles.map((c) => {
            const exacto = Math.abs(c.monto - movMonto) < 0.01
            return (
              <button
                key={`${c.tipo}-${c.id}`}
                type="button"
                disabled={guardando}
                onClick={() => enlazar(c)}
                className={`w-full flex items-start gap-2 px-3 py-2 text-left text-sm hover:bg-oliva-50 ${exacto ? 'bg-green-50/60' : ''}`}
              >
                <span className="text-[10px] uppercase tracking-wide rounded-full px-2 py-[1px] bg-oliva-100 text-oliva-700 shrink-0 mt-0.5">{c.tipo}</span>
                <span className="tabular-nums text-oliva-500 shrink-0 mt-0.5">{c.fecha.slice(5)}</span>
                <span className="flex-1 min-w-0 break-words text-oliva-800">{c.etiqueta}</span>
                {exacto && <span className="text-[10px] text-green-700 shrink-0">monto exacto</span>}
                <span className="tabular-nums text-oliva-900 shrink-0">{money(c.monto, monedaCta === 'USD' ? 'USD' : 'UYU')}</span>
              </button>
            )
          })}
        </div>
        <div className="flex justify-end">
          <button className="btn-secondary" onClick={onCerrar}>Cerrar</button>
        </div>
      </div>
    </Dialog>
  )
}

// Registrar un credito del banco como "cobro a cuenta" de un cliente (pago
// contra su cuenta corriente), sin ligarlo a una venta puntual. Para
// distribuidores/mayoristas que liquidan montos que no coinciden con una venta.
function CobroACuentaDialog({
  mov, cuenta, clientes, onCerrar, onOk,
}: {
  mov: MovBancario | null
  cuenta: Cuenta | null
  clientes: Cliente[]
  onCerrar: () => void
  onOk: () => void
}) {
  const { perfil } = useAuth()
  const [busca, setBusca] = useState('')
  const [clienteId, setClienteId] = useState<number | null>(null)
  const [monto, setMonto] = useState('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!mov) return
    setMonto(String(Number(mov.credito)))
    setBusca(''); setClienteId(null); setNota(''); setError(null)
  }, [mov])

  const prioridad = (t?: string) => (t === 'distribuidor' ? 0 : t === 'mayorista' ? 1 : 2)
  const sugeridos = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return [...clientes]
      .filter((c) => !q || c.nombre.toLowerCase().includes(q))
      .sort((a, b) => prioridad(a.tipo) - prioridad(b.tipo) || a.nombre.localeCompare(b.nombre))
      .slice(0, 30)
  }, [clientes, busca])

  const clienteSel = clientes.find((c) => c.id === clienteId) ?? null

  async function guardar() {
    if (!mov || !cuenta || !perfil) return
    if (!clienteId) { setError('Elegí el cliente.'); return }
    const m = Number(monto)
    if (!(m > 0)) { setError('El monto debe ser mayor a cero.'); return }
    setGuardando(true); setError(null)
    const { data, error: e } = await supabase.from('pagos').insert({
      cliente_id: clienteId,
      fecha: mov.fecha,
      monto: m,
      moneda: cuenta.moneda,
      medio_pago: 'transferencia',
      cuenta_id: cuenta.id,
      nota: nota.trim() || (mov.asunto ?? null),
      socio_id: perfil.id,
      actualizado_en: new Date().toISOString(),
    }).select('id').single()
    if (e || !data) { setGuardando(false); setError(e?.message ?? 'No se pudo guardar'); return }
    await supabase.from('movimientos_bancarios').update({ conciliado_pago_id: data.id }).eq('id', mov.id)
    setGuardando(false)
    onOk()
  }

  if (!mov) return null

  return (
    <Dialog abierto={mov !== null} onCerrar={onCerrar} titulo="Cobro a cuenta de cliente" ancho="sm">
      <div className="space-y-4">
        <p className="text-xs text-oliva-600">
          Registra este crédito como un <b>pago a cuenta</b> del cliente (se descuenta de su saldo), sin ligarlo a una venta puntual. Queda conciliado.
        </p>
        <div className="text-xs text-oliva-700">
          {mov.fecha} · {mov.descripcion}{mov.asunto ? ` · ${mov.asunto}` : ''} · <b className="text-green-700">{money(Number(mov.credito))}</b>
        </div>
        <div>
          <label className="label">Cliente</label>
          {clienteSel ? (
            <div className="flex items-center justify-between rounded-md border border-oliva-200 px-3 py-2 text-sm">
              <span className="text-oliva-900">{clienteSel.nombre}{clienteSel.tipo ? ` · ${clienteSel.tipo}` : ''}</span>
              <button className="text-xs text-oliva-600 underline" onClick={() => setClienteId(null)}>cambiar</button>
            </div>
          ) : (
            <>
              <input className="input" placeholder="Buscar cliente…" value={busca} onChange={(e) => setBusca(e.target.value)} autoFocus />
              <div className="mt-1 max-h-44 overflow-y-auto rounded-md border border-oliva-100 divide-y divide-oliva-100/70">
                {sugeridos.map((c) => (
                  <button key={c.id} type="button" className="w-full text-left px-3 py-1.5 text-sm hover:bg-oliva-50 flex items-center justify-between" onClick={() => setClienteId(c.id)}>
                    <span className="text-oliva-800 truncate">{c.nombre}</span>
                    {c.tipo && c.tipo !== 'minorista' && <span className="text-[10px] uppercase tracking-wide text-aceite-600 shrink-0 ml-2">{c.tipo}</span>}
                  </button>
                ))}
                {sugeridos.length === 0 && <div className="px-3 py-2 text-xs text-oliva-500">Sin resultados.</div>}
              </div>
            </>
          )}
        </div>
        <div>
          <label className="label">Monto ({cuenta?.moneda ?? 'UYU'})</label>
          <input type="number" className="input tabular-nums" min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
        </div>
        <div>
          <label className="label">Nota (opcional)</label>
          <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={mov.asunto ?? 'Pago a cuenta'} />
        </div>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Registrar cobro'}</button>
        </div>
      </div>
    </Dialog>
  )
}

// ============================================================
// Cuentas corrientes (distribuidores / mayoristas)
// Saldo por cliente = ventas (debe) − pagos a cuenta (haber). Base UYU.
// ============================================================
export function CuentasCorrientes({ onVerVenta }: { onVerVenta?: (ventaId: number) => void } = {}) {
  const { perfil } = useAuth()
  const [clientes, setClientes] = useState<Cliente[]>([])
  const [ventas, setVentas] = useState<Venta[]>([])
  const [pagos, setPagos] = useState<Pago[]>([])
  const [cargando, setCargando] = useState(true)
  const [sel, setSel] = useState<number | null>(null)
  const [editSaldo, setEditSaldo] = useState<Cliente | null>(null)
  const [pagarCliente, setPagarCliente] = useState<Cliente | null>(null)
  const [editarPago, setEditarPago] = useState<Pago | null>(null)
  // Cliente al que se le va a enviar un mensaje por WhatsApp (recordatorio o estado de cuenta).
  const [enviarA, setEnviarA] = useState<{ c: Cliente; saldoUYU: number; saldoUSD: number } | null>(null)

  async function cargar() {
    setCargando(true)
    const { data: cl } = await supabase.from('clientes').select('id,nombre,tipo,telefono,whatsapp,saldo_inicial,saldo_inicial_usd,saldo_inicial_fecha').in('tipo', ['distribuidor', 'mayorista']).order('nombre')
    const arr = (cl as Cliente[]) ?? []
    setClientes(arr)
    const ids = arr.map((c) => c.id)
    if (ids.length > 0) {
      const [v, p] = await Promise.all([
        supabase.from('ventas').select('id,fecha,total,con_factura,ubicacion_id,cliente_id,moneda,cotizacion,entregado,fecha_entrega').in('cliente_id', ids).neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false),
        supabase.from('pagos').select('id,cliente_id,fecha,monto,moneda,medio_pago,nota,cuenta_id').in('cliente_id', ids),
      ])
      setVentas((v.data as Venta[]) ?? [])
      setPagos((p.data as Pago[]) ?? [])
    } else { setVentas([]); setPagos([]) }
    setCargando(false)
  }
  useEffect(() => { cargar() }, [])

  const cliById = useMemo(() => new Map(clientes.map((c) => [c.id, c])), [clientes])
  // Solo cuentan los movimientos POSTERIORES a la fecha del saldo inicial (ese saldo ya resume lo previo).
  const despuesDeCorte = (c: Cliente | undefined, fecha: string) => !c?.saldo_inicial_fecha || fecha > c.saldo_inicial_fecha
  // La venta en USD guarda total en pesos + cotizacion; el monto original en USD = total/cotizacion.
  const ventaEsUSD = (v: Venta) => (v.moneda ?? 'UYU') === 'USD' && !!v.cotizacion && Number(v.cotizacion) > 0
  const ventaMonto = (v: Venta) => (ventaEsUSD(v) ? Number(v.total) / Number(v.cotizacion) : Number(v.total))

  type LedgerRow = { fecha: string; tipo: 'inicial' | 'venta' | 'pago'; detalle: string; debe: number; haber: number; moneda: string; pago?: Pago; ventaId?: number }
  type Acum = { iniUYU: number; iniUSD: number; vUYU: number; vUSD: number; pUYU: number; pUSD: number }
  const porCliente = useMemo(() => {
    const m = new Map<number, Acum>()
    for (const c of clientes) m.set(c.id, { iniUYU: Number(c.saldo_inicial ?? 0), iniUSD: Number(c.saldo_inicial_usd ?? 0), vUYU: 0, vUSD: 0, pUYU: 0, pUSD: 0 })
    for (const v of ventas) {
      if (!v.cliente_id || !m.has(v.cliente_id)) continue
      if (!despuesDeCorte(cliById.get(v.cliente_id), v.fecha)) continue
      const a = m.get(v.cliente_id)!
      if (ventaEsUSD(v)) a.vUSD += ventaMonto(v); else a.vUYU += Number(v.total)
    }
    for (const p of pagos) {
      if (!p.cliente_id || !m.has(p.cliente_id)) continue
      if (!despuesDeCorte(cliById.get(p.cliente_id), p.fecha)) continue
      const a = m.get(p.cliente_id)!
      if (p.moneda === 'USD') a.pUSD += Number(p.monto); else a.pUYU += Number(p.monto)
    }
    return m
  }, [clientes, ventas, pagos, cliById])

  const filas = clientes
    .map((c) => {
      const a = porCliente.get(c.id) ?? { iniUYU: 0, iniUSD: 0, vUYU: 0, vUSD: 0, pUYU: 0, pUSD: 0 }
      return { c, ...a, saldoUYU: a.iniUYU + a.vUYU - a.pUYU, saldoUSD: a.iniUSD + a.vUSD - a.pUSD }
    })
    .filter((f) => Math.abs(f.saldoUYU) > 0.01 || Math.abs(f.saldoUSD) > 0.01 || f.vUYU > 0 || f.vUSD > 0 || f.pUYU > 0 || f.pUSD > 0)
    .sort((a, b) => (b.saldoUYU + b.saldoUSD * 40) - (a.saldoUYU + a.saldoUSD * 40))

  const totalCobrarUYU = filas.reduce((s, f) => s + Math.max(0, f.saldoUYU), 0)
  const totalCobrarUSD = filas.reduce((s, f) => s + Math.max(0, f.saldoUSD), 0)
  const hayUSD = filas.some((f) => Math.abs(f.saldoUSD) > 0.01 || f.vUSD > 0 || f.pUSD > 0)

  // Ultima entrega por cliente (para el contador de dias) y recordatorio por WhatsApp.
  const ultimaEntrega = useMemo(() => {
    const m = new Map<number, string>()
    for (const v of ventas) {
      if (!v.cliente_id || !v.entregado) continue
      const f = v.fecha_entrega ?? v.fecha
      const cur = m.get(v.cliente_id)
      if (!cur || f > cur) m.set(v.cliente_id, f)
    }
    return m
  }, [ventas])

  function recordar(c: Cliente, saldoUYU: number, saldoUSD: number) {
    const wa = normalizarTelWA(c.whatsapp ?? c.telefono ?? null)
    const socio = perfil?.nombre?.split(' ')[0] ?? ''
    const saldoTxt = [saldoUYU > 0.01 ? money(saldoUYU) : null, saldoUSD > 0.01 ? money(saldoUSD, 'USD') : null].filter(Boolean).join(' + ')
    const partes = [
      `Hola ${c.nombre?.split(' ')[0] ?? ''}!`.trim(),
      'Te escribo de Sierras de Aiguá 🫒',
      '',
      `Te paso el saldo pendiente de tu cuenta: *${saldoTxt}*.`,
      'Cuando puedas coordinamos el pago, ¡gracias! 🙏',
    ]
    // Datos de transferencia (según el socio logueado; USD si la deuda es solo en dólares).
    const banco = usuarioDatosBancarios(perfil?.nombre, false, saldoUSD > 0.01 && saldoUYU <= 0.01 ? 'USD' : 'UYU')
    if (banco) { partes.push(''); partes.push(...banco) }
    if (socio) { partes.push(''); partes.push(socio) }
    const texto = encodeURIComponent(partes.join('\n'))
    window.open(wa ? `https://wa.me/${wa}?text=${texto}` : `https://wa.me/?text=${texto}`, '_blank')
  }

  // Comparte el estado de cuenta completo (historial de ventas y pagos + saldo final) por WhatsApp.
  // Tono neutro de "resumen de cuenta", sin pedido de pago ni datos bancarios.
  function estadoCuenta(c: Cliente, saldoUYU: number, saldoUSD: number) {
    const wa = normalizarTelWA(c.whatsapp ?? c.telefono ?? null)
    const socio = perfil?.nombre?.split(' ')[0] ?? ''
    const rows = construirLedger(c.id)
    // WhatsApp no admite color de letra; distinguimos venta/pago con un icono (igual que la app)
    // y el signo - en los pagos.
    const lineas = rows.map((r) => {
      const esUSD = r.moneda === 'USD'
      const esPago = r.haber > 0
      const imp = esPago ? r.haber : r.debe
      const icono = r.tipo === 'pago' ? '💵' : r.tipo === 'inicial' ? '⚖️' : '🧾'
      const fechaTxt = r.fecha ? fFecha(r.fecha) : ''
      return `${icono} ${fechaTxt ? fechaTxt + ' · ' : ''}${r.detalle}: ${esPago ? '− ' : ''}${money(imp, esUSD ? 'USD' : 'UYU')}`
    })
    const saldoTxt = [saldoUYU > 0.01 ? money(saldoUYU) : null, saldoUSD > 0.01 ? money(saldoUSD, 'USD') : null].filter(Boolean).join(' + ') || money(0)
    const partes = [
      `Hola ${c.nombre?.split(' ')[0] ?? ''}!`.trim(),
      'Te paso el estado de tu cuenta en Sierras de Aiguá 🫒',
      '',
      ...(lineas.length ? lineas : ['(sin movimientos registrados)']),
      '',
      `Saldo actual: *${saldoTxt}*`,
    ]
    if (socio) { partes.push(''); partes.push(socio) }
    const texto = encodeURIComponent(partes.join('\n'))
    window.open(wa ? `https://wa.me/${wa}?text=${texto}` : `https://wa.me/?text=${texto}`, '_blank')
  }

  // Movimientos de un cliente (saldo inicial + ventas + pagos), ordenados. Se usa tanto para el
  // detalle expandido como para armar el estado de cuenta que se comparte por WhatsApp.
  function construirLedger(cId: number): LedgerRow[] {
    const c = cliById.get(cId)
    const rows: LedgerRow[] = []
    if (c && Number(c.saldo_inicial ?? 0) !== 0) rows.push({ fecha: c.saldo_inicial_fecha ?? '', tipo: 'inicial', detalle: `Saldo inicial${c.saldo_inicial_fecha ? ` al ${c.saldo_inicial_fecha}` : ''}`, debe: Number(c.saldo_inicial ?? 0), haber: 0, moneda: 'UYU' })
    if (c && Number(c.saldo_inicial_usd ?? 0) !== 0) rows.push({ fecha: c.saldo_inicial_fecha ?? '', tipo: 'inicial', detalle: `Saldo inicial USD${c.saldo_inicial_fecha ? ` al ${c.saldo_inicial_fecha}` : ''}`, debe: Number(c.saldo_inicial_usd ?? 0), haber: 0, moneda: 'USD' })
    ventas.filter((v) => v.cliente_id === cId && despuesDeCorte(c, v.fecha)).forEach((v) => rows.push({ fecha: v.fecha, tipo: 'venta', detalle: `Venta #${v.id}`, debe: ventaMonto(v), haber: 0, moneda: ventaEsUSD(v) ? 'USD' : 'UYU', ventaId: v.id }))
    pagos.filter((p) => p.cliente_id === cId && despuesDeCorte(c, p.fecha)).forEach((p) => rows.push({ fecha: p.fecha, tipo: 'pago', detalle: p.nota ?? 'Pago a cuenta', debe: 0, haber: Number(p.monto), moneda: p.moneda, pago: p }))
    return rows.sort((a, b) => (a.tipo === 'inicial' ? -1 : b.tipo === 'inicial' ? 1 : a.fecha.localeCompare(b.fecha)))
  }

  const ledger = useMemo(() => (sel ? construirLedger(sel) : []), [sel, ventas, pagos, cliById]) // eslint-disable-line react-hooks/exhaustive-deps

  if (cargando) return <div className="card p-6 text-sm text-oliva-700">Cargando…</div>

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Kpi titulo="Clientes con cuenta" valor={String(filas.length)} />
        <Kpi titulo="Total por cobrar (pesos)" valor={money(totalCobrarUYU)} tono={totalCobrarUYU > 0 ? 'aceite' : undefined} />
        {hayUSD && <Kpi titulo="Total por cobrar (USD)" valor={money(totalCobrarUSD, 'USD')} tono={totalCobrarUSD > 0 ? 'aceite' : undefined} />}
      </div>
      <p className="text-xs text-oliva-600">
        Saldo = saldo inicial + ventas − pagos a cuenta. Positivo (rojo) = el cliente debe. Los pagos se registran desde la conciliación bancaria (“Cobro a cuenta”). Para empezar, cargá el saldo inicial que cada cliente debe hoy (botón en el detalle).
      </p>

      {filas.length === 0 ? (
        <div className="card p-6 text-sm text-oliva-700">No hay distribuidores o mayoristas con movimientos.</div>
      ) : (
        <div className="card p-0 overflow-x-auto">
          <table className="w-full text-sm min-w-[520px]">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-oliva-600 border-b border-oliva-100 bg-oliva-50">
                <th className="py-2 px-3">Cliente</th>
                <th className="py-2 px-3 text-right">Saldo (pesos)</th>
                {hayUSD && <th className="py-2 px-3 text-right">Saldo (USD)</th>}
                <th className="py-2 px-3 text-right">Últ. entrega</th>
                <th className="py-2 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => {
                const fEnt = ultimaEntrega.get(f.c.id)
                const debe = f.saldoUYU > 0.01 || f.saldoUSD > 0.01
                const abierto = sel === f.c.id
                const nCols = hayUSD ? 5 : 4
                return [
                <tr
                  key={f.c.id}
                  className={`border-b border-oliva-100/70 last:border-0 cursor-pointer hover:bg-oliva-50/60 ${abierto ? 'bg-oliva-50/60' : ''}`}
                  onClick={() => setSel(abierto ? null : f.c.id)}
                >
                  <td className="py-2 px-3 text-oliva-900">
                    <span className="text-oliva-400 mr-1">{abierto ? '▾' : '▸'}</span>
                    {f.c.nombre}
                    <span className="text-[10px] uppercase tracking-wide text-aceite-600 ml-1.5">{f.c.tipo}</span>
                    {(f.iniUYU !== 0 || f.iniUSD !== 0) && <span className="block text-[10px] text-oliva-500 pl-4">inicial {money(f.iniUYU)}{f.iniUSD !== 0 ? ` · ${money(f.iniUSD, 'USD')}` : ''}{f.c.saldo_inicial_fecha ? ` (${f.c.saldo_inicial_fecha})` : ''}</span>}
                  </td>
                  <td className={`py-2 px-3 text-right tabular-nums font-semibold ${f.saldoUYU > 0.01 ? 'text-red-700' : f.saldoUYU < -0.01 ? 'text-green-700' : 'text-oliva-500'}`}>{money(f.saldoUYU)}</td>
                  {hayUSD && <td className={`py-2 px-3 text-right tabular-nums font-semibold ${f.saldoUSD > 0.01 ? 'text-red-700' : f.saldoUSD < -0.01 ? 'text-green-700' : 'text-oliva-400'}`}>{Math.abs(f.saldoUSD) > 0.01 ? money(f.saldoUSD, 'USD') : '—'}</td>}
                  <td className="py-2 px-3 text-right tabular-nums text-oliva-600 whitespace-nowrap">{fEnt ? fFecha(fEnt) : '—'}</td>
                  <td className="py-2 px-3 text-right whitespace-nowrap">
                    <div className="flex gap-2 justify-end items-center">
                      <button className="text-xs rounded-md bg-oliva-800 hover:bg-oliva-900 text-oliva-50 px-2 py-0.5 font-medium" title="Registrar un pago a cuenta" onClick={(e) => { e.stopPropagation(); setPagarCliente(f.c) }}>+ Pago</button>
                      {debe && (
                        <button className="text-xs rounded-md bg-green-600 hover:bg-green-700 text-white px-2 py-0.5 font-medium" title="Enviar por WhatsApp: recordatorio o estado de cuenta" onClick={(e) => { e.stopPropagation(); setEnviarA({ c: f.c, saldoUYU: f.saldoUYU, saldoUSD: f.saldoUSD }) }}>Enviar</button>
                      )}
                    </div>
                  </td>
                </tr>,
                abierto ? (
                <tr key={f.c.id + '-exp'} className="bg-oliva-50/40 border-b border-oliva-100">
                  <td colSpan={nCols} className="p-0">
                    <div className="px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap border-b border-oliva-100">
                      <button className="text-xs text-oliva-700 underline" onClick={(e) => { e.stopPropagation(); setEditSaldo(f.c) }}>Editar saldo inicial</button>
                      <span className="text-sm font-semibold tabular-nums">
                        <span className={f.saldoUYU > 0.01 ? 'text-red-700' : f.saldoUYU < -0.01 ? 'text-green-700' : 'text-oliva-500'}>Saldo {money(f.saldoUYU)}</span>
                        {Math.abs(f.saldoUSD) > 0.01 && <span className={`ml-2 ${f.saldoUSD > 0.01 ? 'text-red-700' : 'text-green-700'}`}>· {money(f.saldoUSD, 'USD')}</span>}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs uppercase tracking-wide text-oliva-600 border-b border-oliva-100">
                            <th className="py-2 px-3">Fecha</th>
                            <th className="py-2 px-3">Detalle</th>
                            <th className="py-2 px-3 text-right">Debe</th>
                            <th className="py-2 px-3 text-right">Haber</th>
                            <th className="py-2 px-3 text-right">Saldo</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            let runUYU = 0, runUSD = 0
                            return ledger.map((l, i) => {
                              const esUSD = l.moneda === 'USD'
                              if (esUSD) runUSD += l.debe - l.haber; else runUYU += l.debe - l.haber
                              const editable = l.tipo === 'pago' && !!l.pago
                              const verVenta = l.tipo === 'venta' && !!l.ventaId && !!onVerVenta
                              const clickable = editable || verVenta
                              return (
                                <tr
                                  key={i}
                                  className={`border-b border-oliva-100/70 last:border-0 ${clickable ? 'cursor-pointer hover:bg-oliva-100/60' : ''}`}
                                  onClick={
                                    editable ? (e) => { e.stopPropagation(); setEditarPago(l.pago!) }
                                      : verVenta ? (e) => { e.stopPropagation(); onVerVenta!(l.ventaId!) }
                                        : undefined
                                  }
                                  title={editable ? 'Editar este pago' : verVenta ? 'Ver detalle de la venta' : undefined}
                                >
                                  <td className="py-1.5 px-3 tabular-nums text-oliva-600 whitespace-nowrap">{fFecha(l.fecha)}</td>
                                  <td className="py-1.5 px-3 text-oliva-800">{l.tipo === 'pago' ? '💵 ' : l.tipo === 'inicial' ? '⚖️ ' : '🧾 '}{l.detalle}{esUSD ? ' (USD)' : ''}{editable && <span className="text-oliva-400 ml-1.5 text-xs">✏️</span>}{verVenta && <span className="text-oliva-400 ml-1.5 text-xs">›</span>}</td>
                                  <td className="py-1.5 px-3 text-right tabular-nums text-oliva-700">{l.debe > 0 ? money(l.debe, esUSD ? 'USD' : 'UYU') : ''}</td>
                                  <td className="py-1.5 px-3 text-right tabular-nums text-green-700">{l.haber > 0 ? money(l.haber, esUSD ? 'USD' : 'UYU') : ''}</td>
                                  <td className="py-1.5 px-3 text-right tabular-nums font-medium text-oliva-900">{money(esUSD ? runUSD : runUYU, esUSD ? 'USD' : 'UYU')}</td>
                                </tr>
                              )
                            })
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </td>
                </tr>
                ) : null,
                ]
              })}
            </tbody>
          </table>
        </div>
      )}

      <SaldoInicialDialog cliente={editSaldo} onCerrar={() => setEditSaldo(null)} onOk={() => { setEditSaldo(null); cargar() }} />
      <RegistrarPagoDialog cliente={pagarCliente} onCerrar={() => setPagarCliente(null)} onOk={() => { setPagarCliente(null); cargar() }} />
      <EditarPagoDialog pago={editarPago} onCerrar={() => setEditarPago(null)} onOk={() => { setEditarPago(null); cargar() }} />

      {enviarA && (
        <Dialog abierto={true} onCerrar={() => setEnviarA(null)} titulo={`Enviar a ${enviarA.c.nombre}`} ancho="sm">
          <div className="space-y-3">
            <p className="text-xs text-oliva-600">Se abre WhatsApp con el mensaje ya armado para revisar antes de enviar.</p>
            <button
              className="w-full text-left px-3 py-3 rounded-md border border-oliva-200 hover:bg-oliva-50"
              onClick={() => { recordar(enviarA.c, enviarA.saldoUYU, enviarA.saldoUSD); setEnviarA(null) }}
            >
              <div className="font-medium text-oliva-900">💰 Recordatorio de pago</div>
              <div className="text-xs text-oliva-600 mt-0.5">Saldo pendiente + tus datos de transferencia + pedido de coordinar el pago.</div>
            </button>
            <button
              className="w-full text-left px-3 py-3 rounded-md border border-oliva-200 hover:bg-oliva-50"
              onClick={() => { estadoCuenta(enviarA.c, enviarA.saldoUYU, enviarA.saldoUSD); setEnviarA(null) }}
            >
              <div className="font-medium text-oliva-900">📄 Compartir estado de cuenta</div>
              <div className="text-xs text-oliva-600 mt-0.5">Historial de ventas y pagos con fechas e importes, y el saldo final.</div>
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

// Editar el saldo inicial (deuda a una fecha de corte) de un cliente de cuenta corriente.
// Registrar un pago a cuenta directamente desde Cuentas corrientes (p.ej. pago en efectivo,
// o por adelantado). Si el pago entra por banco, conviene conciliarlo luego contra este pago
// (para no duplicar el ingreso).
function RegistrarPagoDialog({ cliente, onCerrar, onOk }: { cliente: Cliente | null; onCerrar: () => void; onOk: () => void }) {
  const { perfil } = useAuth()
  const [fecha, setFecha] = useState('')
  const [monto, setMonto] = useState('')
  const [moneda, setMoneda] = useState<'UYU' | 'USD'>('UYU')
  const [medio, setMedio] = useState('transferencia')
  const [nota, setNota] = useState('')
  const [socios, setSocios] = useState<{ id: string; nombre: string }[]>([])
  const [socioAdel, setSocioAdel] = useState('')
  const [origenAdel, setOrigenAdel] = useState<'aceite_efectivo' | 'otras_ventas_efectivo'>('aceite_efectivo')
  const [cuentas, setCuentas] = useState<{ id: number; nombre: string; moneda: string }[]>([])
  const [cuentaId, setCuentaId] = useState<string>('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!cliente) return
    setFecha(new Date().toISOString().slice(0, 10)); setMonto(''); setMoneda('UYU'); setMedio('transferencia'); setNota('')
    setOrigenAdel('aceite_efectivo'); setSocioAdel(perfil?.id ?? ''); setError(null)
    supabase.from('perfiles').select('id,nombre').eq('activo', true).neq('rol', 'campo').order('nombre').then(({ data }) => setSocios((data as { id: string; nombre: string }[]) ?? []))
    supabase.from('cuentas_bancarias').select('id,nombre,moneda').eq('activo', true).order('id').then(({ data }) => {
      const arr = (data as { id: number; nombre: string; moneda: string }[]) ?? []
      setCuentas(arr)
      const def = perfil?.cuenta_default_id ? String(perfil.cuenta_default_id) : (arr[0] ? String(arr[0].id) : '')
      setCuentaId(def)
    })
  }, [cliente])

  // Cuentas de la moneda elegida (la plata entra a una cuenta de esa moneda).
  const cuentasMoneda = cuentas.filter((c) => c.moneda === moneda)
  // 'especie' = pago sin dinero (p.ej. el cliente cubrió un gasto de la empresa): no toca cuenta ni efectivo.
  const sinDinero = medio === 'efectivo' || medio === 'especie'
  useEffect(() => {
    if (sinDinero) return
    if (!cuentasMoneda.some((c) => String(c.id) === cuentaId)) setCuentaId(cuentasMoneda[0] ? String(cuentasMoneda[0].id) : '')
  }, [moneda, medio])

  async function guardar() {
    if (!cliente || !perfil) return
    const m = Number(monto)
    if (!(m > 0)) { setError('El monto debe ser mayor a cero.'); return }
    if (medio === 'efectivo' && !socioAdel) { setError('Elegí quién recibió el efectivo.'); return }
    setGuardando(true); setError(null)
    // 1) Pago a cuenta (baja el saldo, cuenta como ingreso)
    const { data: pagoRow, error: e } = await supabase.from('pagos').insert({
      cliente_id: cliente.id, fecha, monto: m, moneda, medio_pago: medio,
      cuenta_id: sinDinero ? null : (cuentaId ? Number(cuentaId) : null),
      nota: nota.trim() || null, socio_id: perfil.id, actualizado_en: new Date().toISOString(),
    }).select('id').single()
    if (e || !pagoRow) { setGuardando(false); setError(e?.message ?? 'No se pudo guardar'); return }
    // 2) Si fue en efectivo: el socio que lo recibió lo lleva como adelanto a su sueldo.
    //    Se vincula con pago_id para que editar/borrar el pago ajuste el adelanto.
    if (medio === 'efectivo') {
      const { error: e2 } = await supabase.from('gastos').insert({
        fecha, socio_id: socioAdel, categoria: origenAdel, monto: m, moneda,
        descripcion: `Pago a cuenta · ${cliente.nombre} (cobro efectivo)${nota.trim() ? ` — ${nota.trim()}` : ''}`,
        metodo_pago: 'efectivo', reembolsable: false, reembolsado: false, es_adelanto: true,
        pago_id: pagoRow.id, actualizado_en: new Date().toISOString(),
      })
      if (e2) { setGuardando(false); setError('Pago guardado, pero falló el adelanto: ' + e2.message); return }
    }
    setGuardando(false)
    onOk()
  }

  if (!cliente) return null
  return (
    <Dialog abierto={cliente !== null} onCerrar={onCerrar} titulo={`Registrar pago · ${cliente.nombre}`} ancho="sm">
      <div className="space-y-4">
        <p className="text-xs text-oliva-600">
          Registra un pago a cuenta del cliente (le baja el saldo y cuenta como ingreso). Si el pago entró por el banco, después concilialo contra este pago para no duplicarlo.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Fecha</label>
            <input type="date" className="input" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </div>
          <div>
            <label className="label">Monto</label>
            <input type="number" className="input tabular-nums" min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
          </div>
          <div>
            <label className="label">Moneda</label>
            <select className="input" value={moneda} onChange={(e) => setMoneda(e.target.value as 'UYU' | 'USD')}>
              <option value="UYU">UYU</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div>
            <label className="label">Medio</label>
            <select className="input" value={medio} onChange={(e) => setMedio(e.target.value)}>
              <option value="transferencia">Transferencia</option>
              <option value="efectivo">Efectivo</option>
              <option value="especie">Especie (sin dinero)</option>
              <option value="otro">Otro</option>
            </select>
          </div>
          {!sinDinero && (
            <div className="col-span-2">
              <label className="label">Cuenta que recibe</label>
              <select className="input" value={cuentaId} onChange={(e) => setCuentaId(e.target.value)}>
                {cuentasMoneda.length === 0 && <option value="">(sin cuenta en {moneda})</option>}
                {cuentasMoneda.map((c) => <option key={c.id} value={String(c.id)}>{c.nombre}</option>)}
              </select>
            </div>
          )}
          <div className="col-span-2">
            <label className="label">Nota (opcional)</label>
            <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder={medio === 'especie' ? 'p.ej. cubrió gasto portera 12/10' : 'Pago a cuenta'} />
          </div>
        </div>

        {medio === 'especie' && (
          <div className="rounded-lg border border-oliva-200 bg-oliva-50 p-3">
            <p className="text-xs text-oliva-700">
              Pago <b>en especie</b> (sin dinero): el cliente saldó parte de su deuda cubriendo algo a nombre de la empresa (p.ej. un gasto). <b>Baja el saldo</b> y cuenta como cobro, pero <b>no</b> toca ninguna cuenta ni efectivo y no entra en la conciliación bancaria. El gasto que haya cubierto, cargalo aparte como gasto normal de la empresa.
            </p>
          </div>
        )}

        {medio === 'efectivo' && (
          <div className="rounded-lg border border-aceite-500/30 bg-aceite-500/5 p-3 space-y-3">
            <p className="text-xs text-oliva-700">
              Al ser en <b>efectivo</b>, ese dinero se carga como <b>adelanto</b> del socio que lo recibió (se descuenta de su sueldo).
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">¿Quién lo recibió?</label>
                <select className="input" value={socioAdel} onChange={(e) => setSocioAdel(e.target.value)}>
                  {socios.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Origen</label>
                <select className="input" value={origenAdel} onChange={(e) => setOrigenAdel(e.target.value as 'aceite_efectivo' | 'otras_ventas_efectivo')}>
                  <option value="aceite_efectivo">Aceite</option>
                  <option value="otras_ventas_efectivo">Otras ventas</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : (medio === 'efectivo' ? 'Registrar pago + adelanto' : 'Registrar pago')}</button>
        </div>
      </div>
    </Dialog>
  )
}

// Editar o borrar un pago a cuenta ya registrado (p.ej. corregir un monto mal cargado).
// Avisos: si el pago fue en EFECTIVO se creo un adelanto al socio que lo recibio, y ese
// adelanto NO se ajusta solo (hay que corregirlo a mano en Finanzas). Si estaba conciliado
// con un movimiento bancario, al borrarlo el movimiento vuelve a quedar sin conciliar
// (el FK conciliado_pago_id es ON DELETE SET NULL).
function EditarPagoDialog({ pago, onCerrar, onOk }: { pago: Pago | null; onCerrar: () => void; onOk: () => void }) {
  const [fecha, setFecha] = useState('')
  const [monto, setMonto] = useState('')
  const [moneda, setMoneda] = useState<'UYU' | 'USD'>('UYU')
  const [medio, setMedio] = useState('transferencia')
  const [nota, setNota] = useState('')
  const [cuentas, setCuentas] = useState<{ id: number; nombre: string; moneda: string }[]>([])
  const [cuentaId, setCuentaId] = useState<string>('')
  const [conciliado, setConciliado] = useState(false)
  const [adelantoId, setAdelantoId] = useState<number | null>(null)
  const [confirmarBorrar, setConfirmarBorrar] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [borrando, setBorrando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!pago) return
    setFecha(pago.fecha); setMonto(String(Number(pago.monto))); setMoneda((pago.moneda as 'UYU' | 'USD') ?? 'UYU')
    setMedio(pago.medio_pago ?? 'transferencia'); setNota(pago.nota ?? '')
    setCuentaId(pago.cuenta_id != null ? String(pago.cuenta_id) : '')
    setConfirmarBorrar(false); setError(null); setAdelantoId(null)
    supabase.from('cuentas_bancarias').select('id,nombre,moneda').eq('activo', true).order('id')
      .then(({ data }) => setCuentas((data as { id: number; nombre: string; moneda: string }[]) ?? []))
    supabase.from('movimientos_bancarios').select('id').eq('conciliado_pago_id', pago.id).limit(1)
      .then(({ data }) => setConciliado(((data as unknown[]) ?? []).length > 0))
    // Adelanto vinculado (si el cobro fue en efectivo): se ajusta/borra junto con el pago.
    supabase.from('gastos').select('id').eq('pago_id', pago.id).eq('es_adelanto', true).limit(1)
      .then(({ data }) => setAdelantoId((data as { id: number }[] | null)?.[0]?.id ?? null))
  }, [pago])

  const cuentasMoneda = cuentas.filter((c) => c.moneda === moneda)
  const sinDinero = medio === 'efectivo' || medio === 'especie'
  const eraEfectivo = pago?.medio_pago === 'efectivo'
  const hayAdelanto = adelantoId != null

  async function guardar() {
    if (!pago) return
    const m = Number(monto)
    if (!(m > 0)) { setError('El monto debe ser mayor a cero.'); return }
    setGuardando(true); setError(null)
    const { error: e } = await supabase.from('pagos').update({
      fecha, monto: m, moneda, medio_pago: medio,
      cuenta_id: sinDinero ? null : (cuentaId ? Number(cuentaId) : null),
      nota: nota.trim() || null, actualizado_en: new Date().toISOString(),
    }).eq('id', pago.id)
    if (e) { setGuardando(false); setError(e.message); return }
    // Mantener en sincronía el adelanto vinculado (cobro en efectivo):
    //  - sigue en efectivo -> ajustar su monto/fecha/moneda;
    //  - ya no es efectivo -> el adelanto deja de corresponder, se borra.
    if (hayAdelanto) {
      const { error: eA } = medio === 'efectivo'
        ? await supabase.from('gastos').update({ monto: m, moneda, fecha, actualizado_en: new Date().toISOString() }).eq('id', adelantoId!)
        : await supabase.from('gastos').delete().eq('id', adelantoId!)
      if (eA) { setGuardando(false); setError('Pago actualizado, pero falló ajustar el adelanto: ' + eA.message); return }
    }
    setGuardando(false)
    onOk()
  }

  async function borrar() {
    if (!pago) return
    setBorrando(true); setError(null)
    const { error: e } = await supabase.from('pagos').delete().eq('id', pago.id)
    if (e) { setBorrando(false); setError(e.message); return }
    setBorrando(false)
    onOk()
  }

  if (!pago) return null
  return (
    <Dialog abierto={pago !== null} onCerrar={onCerrar} titulo="Editar pago a cuenta" ancho="sm">
      <div className="space-y-4">
        <p className="text-xs text-oliva-600">Corregí los datos de este pago. Le vuelve a calcular el saldo del cliente.</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Fecha</label>
            <input type="date" className="input" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </div>
          <div>
            <label className="label">Monto</label>
            <input type="number" className="input tabular-nums" min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
          </div>
          <div>
            <label className="label">Moneda</label>
            <select className="input" value={moneda} onChange={(e) => setMoneda(e.target.value as 'UYU' | 'USD')}>
              <option value="UYU">UYU</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div>
            <label className="label">Medio</label>
            <select className="input" value={medio} onChange={(e) => setMedio(e.target.value)}>
              <option value="transferencia">Transferencia</option>
              <option value="efectivo">Efectivo</option>
              <option value="especie">Especie (sin dinero)</option>
              <option value="otro">Otro</option>
            </select>
          </div>
          {!sinDinero && (
            <div className="col-span-2">
              <label className="label">Cuenta que recibe</label>
              <select className="input" value={cuentaId} onChange={(e) => setCuentaId(e.target.value)}>
                {cuentasMoneda.length === 0 && <option value="">(sin cuenta en {moneda})</option>}
                {cuentasMoneda.map((c) => <option key={c.id} value={String(c.id)}>{c.nombre}</option>)}
              </select>
            </div>
          )}
          <div className="col-span-2">
            <label className="label">Nota (opcional)</label>
            <input className="input" value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Pago a cuenta" />
          </div>
        </div>

        {hayAdelanto && (
          <div className="rounded-lg border border-aceite-500/30 bg-aceite-500/5 p-3 text-xs text-oliva-700">
            Este pago fue en <b>efectivo</b> y tiene un <b>adelanto</b> vinculado al socio que recibió la plata.
            {medio === 'efectivo'
              ? <> Al guardar, el adelanto se <b>ajusta solo</b> a este monto; si borrás el pago, el adelanto se <b>borra solo</b>.</>
              : <> Como cambiaste el medio a <b>{medio}</b>, al guardar el adelanto se <b>elimina</b> (ya no corresponde).</>}
          </div>
        )}
        {eraEfectivo && !hayAdelanto && (
          <div className="rounded-lg border border-aceite-500/30 bg-aceite-500/5 p-3 text-xs text-oliva-700">
            Este pago fue en <b>efectivo</b>. No encontré un adelanto vinculado (es un pago viejo, previo a la vinculación automática): si cambiás el monto o lo borrás, ajustá el adelanto a mano en <b>Finanzas → Gastos</b>.
          </div>
        )}
        {!eraEfectivo && medio === 'efectivo' && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
            Cambiaste el medio a <b>efectivo</b>: el adelanto del socio <b>no se crea</b> al editar. Si corresponde, registrá el cobro en efectivo desde <b>+ Pago</b> para que genere el adelanto.
          </div>
        )}
        {conciliado && (
          <div className="rounded-lg border border-oliva-200 bg-oliva-50 p-3 text-xs text-oliva-700">
            Está <b>conciliado</b> con un movimiento bancario. Si lo borrás, ese movimiento vuelve a quedar <b>sin conciliar</b>. Si cambiás el monto, revisá que siga coincidiendo con el movimiento.
          </div>
        )}
        {error && <div className="text-sm text-red-700">{error}</div>}

        <div className="flex items-center justify-between gap-2 pt-1">
          {confirmarBorrar ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-red-700">¿Borrar este pago?</span>
              <button className="text-xs rounded-md bg-red-600 hover:bg-red-700 text-white px-2 py-1" onClick={borrar} disabled={borrando}>{borrando ? 'Borrando…' : 'Sí, borrar'}</button>
              <button className="text-xs text-oliva-600 underline" onClick={() => setConfirmarBorrar(false)}>No</button>
            </div>
          ) : (
            <button className="text-xs text-red-700 underline" onClick={() => setConfirmarBorrar(true)}>Borrar pago</button>
          )}
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
            <button className="btn-primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

function SaldoInicialDialog({ cliente, onCerrar, onOk }: { cliente: Cliente | null; onCerrar: () => void; onOk: () => void }) {
  const [monto, setMonto] = useState('')
  const [montoUsd, setMontoUsd] = useState('')
  const [fecha, setFecha] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!cliente) return
    setMonto(String(Number(cliente.saldo_inicial ?? 0)))
    setMontoUsd(String(Number(cliente.saldo_inicial_usd ?? 0)))
    setFecha(cliente.saldo_inicial_fecha ?? new Date().toISOString().slice(0, 10))
    setError(null)
  }, [cliente])

  async function guardar() {
    if (!cliente) return
    setGuardando(true); setError(null)
    const { error: e } = await supabase.from('clientes').update({
      saldo_inicial: Number(monto) || 0,
      saldo_inicial_usd: Number(montoUsd) || 0,
      saldo_inicial_fecha: fecha || null,
    }).eq('id', cliente.id)
    setGuardando(false)
    if (e) { setError(e.message); return }
    onOk()
  }

  if (!cliente) return null
  return (
    <Dialog abierto={cliente !== null} onCerrar={onCerrar} titulo={`Saldo inicial · ${cliente.nombre}`} ancho="sm">
      <div className="space-y-4">
        <p className="text-xs text-oliva-600">
          Lo que el cliente <b>debe a la fecha de corte</b> (resume todo lo anterior). Desde esa fecha en adelante, el saldo se ajusta con las ventas y los pagos a cuenta. Positivo = debe; negativo = tiene saldo a favor. Cargá lo que deba en cada moneda.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Saldo inicial (pesos)</label>
            <input type="number" className="input tabular-nums" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
          </div>
          <div>
            <label className="label">Saldo inicial (USD)</label>
            <input type="number" className="input tabular-nums" step="0.01" value={montoUsd} onChange={(e) => setMontoUsd(e.target.value)} />
          </div>
          <div className="col-span-2">
            <label className="label">Fecha de corte</label>
            <input type="date" className="input" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </div>
        </div>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </div>
    </Dialog>
  )
}

function Kpi({ titulo, valor, tono }: { titulo: string; valor: string; tono?: 'aceite' | 'rojo' | 'verde' }) {
  const cls = tono === 'aceite' ? 'bg-aceite-500/5 border-aceite-500/30' :
              tono === 'rojo' ? 'text-red-700' :
              tono === 'verde' ? 'text-green-800' : ''
  return (
    <div className={`card p-3 ${tono === 'aceite' ? 'bg-aceite-500/5 border-aceite-500/30' : ''}`}>
      <div className="text-[11px] uppercase tracking-wide text-oliva-600">{titulo}</div>
      <div className={`text-lg font-semibold tabular-nums mt-1 ${cls}`}>{valor}</div>
    </div>
  )
}

// ============================================================
// Carga de movimientos (parseo BROU)
// ============================================================
function CargarMovimientosDialog({
  abierto, cuenta, onCerrar, onOk,
}: {
  abierto: boolean
  cuenta: Cuenta | null
  onCerrar: () => void
  onOk: () => void
}) {
  const [modo, setModo] = useState<'excel' | 'texto'>('excel')
  const [texto, setTexto] = useState('')
  const [preview, setPreview] = useState<ResultadoParseo | null>(null)
  const [importando, setImportando] = useState(false)
  const [analizando, setAnalizando] = useState(false)
  const [archivoNombre, setArchivoNombre] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!abierto) { setModo('excel'); setTexto(''); setPreview(null); setError(null); setArchivoNombre(null) }
  }, [abierto])

  function analizar() {
    setPreview(parsearExtractoBROU(texto))
    setError(null)
  }

  async function analizarArchivo(file: File) {
    setAnalizando(true); setError(null); setPreview(null); setArchivoNombre(file.name)
    try {
      const buf = await file.arrayBuffer()
      const res = await parsearExcelBanco(buf)
      setPreview(res)
    } catch (e) {
      setError(`No se pudo leer el archivo: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setAnalizando(false)
    }
  }

  async function importar() {
    if (!cuenta || !preview) return
    setImportando(true); setError(null)
    const { data: { user } } = await supabase.auth.getUser()
    const rows = preview.movimientos.map((m) => ({
      cuenta_id: cuenta.id,
      fecha: m.fecha,
      descripcion: m.descripcion || null,
      numero_doc: m.numero_doc,
      asunto: m.asunto,
      dependencia: m.dependencia,
      debito: m.debito,
      credito: m.credito,
      hash_unico: m.hash_unico,
      importado_por: user?.id ?? null,
    }))
    // Upsert por unique(cuenta_id, hash_unico)
    const { error } = await supabase.from('movimientos_bancarios')
      .upsert(rows, { onConflict: 'cuenta_id,hash_unico', ignoreDuplicates: true })
    setImportando(false)
    if (error) { setError(error.message); return }
    onOk()
  }

  return (
    <Dialog abierto={abierto} onCerrar={onCerrar} titulo={`Cargar movimientos · ${cuenta?.nombre ?? ''}`} ancho="lg" cerrarAlClicAfuera={false}>
      <div className="space-y-4">
        <div className="flex gap-1 rounded-lg bg-oliva-100 p-1 w-fit">
          {([['excel', '📄 Subir Excel'], ['texto', '📋 Pegar texto']] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => { setModo(v); setPreview(null); setError(null) }}
              className={`text-xs font-semibold rounded-md px-3 py-1.5 transition ${modo === v ? 'bg-oliva-800 text-oliva-50 shadow-sm' : 'text-oliva-600 hover:bg-oliva-200/70'}`}
            >
              {label}
            </button>
          ))}
        </div>

        {modo === 'excel' ? (
          <div className="space-y-2">
            <p className="text-xs text-oliva-600">
              Subí el extracto exportado del homebanking en Excel (.xlsx o .xls). Detecta las columnas automáticamente (Fecha, Débito/Crédito o Importe). Al importar no se duplican los que ya estén cargados, y después podés usar <b>Conciliar automático</b> para contrastarlos con ingresos y egresos.
            </p>
            {/* Input de archivo NATIVO y visible, sin indirecciones (sin label/boton
                oculto ni ref) ni filtro accept: es lo mas compatible en todo navegador
                y PWA. El parser valida el contenido y reporta si el formato no sirve. */}
            <div className="card border-dashed border-2 border-oliva-200 bg-oliva-50/40 p-4 flex flex-col items-center gap-2 text-center">
              <span className="text-2xl">📄</span>
              <span className="text-sm font-medium text-oliva-800">{archivoNombre ?? 'Elegí tu extracto en Excel'}</span>
              <input
                type="file"
                disabled={analizando}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) analizarArchivo(f); e.target.value = '' }}
                className="block w-full max-w-xs text-xs text-oliva-700 cursor-pointer file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-oliva-800 file:px-3 file:py-1.5 file:font-semibold file:text-oliva-50"
              />
              <span className="text-[11px] text-oliva-500">{analizando ? 'Analizando…' : 'Archivos .xlsx o .xls del homebanking'}</span>
            </div>
          </div>
        ) : (
          <>
            <p className="text-xs text-oliva-600">
              Pegá el texto del extracto BROU (podés copiar desde el PDF o desde el Excel exportado). El parser detecta las líneas por fecha DD/MM/YYYY y extrae los montos automáticamente. Al importar no se duplican los que ya estén cargados.
            </p>
            <div>
              <label className="label">Texto del extracto</label>
              <textarea
                className="input font-mono text-xs min-h-[220px]"
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                placeholder="Copiá y pegá acá el detalle de movimientos del extracto BROU"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={analizar} disabled={!texto.trim()}>Analizar</button>
            </div>
          </>
        )}

        {preview && (
          <div className="rounded-xl border border-oliva-100 p-3 bg-oliva-50/60 space-y-2">
            <div className="text-sm text-oliva-800">
              <b>{preview.movimientos.length}</b> movimientos detectados
              {preview.errores.length > 0 && ` · ${preview.errores.length} líneas con problemas`}
            </div>
            {preview.movimientos.length > 0 && (
              <div className="max-h-56 overflow-y-auto rounded border border-oliva-100 bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-oliva-600 border-b border-oliva-100 bg-oliva-50">
                      <th className="py-1 px-2">Fecha</th>
                      <th className="py-1 px-2">Descripción</th>
                      <th className="py-1 px-2 text-right">Débito</th>
                      <th className="py-1 px-2 text-right">Crédito</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.movimientos.slice(0, 60).map((m, i) => (
                      <tr key={i} className="border-b border-oliva-100/70 last:border-0">
                        <td className="py-1 px-2 tabular-nums">{fFecha(m.fecha)}</td>
                        <td className="py-1 px-2">{m.descripcion} {m.asunto ? `· ${m.asunto}` : ''}</td>
                        <td className="py-1 px-2 text-right tabular-nums text-red-700">{m.debito > 0 ? money(m.debito) : ''}</td>
                        <td className="py-1 px-2 text-right tabular-nums text-green-700">{m.credito > 0 ? money(m.credito) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {preview.errores.length > 0 && (
              <details className="text-xs text-oliva-700">
                <summary>Ver líneas con problemas ({preview.errores.length})</summary>
                <ul className="list-disc pl-5 mt-1">
                  {preview.errores.slice(0, 20).map((e, i) => <li key={i}>{e}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}

        {error && <div className="text-sm text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button className="btn-secondary" onClick={onCerrar}>Cerrar</button>
          <button className="btn-primary" onClick={importar} disabled={!preview || preview.movimientos.length === 0 || importando}>
            {importando ? 'Importando…' : `Importar ${preview?.movimientos.length ?? 0} movimientos`}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
