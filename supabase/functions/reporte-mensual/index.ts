// Reporte mensual: ventas (criterio CAJA, igual que la app) + gastos + jornales de Emiliano.
// POST/GET /functions/v1/reporte-mensual?year=2026&month=8&to=rodrigoleaniz48@gmail.com
// Sin params: reporta el mes anterior al actual (rango [primer día del mes prev, primer día del mes actual)).
// Envía HTML + PDF adjunto por Resend a los destinatarios en REPORTE_MAIL_TO (CSV).
// Requiere secrets: RESEND_API_KEY, REPORTE_MAIL_TO (opcional, default rodrigoleaniz48+harriasrl).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from 'https://esm.sh/pdf-lib@1.17.1'
import ExcelJS from 'https://esm.sh/exceljs@4.4.0'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']

function money(n: number, moneda: 'UYU' | 'USD' = 'UYU'): string {
  const s = new Intl.NumberFormat('es-UY', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(Math.round(n))
  return moneda === 'USD' ? `U$S ${s}` : `$ ${s}`
}

function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const url = new URL(req.url)
    const RESEND_KEY = Deno.env.get('RESEND_API_KEY')
    if (!RESEND_KEY) return json({ error: 'RESEND_API_KEY no configurada' }, 500)

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
    const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const supa = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

    // Rango: default = mes anterior al actual (en UY, UTC-3)
    const now = new Date()
    const y0 = Number(url.searchParams.get('year')) || (now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear())
    const m0 = Number(url.searchParams.get('month')) || (now.getUTCMonth() === 0 ? 12 : now.getUTCMonth()) // 1..12
    const desdeStr = `${y0}-${String(m0).padStart(2, '0')}-01`
    const hastaStr = m0 === 12
      ? `${y0 + 1}-01-01`
      : `${y0}-${String(m0 + 1).padStart(2, '0')}-01`
    const nombreMes = `${MESES[m0 - 1]} ${y0}`

    // Perfiles (para nombres)
    const { data: perfilesRaw } = await supa.from('perfiles').select('id,nombre,rol')
    const perfiles = perfilesRaw ?? []
    const nombrePorId = new Map(perfiles.map((p) => [p.id, p.nombre]))
    const emiliano = perfiles.find((p) => (p.nombre ?? '').toLowerCase().includes('emiliano'))

    // === CUENTAS BANCARIAS ===
    const { data: cuentasRaw } = await supa.from('cuentas_bancarias').select('id,nombre,moneda,activo').eq('activo', true).order('id')
    const cuentas = (cuentasRaw ?? []) as Array<{ id: number; nombre: string; moneda: 'UYU' | 'USD' }>

    // === CLIENTES DE CUENTA CORRIENTE (distribuidores/mayoristas) ===
    // Criterio caja: su ingreso NO cuenta por la venta, sino por el PAGO a cuenta (mas abajo).
    const { data: ccRaw } = await supa.from('clientes').select('id,socio_asignado').in('tipo', ['distribuidor', 'mayorista'])
    const ccClientes = (ccRaw ?? []) as Array<{ id: number; socio_asignado: string | null }>
    const ccIds = new Set(ccClientes.map((c) => c.id))
    const socioDeCC = new Map(ccClientes.map((c) => [c.id, c.socio_asignado]))

    // Fraccion de IVA de cada cliente CC (IVA / total de TODAS sus ventas): sirve para netear el
    // IVA incluido en sus pagos. Los que no facturan (fraccion 0) -> el pago entero es ingreso.
    const fracIvaCC = new Map<number, number>()
    if (ccIds.size > 0) {
      const { data: vccAll } = await supa.from('ventas').select('cliente_id,total,iva')
        .in('cliente_id', [...ccIds]).neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false)
      const agg = new Map<number, { iva: number; total: number }>()
      for (const v of (vccAll ?? []) as Array<{ cliente_id: number; total: number; iva: number }>) {
        const a = agg.get(v.cliente_id) ?? { iva: 0, total: 0 }
        a.iva += Number(v.iva ?? 0); a.total += Number(v.total ?? 0); agg.set(v.cliente_id, a)
      }
      for (const [id, a] of agg) fracIvaCC.set(id, a.total > 0 ? a.iva / a.total : 0)
    }

    // === VENTAS — CRITERIO CAJA (cobradas en el mes) ===
    // Mismo criterio que el Dashboard y el Estado de resultados de la app:
    //  - por `fecha_cobro` (mes del cobro real), NO por fecha de venta
    //  - excluye canceladas, promociones y ventas "a confirmar" (potenciales)
    //  - monto NETO de IVA (el IVA solo existe en ventas con factura y no es ingreso: va a DGI)
    //  - clientes de cuenta corriente: se cuentan por el PAGO, no por la venta
    // En `ventas`, `total` e `iva` estan SIEMPRE en pesos; `moneda=USD` indica cobro original en
    // dolares (con `cotizacion`). Pesos y dolares se muestran por separado (sin convertir).
    const { data: ventasRaw } = await supa
      .from('ventas')
      .select('id,fecha_cobro,socio_id,total,iva,moneda,cotizacion,cliente_id,cuenta_id')
      .gte('fecha_cobro', desdeStr).lt('fecha_cobro', hastaStr)
      .neq('estado', 'cancelado').eq('promocion_comercial', false).eq('a_confirmar', false)
    const ventas = ((ventasRaw ?? []) as Array<{ id: number; fecha_cobro: string | null; socio_id: string | null; total: number; iva: number | null; moneda: string | null; cotizacion: number | null; cliente_id: number | null; cuenta_id: number | null }>).filter((v) => v.fecha_cobro)
    const ventasDirectas = ventas.filter((v) => !(v.cliente_id && ccIds.has(v.cliente_id)))

    // === PAGOS A CUENTA del mes (de clientes de cuenta corriente) ===
    const { data: pagosRaw } = await supa.from('pagos').select('cliente_id,monto,moneda,fecha,cuenta_id')
      .gte('fecha', desdeStr).lt('fecha', hastaStr)
    const pagosCC = ((pagosRaw ?? []) as Array<{ cliente_id: number | null; monto: number; moneda: string; fecha: string; cuenta_id: number | null }>)
      .filter((p) => p.cliente_id && ccIds.has(p.cliente_id))

    const esVentaUSD = (v: { moneda: string | null; cotizacion: number | null }) => (v.moneda ?? 'UYU') === 'USD' && !!v.cotizacion && Number(v.cotizacion) > 0
    const netoUyu = (v: { total: number; iva: number | null }) => Number(v.total) - Number(v.iva ?? 0) // neto de IVA, en pesos
    const netoUsd = (v: { total: number; iva: number | null; cotizacion: number | null }) => netoUyu(v) / Number(v.cotizacion)
    const brutoUsd = (v: { total: number; cotizacion: number | null }) => Number(v.total) / Number(v.cotizacion) // bruto en USD (para conciliacion)

    // Totales por moneda (NETO) + por socio. Los pagos de CC se atribuyen al socio asignado del cliente.
    let totalUYU = 0, totalUSD = 0, ivaCobradoUYU = 0, ivaCobradoUSD = 0
    const porSocio = new Map<string, { nombre: string; uyu: number; usd: number; cantidad: number }>()
    const addSocio = (sid: string | null, uyu: number, usd: number) => {
      const key = sid ?? '—'
      const acc = porSocio.get(key) ?? { nombre: nombrePorId.get(sid ?? '') ?? '—', uyu: 0, usd: 0, cantidad: 0 }
      acc.uyu += uyu; acc.usd += usd; acc.cantidad += 1; porSocio.set(key, acc)
    }
    for (const v of ventasDirectas) {
      if (esVentaUSD(v)) { const n = netoUsd(v); totalUSD += n; ivaCobradoUSD += Number(v.iva ?? 0) / Number(v.cotizacion); addSocio(v.socio_id, 0, n) }
      else { const n = netoUyu(v); totalUYU += n; ivaCobradoUYU += Number(v.iva ?? 0); addSocio(v.socio_id, n, 0) }
    }
    for (const p of pagosCC) {
      const frac = fracIvaCC.get(p.cliente_id!) ?? 0
      const monto = Number(p.monto), iva = monto * frac, neto = monto - iva
      const sid = socioDeCC.get(p.cliente_id!) ?? null
      if (p.moneda === 'USD') { totalUSD += neto; ivaCobradoUSD += iva; addSocio(sid, 0, neto) }
      else { totalUYU += neto; ivaCobradoUYU += iva; addSocio(sid, neto, 0) }
    }
    const cantUYU = ventasDirectas.filter((v) => !esVentaUSD(v)).length + pagosCC.filter((p) => p.moneda !== 'USD').length
    const cantUSD = ventasDirectas.filter((v) => esVentaUSD(v)).length + pagosCC.filter((p) => p.moneda === 'USD').length
    const cantVentas = cantUYU + cantUSD
    const ventasPorSocio = [...porSocio.values()].sort((a, b) => (b.uyu + b.usd * 40) - (a.uyu + a.usd * 40))

    // Promos del mes (solo informativo; no tienen cobro, se cuentan por fecha de venta)
    const { count: promosCount } = await supa.from('ventas').select('id', { count: 'exact', head: true })
      .gte('fecha', desdeStr).lt('fecha', hastaStr).neq('estado', 'cancelado').eq('promocion_comercial', true)
    const promos = promosCount ?? 0

    // === GASTOS ===
    const { data: gastosRaw } = await supa
      .from('gastos')
      .select('id,fecha,socio_id,monto,moneda,categoria,descripcion,reembolsable,reembolsado,es_adelanto,cuenta_id')
      .gte('fecha', desdeStr).lt('fecha', hastaStr)
    const gastos = gastosRaw ?? []
    // Gastos también se separan por moneda para conciliación bancaria.
    const gastoPorSocio = new Map<string, { nombre: string; uyu: number; usd: number; reembUyu: number; reembUsd: number; cantidad: number }>()
    let gastosTotalUYU = 0
    let gastosTotalUSD = 0
    for (const g of gastos) {
      const esUSD = g.moneda === 'USD'
      const monto = Number(g.monto)
      if (esUSD) gastosTotalUSD += monto
      else gastosTotalUYU += monto
      const key = g.socio_id ?? '—'
      const acc = gastoPorSocio.get(key) ?? { nombre: nombrePorId.get(g.socio_id ?? '') ?? '—', uyu: 0, usd: 0, reembUyu: 0, reembUsd: 0, cantidad: 0 }
      if (esUSD) acc.usd += monto; else acc.uyu += monto
      if (g.reembolsable && !g.reembolsado) {
        if (esUSD) acc.reembUsd += monto; else acc.reembUyu += monto
      }
      acc.cantidad += 1
      gastoPorSocio.set(key, acc)
    }
    const gastosPorSocio = [...gastoPorSocio.values()].sort((a, b) => (b.uyu + b.usd * 40) - (a.uyu + a.usd * 40))

    // === INGRESOS MANUALES (no ventas) ===
    const { data: ingresosRaw } = await supa
      .from('ingresos')
      .select('id,fecha,socio_id,monto,moneda,cuenta_id,categoria_id')
      .gte('fecha', desdeStr).lt('fecha', hastaStr)
    const ingresos = ingresosRaw ?? []

    // === MOVIMIENTOS POR CUENTA (para conciliacion bancaria) ===
    // Para cada cuenta empresa, cuanto entro (ventas cobradas + pagos a cuenta + ingresos) y cuanto
    // salio (gastos). Aca la plata que entra es BRUTA (con IVA): es lo que figura en el extracto.
    interface MovCuenta { id: number; nombre: string; moneda: 'UYU' | 'USD'; entradas: number; salidas: number; entOps: number; salOps: number }
    const porCuenta = new Map<number, MovCuenta>()
    for (const c of cuentas) porCuenta.set(c.id, { id: c.id, nombre: c.nombre, moneda: c.moneda, entradas: 0, salidas: 0, entOps: 0, salOps: 0 })
    // Ventas directas cobradas en el mes -> entrada (bruta, en la moneda original)
    for (const v of ventasDirectas) {
      if (!v.cuenta_id) continue
      const acc = porCuenta.get(Number(v.cuenta_id)); if (!acc) continue
      const esUSD = esVentaUSD(v)
      const monto = esUSD ? brutoUsd(v) : Number(v.total)
      if ((esUSD && acc.moneda === 'USD') || (!esUSD && acc.moneda === 'UYU')) {
        acc.entradas += monto; acc.entOps += 1
      }
    }
    // Pagos a cuenta de clientes CC -> entrada (bruta: lo que efectivamente ingreso)
    for (const p of pagosCC) {
      if (!p.cuenta_id) continue
      const acc = porCuenta.get(Number(p.cuenta_id)); if (!acc) continue
      if (p.moneda === acc.moneda) { acc.entradas += Number(p.monto); acc.entOps += 1 }
    }
    // Ingresos manuales -> entrada
    for (const i of ingresos) {
      if (!i.cuenta_id) continue
      const acc = porCuenta.get(Number(i.cuenta_id)); if (!acc) continue
      if (i.moneda === acc.moneda) { acc.entradas += Number(i.monto); acc.entOps += 1 }
    }
    // Gastos -> salida
    for (const g of gastos) {
      if (!g.cuenta_id) continue
      const acc = porCuenta.get(Number(g.cuenta_id)); if (!acc) continue
      if (g.moneda === acc.moneda) { acc.salidas += Number(g.monto); acc.salOps += 1 }
    }
    const movsPorCuenta = [...porCuenta.values()].filter((c) => c.entradas > 0 || c.salidas > 0)
    // Contar movimientos sin cuenta asignada (para alertar)
    const sinCuentaVentas = ventasDirectas.filter((v) => !v.cuenta_id).length + pagosCC.filter((p) => !p.cuenta_id).length
    const sinCuentaGastos = gastos.filter((g) => !g.cuenta_id).length
    const sinCuentaIngresos = ingresos.filter((i) => !i.cuenta_id).length

    // === TAREAS DE EMILIANO ===
    interface Tarea { id: number; titulo: string; estado: string; tipo: string; fecha_creada: string; fecha_iniciada: string | null; fecha_completada: string | null; jornales: number }
    let tareasEmi: Tarea[] = []
    if (emiliano) {
      const { data } = await supa
        .from('tareas')
        .select('id,titulo,estado,tipo,fecha_creada,fecha_iniciada,fecha_completada,jornales')
        .eq('asignado_a', emiliano.id)
      tareasEmi = (data ?? []) as Tarea[]
    }
    // Suma real de jornales: tareas tipo=campo cerradas o registradas en el mes.
    const cerradasEnMes: Tarea[] = []
    const activasEnMes: Tarea[] = []
    let jornalesTotal = 0
    for (const t of tareasEmi) {
      const fc = t.fecha_completada ? t.fecha_completada.slice(0, 10) : null
      const enRango = (d: string) => d >= desdeStr && d < hastaStr
      if (fc && enRango(fc) && t.estado === 'hecha') {
        cerradasEnMes.push(t)
        if (t.tipo === 'campo') jornalesTotal += Number(t.jornales) || 0
      } else if ((t.estado === 'pendiente' || t.estado === 'en_progreso') && (!fc || enRango(fc))) {
        if (t.fecha_creada.slice(0, 10) < hastaStr) activasEnMes.push(t)
      }
    }
    const jornalesAprox = jornalesTotal

    // Comentarios del mes de Emiliano
    let comentariosMes: Array<{ tarea_id: number; contenido: string; creado_en: string }> = []
    if (emiliano) {
      const { data } = await supa
        .from('tarea_comentarios')
        .select('tarea_id,contenido,creado_en')
        .eq('autor_id', emiliano.id)
        .gte('creado_en', desdeStr).lt('creado_en', hastaStr)
        .order('creado_en', { ascending: true })
      comentariosMes = data ?? []
    }
    const comentariosPorTarea = new Map<number, string[]>()
    for (const c of comentariosMes) {
      const arr = comentariosPorTarea.get(c.tarea_id) ?? []
      arr.push(c.contenido)
      comentariosPorTarea.set(c.tarea_id, arr)
    }

    // === HTML ===
    const APP_URL = 'https://rodrigoleaniz48-coder.github.io/sierras-de-aigua/'
    const commonData = {
      nombreMes, desdeStr, hastaStr,
      totalUYU, totalUSD, cantVentas, ventasPorSocio, promos,
      cantUYU, cantUSD,
      gastosTotalUYU, gastosTotalUSD, gastosPorSocio, cantGastos: gastos.length,
      movsPorCuenta, sinCuentaVentas, sinCuentaGastos, sinCuentaIngresos,
      jornalesAprox, cerradasEnMes, activasEnMes, comentariosPorTarea,
    }
    const html = renderHTML({ ...commonData, APP_URL })

    // === PDF adjunto ===
    const pdfBytes = await renderPDF(commonData)
    const pdfBase64 = bytesToBase64(pdfBytes)
    const pdfName = `reporte-${y0}-${String(m0).padStart(2, '0')}.pdf`

    // === Backup Excel adjunto ===
    const xlsxBytes = await generarBackupXlsx(supa)
    const xlsxBase64 = bytesToBase64(xlsxBytes)
    const xlsxName = `backup-sierras-${y0}-${String(m0).padStart(2, '0')}.xlsx`

    // === Envío ===
    const toParam = url.searchParams.get('to')
    // Ojo: mientras no se verifique un dominio propio en Resend, sólo se puede
    // enviar al email dueño de la cuenta (rodrigoleaniz48@gmail.com). Una vez
    // verificado, poner REPORTE_MAIL_TO="rodrigoleaniz48@gmail.com, harriasrl@gmail.com"
    const rawTo = toParam ?? Deno.env.get('REPORTE_MAIL_TO') ?? 'rodrigoleaniz48@gmail.com'
    const to = rawTo.split(',').map((s) => s.trim()).filter(Boolean)
    const subject = `Reporte mensual — ${nombreMes} — Sierras de Aiguá`
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'Sierras de Aiguá <onboarding@resend.dev>',
        to,
        subject,
        html,
        attachments: [
          { filename: pdfName, content: pdfBase64 },
          { filename: xlsxName, content: xlsxBase64 },
        ],
      }),
    })
    const bodyResp = await resp.text()
    if (!resp.ok) return json({ error: 'Resend falló', status: resp.status, detalle: bodyResp }, 500)

    return json({
      ok: true,
      periodo: `${desdeStr} .. ${hastaStr}`,
      enviado_a: to,
      adjuntos: [pdfName, xlsxName],
      subject,
      criterio: 'caja (ventas cobradas en el mes, netas de IVA; cuenta corriente por pago)',
      totales: {
        ventas_uyu: Math.round(totalUYU),
        ventas_usd: Math.round(totalUSD * 100) / 100,
        cant_ventas: cantVentas,
        iva_cobrado_uyu: Math.round(ivaCobradoUYU),
        iva_cobrado_usd: Math.round(ivaCobradoUSD * 100) / 100,
        gastos_uyu: Math.round(gastosTotalUYU),
        gastos_usd: Math.round(gastosTotalUSD * 100) / 100,
        cant_gastos: gastos.length,
        emiliano_jornales_aprox: jornalesAprox,
      },
    })
  } catch (e) {
    return json({ error: 'excepción', mensaje: String((e as Error).message ?? e) }, 500)
  }
})

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

interface RenderData {
  nombreMes: string; desdeStr: string; hastaStr: string
  totalUYU: number; totalUSD: number; cantVentas: number; cantUYU: number; cantUSD: number
  ventasPorSocio: Array<{ nombre: string; uyu: number; usd: number; cantidad: number }>
  promos: number
  gastosTotalUYU: number; gastosTotalUSD: number
  gastosPorSocio: Array<{ nombre: string; uyu: number; usd: number; reembUyu: number; reembUsd: number; cantidad: number }>
  cantGastos: number
  movsPorCuenta: Array<{ id: number; nombre: string; moneda: 'UYU' | 'USD'; entradas: number; salidas: number; entOps: number; salOps: number }>
  sinCuentaVentas: number; sinCuentaGastos: number; sinCuentaIngresos: number
  jornalesAprox: number
  cerradasEnMes: Array<{ id: number; titulo: string; fecha_iniciada: string | null; fecha_completada: string | null; tipo?: string; jornales?: number }>
  activasEnMes: Array<{ id: number; titulo: string; estado: string; fecha_iniciada: string | null }>
  comentariosPorTarea: Map<number, string[]>
  APP_URL: string
}

function renderHTML(d: RenderData): string {
  const filasVentasSocio = d.ventasPorSocio.map((s) => `
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;">${esc(s.nombre)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;">${s.cantidad}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;font-weight:${s.uyu > 0 ? 600 : 400};color:${s.uyu > 0 ? '#1a1a1a' : '#bbb'};">${s.uyu > 0 ? money(s.uyu, 'UYU') : '—'}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;font-weight:${s.usd > 0 ? 600 : 400};color:${s.usd > 0 ? '#1a1a1a' : '#bbb'};">${s.usd > 0 ? money(s.usd, 'USD') : '—'}</td>
    </tr>`).join('')

  const filasGastosSocio = d.gastosPorSocio.map((s) => {
    const reembTxt = s.reembUyu > 0 || s.reembUsd > 0
      ? [s.reembUyu > 0 ? money(s.reembUyu, 'UYU') : '', s.reembUsd > 0 ? money(s.reembUsd, 'USD') : ''].filter(Boolean).join(' + ')
      : '—'
    return `
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;">${esc(s.nombre)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;">${s.cantidad}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:${s.uyu > 0 ? '#1a1a1a' : '#bbb'};">${s.uyu > 0 ? money(s.uyu, 'UYU') : '—'}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:${s.usd > 0 ? '#1a1a1a' : '#bbb'};">${s.usd > 0 ? money(s.usd, 'USD') : '—'}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:${reembTxt !== '—' ? '#b45309' : '#666'};font-size:12px;">${reembTxt}</td>
    </tr>`
  }).join('')

  const filasCerradas = d.cerradasEnMes.map((t) => {
    const tt = t as unknown as { tipo?: string; jornales?: number }
    const j = Number(tt.jornales) || 0
    const dur = t.fecha_iniciada && t.fecha_completada
      ? Math.max(1, Math.ceil((new Date(t.fecha_completada).getTime() - new Date(t.fecha_iniciada).getTime()) / 86400000))
      : null
    const der = tt.tipo === 'campo' && j > 0
      ? `${j} jornal${j === 1 ? '' : 'es'}`
      : (dur ? `${dur} d` : '—')
    const coms = d.comentariosPorTarea.get(t.id) ?? []
    return `
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #eee;">
          <div style="font-weight:600;">${esc(t.titulo)}</div>
          ${coms.length > 0 ? `<div style="font-size:12px;color:#555;margin-top:4px;">${coms.map((c) => `“${esc(c)}”`).join('<br>')}</div>` : ''}
        </td>
        <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#666;font-size:12px;">
          ${t.fecha_completada ? t.fecha_completada.slice(0, 10) : '—'}
        </td>
        <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;font-weight:600;">${der}</td>
      </tr>`
  }).join('')

  const filasActivas = d.activasEnMes.map((t) => `
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;">${esc(t.titulo)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#666;font-size:12px;">${t.estado === 'en_progreso' ? 'en curso' : 'pendiente'}</td>
    </tr>`).join('')

  // KPIs top como tabla (los clientes de mail ignoran flex; tabla es lo más compatible)
  const kpiVentas = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border-collapse:separate;border-spacing:8px;">
      <tr>
        <td style="background:#f5f5f0;border-radius:6px;padding:14px 16px;vertical-align:top;width:50%;">
          <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Total en pesos</div>
          <div style="font-size:20px;font-weight:700;color:#2f3d2a;line-height:1.2;">${money(d.totalUYU, 'UYU')}</div>
          <div style="font-size:12px;color:#666;margin-top:4px;">${d.cantUYU} venta${d.cantUYU === 1 ? '' : 's'} en pesos</div>
        </td>
        <td style="background:#f5f5f0;border-radius:6px;padding:14px 16px;vertical-align:top;width:50%;">
          <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Total en dólares</div>
          <div style="font-size:20px;font-weight:700;color:#2f3d2a;line-height:1.2;">${money(d.totalUSD, 'USD')}</div>
          <div style="font-size:12px;color:#666;margin-top:4px;">${d.cantUSD} venta${d.cantUSD === 1 ? '' : 's'} en U$S</div>
        </td>
      </tr>
      ${d.promos > 0 ? `<tr><td colspan="2" style="padding:8px 4px 0;font-size:12px;color:#666;text-align:right;">${d.promos} promoción${d.promos === 1 ? '' : 'es'} comercial${d.promos === 1 ? '' : 'es'} (no cuentan en totales)</td></tr>` : ''}
    </table>`

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f7f7f5;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1a1a1a;line-height:1.5;">
  <div style="max-width:680px;margin:24px auto;background:#fff;border:1px solid #e5e5e0;border-radius:10px;overflow:hidden;">
    <div style="background:#2f3d2a;color:#fff;padding:22px 28px;">
      <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.75;">Reporte mensual · Sierras de Aiguá</div>
      <h1 style="margin:8px 0 0;font-size:24px;text-transform:capitalize;line-height:1.2;">${esc(d.nombreMes)}</h1>
      <div style="font-size:12px;opacity:0.75;margin-top:4px;">${d.desdeStr} — al ${d.hastaStr}</div>
    </div>

    <div style="padding:28px;">
      <!-- VENTAS -->
      <h2 style="font-size:15px;margin:0 0 4px;color:#2f3d2a;text-transform:uppercase;letter-spacing:1.5px;">Ventas cobradas (caja)</h2>
      <div style="font-size:11px;color:#666;margin-bottom:12px;">Cobradas en el mes (por fecha de cobro), netas de IVA. Los clientes de cuenta corriente se cuentan por su pago. Mismo criterio que la app.</div>
      ${kpiVentas}
      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:28px;">
        <thead><tr style="background:#f5f5f0;">
          <th style="padding:10px 14px;text-align:left;font-weight:600;">Socio</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Vtas.</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Pesos</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Dólares</th>
        </tr></thead>
        <tbody>${filasVentasSocio || '<tr><td colspan="4" style="padding:16px;color:#888;text-align:center;">sin ventas</td></tr>'}</tbody>
      </table>

      <!-- GASTOS -->
      <h2 style="font-size:15px;margin:0 0 12px;color:#2f3d2a;text-transform:uppercase;letter-spacing:1.5px;">Gastos</h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:16px;border-collapse:separate;border-spacing:8px;">
        <tr>
          <td style="background:#f5f5f0;border-radius:6px;padding:14px 16px;vertical-align:top;width:50%;">
            <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Total en pesos</div>
            <div style="font-size:20px;font-weight:700;color:#2f3d2a;line-height:1.2;">${money(d.gastosTotalUYU, 'UYU')}</div>
          </td>
          <td style="background:#f5f5f0;border-radius:6px;padding:14px 16px;vertical-align:top;width:50%;">
            <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Total en dólares</div>
            <div style="font-size:20px;font-weight:700;color:#2f3d2a;line-height:1.2;">${money(d.gastosTotalUSD, 'USD')}</div>
          </td>
        </tr>
        <tr><td colspan="2" style="padding:6px 4px 0;font-size:12px;color:#666;text-align:right;">${d.cantGastos} gasto${d.cantGastos === 1 ? '' : 's'} en total</td></tr>
      </table>
      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:28px;">
        <thead><tr style="background:#f5f5f0;">
          <th style="padding:10px 14px;text-align:left;font-weight:600;">Socio</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Cant.</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Pesos</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Dólares</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;">Pend. reemb.</th>
        </tr></thead>
        <tbody>${filasGastosSocio || '<tr><td colspan="5" style="padding:16px;color:#888;text-align:center;">sin gastos</td></tr>'}</tbody>
      </table>

      <!-- CONCILIACION BANCARIA -->
      <h2 style="font-size:15px;margin:0 0 4px;color:#2f3d2a;text-transform:uppercase;letter-spacing:1.5px;">Movimientos por cuenta bancaria</h2>
      <div style="font-size:11px;color:#666;margin-bottom:12px;">Para cotejar contra el extracto de cada cuenta. Solo cuenta lo que se le asignó cuenta destino/origen.</div>
      ${d.movsPorCuenta.length > 0 ? `
      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:8px;">
        <thead><tr style="background:#f5f5f0;">
          <th style="padding:10px 14px;text-align:left;font-weight:600;">Cuenta</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;color:#166534;">Entradas</th>
          <th style="padding:10px 14px;text-align:right;font-weight:600;color:#991b1b;">Salidas</th>
          <th style="padding:10px 14px;text-align:right;font-weight:700;">Saldo neto</th>
        </tr></thead>
        <tbody>
        ${d.movsPorCuenta.map((c) => {
          const neto = c.entradas - c.salidas
          const netoColor = neto >= 0 ? '#166534' : '#991b1b'
          return `
          <tr>
            <td style="padding:10px 14px;border-bottom:1px solid #eee;">
              <div style="font-weight:600;">${esc(c.nombre)}</div>
              <div style="font-size:11px;color:#666;">${c.entOps} ent · ${c.salOps} sal</div>
            </td>
            <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:${c.entradas > 0 ? '#166534' : '#bbb'};">
              ${c.entradas > 0 ? '+ ' + money(c.entradas, c.moneda) : '—'}
            </td>
            <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:${c.salidas > 0 ? '#991b1b' : '#bbb'};">
              ${c.salidas > 0 ? '− ' + money(c.salidas, c.moneda) : '—'}
            </td>
            <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;font-weight:700;color:${netoColor};">
              ${neto >= 0 ? '+ ' : '− '}${money(Math.abs(neto), c.moneda)}
            </td>
          </tr>`
        }).join('')}
        </tbody>
      </table>` : '<div style="padding:12px;color:#888;text-align:center;font-size:13px;">Ningún movimiento del mes tiene cuenta asignada.</div>'}
      ${(d.sinCuentaVentas + d.sinCuentaGastos + d.sinCuentaIngresos) > 0 ? `
      <div style="background:#fff7ed;border:1px solid #fdba74;border-radius:6px;padding:10px 14px;margin-bottom:28px;font-size:12px;color:#9a3412;">
        ⚠️ Este mes hay <b>${d.sinCuentaVentas + d.sinCuentaGastos + d.sinCuentaIngresos}</b> movimientos sin cuenta asignada
        (${d.sinCuentaVentas} ventas · ${d.sinCuentaGastos} gastos · ${d.sinCuentaIngresos} ingresos). No están sumando en esta tabla.
      </div>` : '<div style="margin-bottom:28px;"></div>'}

      <!-- EMILIANO -->
      <h2 style="font-size:15px;margin:0 0 12px;color:#2f3d2a;text-transform:uppercase;letter-spacing:1.5px;">Emiliano — tareas y jornales</h2>
      <div style="font-size:14px;margin-bottom:16px;background:#f5f5f0;border-radius:6px;padding:14px 16px;">
        <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Jornales del mes</div>
        <div style="font-size:20px;font-weight:700;color:#2f3d2a;line-height:1.2;">${d.jornalesAprox}</div>
        <div style="font-size:12px;color:#666;margin-top:4px;">sumados de tareas de campo cerradas</div>
      </div>
      ${d.cerradasEnMes.length > 0 ? `
        <div style="font-size:12px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Cerradas en el mes</div>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
          <tbody>${filasCerradas}</tbody>
        </table>` : ''}
      ${d.activasEnMes.length > 0 ? `
        <div style="font-size:12px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Aún abiertas</div>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tbody>${filasActivas}</tbody>
        </table>` : ''}
      ${d.cerradasEnMes.length === 0 && d.activasEnMes.length === 0 ? '<div style="color:#888;font-size:14px;">Sin tareas registradas en el mes.</div>' : ''}

      <div style="margin-top:32px;padding-top:20px;border-top:1px solid #eee;text-align:center;">
        <a href="${d.APP_URL}" style="display:inline-block;background:#2f3d2a;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600;">Abrir la app</a>
      </div>
    </div>
    <div style="padding:16px 28px;background:#fafaf7;font-size:11px;color:#888;text-align:center;line-height:1.5;">
      Reporte generado automáticamente. Cada moneda se muestra por separado para facilitar la conciliación bancaria.<br>
      El PDF adjunto tiene los mismos datos para archivo/contabilidad.
    </div>
  </div>
</body></html>`
}

// ================== PDF ==================

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

// Reemplaza chars no-latin1 por versión compatible (StandardFont Helvetica no soporta unicode)
function ascii(s: string): string {
  return s
    .replace(/[áàäâ]/g, 'a').replace(/[ÁÀÄÂ]/g, 'A')
    .replace(/[éèëê]/g, 'e').replace(/[ÉÈËÊ]/g, 'E')
    .replace(/[íìïî]/g, 'i').replace(/[ÍÌÏÎ]/g, 'I')
    .replace(/[óòöô]/g, 'o').replace(/[ÓÒÖÔ]/g, 'O')
    .replace(/[úùüû]/g, 'u').replace(/[ÚÙÜÛ]/g, 'U')
    .replace(/ñ/g, 'n').replace(/Ñ/g, 'N')
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/—/g, '-').replace(/–/g, '-').replace(/·/g, '-')
    .replace(/[^\x20-\x7E\n]/g, '')
}

async function renderPDF(d: Omit<RenderData, 'APP_URL'>): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const marginX = 55
  const pageW = 595
  const pageH = 842
  const oliva = rgb(0.184, 0.239, 0.165)
  const gris = rgb(0.4, 0.4, 0.4)
  const grisClaro = rgb(0.88, 0.88, 0.85)
  const rightX = pageW - marginX
  const LH = 18 // line height base

  let page = doc.addPage([pageW, pageH])
  let y = pageH - 60

  function nuevaPagina() {
    page = doc.addPage([pageW, pageH])
    y = pageH - 60
  }

  function espacio(px: number) {
    y -= px
    if (y < 80) nuevaPagina()
  }

  function anchoTexto(s: string, size: number, useBold: boolean): number {
    const f = useBold ? bold : font
    return f.widthOfTextAtSize(ascii(s), size)
  }

  function texto(t: string, opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; x?: number; align?: 'left' | 'right' } = {}) {
    const size = opts.size ?? 10
    const f: PDFFont = opts.bold ? bold : font
    const s = ascii(t)
    let x = opts.x ?? marginX
    if (opts.align === 'right') {
      x = (opts.x ?? rightX) - f.widthOfTextAtSize(s, size)
    }
    ;(page as PDFPage).drawText(s, { x, y, size, font: f, color: opts.color ?? rgb(0.1, 0.1, 0.1) })
  }

  // Trunca la etiqueta si va a colisionar con el valor de la derecha (deja 12px de aire).
  function truncarPara(label: string, valorDer: string, sizeIzq: number, sizeDer: number, boldIzq: boolean, boldDer: boolean): string {
    const anchoDer = anchoTexto(valorDer, sizeDer, boldDer)
    const maxIzq = (rightX - marginX) - anchoDer - 12
    let l = label
    while (anchoTexto(l, sizeIzq, boldIzq) > maxIzq && l.length > 4) l = l.slice(0, -1)
    return l === label ? label : l.slice(0, -1) + '…'.replace('…', '..')
  }

  function h1(t: string) {
    espacio(10)
    texto(t, { size: 20, bold: true, color: oliva })
    espacio(6)
  }
  function h2(t: string) {
    espacio(20)
    texto(t, { size: 13, bold: true, color: oliva })
    espacio(6)
    ;(page as PDFPage).drawLine({ start: { x: marginX, y: y }, end: { x: rightX, y: y }, thickness: 0.7, color: grisClaro })
    espacio(16)
  }
  function linea(labelIzq: string, valorDer: string, opts: { bold?: boolean; sizeIzq?: number; sizeDer?: number; colorIzq?: ReturnType<typeof rgb>; colorDer?: ReturnType<typeof rgb> } = {}) {
    const sIzq = opts.sizeIzq ?? 10
    const sDer = opts.sizeDer ?? 10
    const label = truncarPara(labelIzq, valorDer, sIzq, sDer, !!opts.bold, !!opts.bold)
    texto(label, { size: sIzq, bold: opts.bold, color: opts.colorIzq })
    texto(valorDer, { size: sDer, bold: opts.bold, align: 'right', color: opts.colorDer })
    espacio(LH)
  }

  // Header
  texto('REPORTE MENSUAL - SIERRAS DE AIGUA', { size: 9, color: gris })
  espacio(16)
  h1(d.nombreMes.toUpperCase())
  texto(`${d.desdeStr}  al  ${d.hastaStr}`, { size: 10, color: gris })
  espacio(6)

  // Ventas
  h2('VENTAS COBRADAS (CAJA)')
  texto('Cobradas en el mes (fecha de cobro), netas de IVA. Cuenta corriente por pago.', { size: 8, color: gris })
  espacio(LH)
  linea('Total en pesos', money(d.totalUYU, 'UYU'), { bold: true, sizeDer: 15 })
  linea('  ventas en pesos', `${d.cantUYU}`, { sizeIzq: 9, colorIzq: gris })
  espacio(4)
  linea('Total en dolares', money(d.totalUSD, 'USD'), { bold: true, sizeDer: 15 })
  linea('  ventas en dolares', `${d.cantUSD}`, { sizeIzq: 9, colorIzq: gris })
  if (d.promos > 0) { espacio(4); linea('Promociones (no cuentan)', String(d.promos), { sizeIzq: 9, colorIzq: gris }) }
  espacio(10)
  texto('Por socio', { size: 10, color: gris, bold: true })
  espacio(LH)
  for (const s of d.ventasPorSocio) {
    const der = [s.uyu > 0 ? money(s.uyu, 'UYU') : '', s.usd > 0 ? money(s.usd, 'USD') : ''].filter(Boolean).join('  +  ')
    linea(`  ${s.nombre}  ·  ${s.cantidad} vta.`, der || '-')
  }
  if (d.ventasPorSocio.length === 0) { texto('(sin ventas)', { size: 10, color: gris }); espacio(LH) }

  // Gastos
  h2('GASTOS')
  linea('Total en pesos', money(d.gastosTotalUYU, 'UYU'), { bold: true, sizeDer: 15 })
  linea('Total en dolares', money(d.gastosTotalUSD, 'USD'), { bold: true, sizeDer: 15 })
  espacio(4)
  linea('Cantidad total', String(d.cantGastos))
  espacio(10)
  texto('Por socio', { size: 10, color: gris, bold: true })
  espacio(LH)
  for (const s of d.gastosPorSocio) {
    const der = [s.uyu > 0 ? money(s.uyu, 'UYU') : '', s.usd > 0 ? money(s.usd, 'USD') : ''].filter(Boolean).join('  +  ')
    linea(`  ${s.nombre}  ·  ${s.cantidad} gasto${s.cantidad === 1 ? '' : 's'}`, der || '-')
    if (s.reembUyu > 0 || s.reembUsd > 0) {
      const reemb = [s.reembUyu > 0 ? money(s.reembUyu, 'UYU') : '', s.reembUsd > 0 ? money(s.reembUsd, 'USD') : ''].filter(Boolean).join(' + ')
      texto(`      pend. reembolso: ${reemb}`, { size: 9, color: rgb(0.7, 0.44, 0.03) })
      espacio(LH - 2)
    }
  }
  if (d.gastosPorSocio.length === 0) { texto('(sin gastos)', { size: 10, color: gris }); espacio(LH) }

  // Movimientos por cuenta (para conciliacion bancaria)
  h2('MOVIMIENTOS POR CUENTA BANCARIA')
  texto('Para cotejar contra el extracto de cada cuenta.', { size: 9, color: gris })
  espacio(LH)
  if (d.movsPorCuenta.length === 0) {
    texto('(ningun movimiento del mes tiene cuenta asignada)', { size: 10, color: gris })
    espacio(LH)
  } else {
    for (const c of d.movsPorCuenta) {
      const neto = c.entradas - c.salidas
      texto(`${c.nombre}`, { size: 11, bold: true })
      espacio(LH - 2)
      linea(`  entradas (${c.entOps})`, c.entradas > 0 ? '+ ' + money(c.entradas, c.moneda) : '-', { colorDer: c.entradas > 0 ? rgb(0.086, 0.396, 0.204) : gris })
      linea(`  salidas (${c.salOps})`, c.salidas > 0 ? '- ' + money(c.salidas, c.moneda) : '-', { colorDer: c.salidas > 0 ? rgb(0.6, 0.106, 0.106) : gris })
      linea(`  saldo neto del mes`, (neto >= 0 ? '+ ' : '- ') + money(Math.abs(neto), c.moneda), { bold: true, colorDer: neto >= 0 ? rgb(0.086, 0.396, 0.204) : rgb(0.6, 0.106, 0.106) })
      espacio(4)
    }
  }
  if ((d.sinCuentaVentas + d.sinCuentaGastos + d.sinCuentaIngresos) > 0) {
    espacio(4)
    texto(`ATENCION: ${d.sinCuentaVentas + d.sinCuentaGastos + d.sinCuentaIngresos} movimientos sin cuenta asignada`, { size: 9, color: rgb(0.6, 0.204, 0.055), bold: true })
    espacio(LH - 4)
    texto(`(${d.sinCuentaVentas} ventas / ${d.sinCuentaGastos} gastos / ${d.sinCuentaIngresos} ingresos). No suman en la tabla.`, { size: 8, color: gris })
    espacio(LH - 2)
  }

  // Emiliano
  h2('EMILIANO - TAREAS Y JORNALES')
  linea('Jornales del mes', String(d.jornalesAprox), { bold: true, sizeDer: 16 })
  espacio(10)
  if (d.cerradasEnMes.length > 0) {
    texto('Cerradas en el mes', { size: 10, color: gris, bold: true })
    espacio(LH)
    for (const t of d.cerradasEnMes) {
      const j = Number((t as unknown as { jornales?: number }).jornales) || 0
      const der = t.tipo === 'campo' && j > 0
        ? `${j} jornal${j === 1 ? '' : 'es'}`
        : (t.fecha_iniciada && t.fecha_completada
            ? `${Math.max(1, Math.ceil((new Date(t.fecha_completada).getTime() - new Date(t.fecha_iniciada).getTime()) / 86400000))} d`
            : '-')
      linea(`  ${t.titulo}`, der)
      const coms = d.comentariosPorTarea.get(t.id) ?? []
      for (const c of coms) {
        texto(`      "${c}"`, { size: 9, color: gris })
        espacio(LH - 2)
      }
    }
  }
  if (d.activasEnMes.length > 0) {
    espacio(6)
    texto('Aun abiertas', { size: 10, color: gris, bold: true })
    espacio(LH)
    for (const t of d.activasEnMes) {
      linea(`  ${t.titulo}`, t.estado === 'en_progreso' ? 'en curso' : 'pendiente')
    }
  }
  if (d.cerradasEnMes.length === 0 && d.activasEnMes.length === 0) {
    texto('(sin tareas registradas en el mes)', { size: 10, color: gris })
    espacio(LH)
  }

  // Footer
  espacio(24)
  ;(page as PDFPage).drawLine({ start: { x: marginX, y }, end: { x: rightX, y }, thickness: 0.5, color: grisClaro })
  espacio(14)
  texto('Reporte generado automaticamente. Pesos y dolares se muestran por separado para conciliacion.', { size: 8, color: gris })

  return await doc.save()
}

// ================== BACKUP EXCEL ==================

// deno-lint-ignore no-explicit-any
async function generarBackupXlsx(supa: any): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Sierras de Aigua'
  wb.created = new Date()

  function addSheet(nombre: string, rows: Record<string, unknown>[], cols: { header: string; key: string; width?: number }[]) {
    const ws = wb.addWorksheet(nombre.slice(0, 30))
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 15 }))
    const head = ws.getRow(1)
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F3D2A' } }
    head.height = 22
    head.alignment = { vertical: 'middle', horizontal: 'left' }
    for (const r of rows) ws.addRow(r)
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }
    ws.views = [{ state: 'frozen', ySplit: 1 }]
  }

  const [perfR, ubicR, cbR, cliR, catGR, presR, prodR] = await Promise.all([
    supa.from('perfiles').select('id,nombre'),
    supa.from('ubicaciones').select('id,nombre'),
    supa.from('cuentas_bancarias').select('id,nombre'),
    supa.from('clientes').select('id,nombre'),
    supa.from('categorias_gasto').select('slug,nombre'),
    supa.from('presentaciones').select('id,nombre,producto_id'),
    supa.from('productos').select('id,nombre'),
  ])
  // deno-lint-ignore no-explicit-any
  const perfN = new Map((perfR.data ?? []).map((x: any) => [x.id, x.nombre]))
  // deno-lint-ignore no-explicit-any
  const ubicN = new Map((ubicR.data ?? []).map((x: any) => [x.id, x.nombre]))
  // deno-lint-ignore no-explicit-any
  const cbN = new Map((cbR.data ?? []).map((x: any) => [x.id, x.nombre]))
  // deno-lint-ignore no-explicit-any
  const cliN = new Map((cliR.data ?? []).map((x: any) => [x.id, x.nombre]))
  // deno-lint-ignore no-explicit-any
  const catN = new Map((catGR.data ?? []).map((x: any) => [x.slug, x.nombre]))
  // deno-lint-ignore no-explicit-any
  const presMap = new Map((presR.data ?? []).map((x: any) => [x.id, x]))
  // deno-lint-ignore no-explicit-any
  const prodN = new Map((prodR.data ?? []).map((x: any) => [x.id, x.nombre]))

  // 1) Ventas
  const { data: ventas } = await supa.from('ventas').select('*').order('fecha', { ascending: false }).order('id', { ascending: false })
  addSheet('Ventas', (ventas ?? []).map((v: Record<string, unknown>) => ({
    id: v.id, fecha: v.fecha,
    cliente: v.cliente_id ? cliN.get(v.cliente_id as number) ?? '' : '',
    socio: perfN.get(v.socio_id as string) ?? '',
    ubicacion: ubicN.get(v.ubicacion_id as number) ?? '',
    canal: v.canal, forma_pago: v.forma_pago, estado: v.estado,
    con_factura: v.con_factura, envio: v.envio, entregado: v.entregado, cobrado: v.cobrado,
    moneda: v.moneda, cotizacion: v.cotizacion,
    subtotal: Number(v.subtotal), iva: Number(v.iva), total: Number(v.total),
    costo_envio: Number(v.costo_envio),
    notas: v.notas,
    cuenta_destino: v.cuenta_id ? cbN.get(v.cuenta_id as number) ?? '' : '',
    creado_en: v.creado_en,
  })), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Fecha', key: 'fecha', width: 12 },
    { header: 'Cliente', key: 'cliente', width: 30 },
    { header: 'Socio', key: 'socio', width: 12 },
    { header: 'Ubicacion', key: 'ubicacion', width: 14 },
    { header: 'Canal', key: 'canal', width: 12 },
    { header: 'Forma pago', key: 'forma_pago', width: 14 },
    { header: 'Estado', key: 'estado', width: 12 },
    { header: 'Con factura', key: 'con_factura', width: 12 },
    { header: 'Envio', key: 'envio', width: 8 },
    { header: 'Entregado', key: 'entregado', width: 10 },
    { header: 'Cobrado', key: 'cobrado', width: 10 },
    { header: 'Moneda', key: 'moneda', width: 8 },
    { header: 'Cotizacion', key: 'cotizacion', width: 10 },
    { header: 'Subtotal UYU', key: 'subtotal', width: 12 },
    { header: 'IVA UYU', key: 'iva', width: 10 },
    { header: 'Total UYU', key: 'total', width: 12 },
    { header: 'Costo envio', key: 'costo_envio', width: 12 },
    { header: 'Notas', key: 'notas', width: 30 },
    { header: 'Cuenta destino', key: 'cuenta_destino', width: 20 },
    { header: 'Creado', key: 'creado_en', width: 20 },
  ])

  // 2) Gastos
  const { data: gastos2 } = await supa.from('gastos').select('*').order('fecha', { ascending: false }).order('id', { ascending: false })
  addSheet('Gastos', (gastos2 ?? []).map((g: Record<string, unknown>) => ({
    id: g.id, fecha: g.fecha,
    socio: perfN.get(g.socio_id as string) ?? '',
    categoria: catN.get(g.categoria as string) ?? g.categoria,
    monto: Number(g.monto), moneda: g.moneda, metodo_pago: g.metodo_pago,
    cuenta_origen: g.cuenta_id ? cbN.get(g.cuenta_id as number) ?? '' : '',
    reembolsable: g.reembolsable, reembolsado: g.reembolsado, es_adelanto: g.es_adelanto,
    descripcion: g.descripcion,
    creado_en: g.creado_en,
  })), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Fecha', key: 'fecha', width: 12 },
    { header: 'Socio', key: 'socio', width: 12 },
    { header: 'Categoria', key: 'categoria', width: 22 },
    { header: 'Monto', key: 'monto', width: 12 },
    { header: 'Moneda', key: 'moneda', width: 8 },
    { header: 'Metodo pago', key: 'metodo_pago', width: 14 },
    { header: 'Cuenta origen', key: 'cuenta_origen', width: 20 },
    { header: 'Reembolsable', key: 'reembolsable', width: 12 },
    { header: 'Reembolsado', key: 'reembolsado', width: 12 },
    { header: 'Adelanto', key: 'es_adelanto', width: 10 },
    { header: 'Descripcion', key: 'descripcion', width: 40 },
    { header: 'Creado', key: 'creado_en', width: 20 },
  ])

  // 3) Clientes
  const { data: clientesAll } = await supa.from('clientes').select('*').order('nombre')
  addSheet('Clientes', (clientesAll ?? []).map((c: Record<string, unknown>) => ({
    id: c.id, nombre: c.nombre, tipo: c.tipo,
    telefono: c.telefono, whatsapp: c.whatsapp, email: c.email,
    direccion: c.direccion, localidad: c.localidad, rut: c.rut,
    condiciones_pago: c.condiciones_pago,
    socio_asignado: c.socio_asignado ? perfN.get(c.socio_asignado as string) ?? '' : '',
    notas: c.notas, origen: c.origen, actualizado_en: c.actualizado_en,
  })), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Nombre', key: 'nombre', width: 30 },
    { header: 'Tipo', key: 'tipo', width: 14 },
    { header: 'Telefono', key: 'telefono', width: 14 },
    { header: 'WhatsApp', key: 'whatsapp', width: 14 },
    { header: 'Email', key: 'email', width: 25 },
    { header: 'Direccion', key: 'direccion', width: 40 },
    { header: 'Localidad', key: 'localidad', width: 15 },
    { header: 'RUT', key: 'rut', width: 15 },
    { header: 'Cond. pago', key: 'condiciones_pago', width: 15 },
    { header: 'Socio asignado', key: 'socio_asignado', width: 15 },
    { header: 'Notas', key: 'notas', width: 30 },
    { header: 'Origen', key: 'origen', width: 12 },
    { header: 'Actualizado', key: 'actualizado_en', width: 20 },
  ])

  // 4) Tareas
  const { data: tareasAll } = await supa.from('tareas').select('*').order('fecha_creada', { ascending: false })
  addSheet('Tareas', (tareasAll ?? []).map((t: Record<string, unknown>) => ({
    id: t.id, titulo: t.titulo, descripcion: t.descripcion,
    prioridad: t.prioridad, estado: t.estado, tipo: t.tipo, jornales: Number(t.jornales ?? 0),
    asignado: perfN.get(t.asignado_a as string) ?? '',
    creado_por: perfN.get(t.creado_por as string) ?? '',
    fecha_creada: t.fecha_creada, fecha_vence: t.fecha_vence,
    fecha_iniciada: t.fecha_iniciada, fecha_completada: t.fecha_completada,
    notas: t.notas,
  })), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Titulo', key: 'titulo', width: 40 },
    { header: 'Descripcion', key: 'descripcion', width: 30 },
    { header: 'Prioridad', key: 'prioridad', width: 10 },
    { header: 'Estado', key: 'estado', width: 12 },
    { header: 'Tipo', key: 'tipo', width: 10 },
    { header: 'Jornales', key: 'jornales', width: 10 },
    { header: 'Asignado', key: 'asignado', width: 12 },
    { header: 'Creado por', key: 'creado_por', width: 12 },
    { header: 'Creada', key: 'fecha_creada', width: 20 },
    { header: 'Vence', key: 'fecha_vence', width: 12 },
    { header: 'Iniciada', key: 'fecha_iniciada', width: 20 },
    { header: 'Completada', key: 'fecha_completada', width: 20 },
    { header: 'Notas', key: 'notas', width: 30 },
  ])

  // 5) Movimientos bancarios
  const { data: movsAll } = await supa.from('movimientos_bancarios').select('*').order('fecha', { ascending: false })
  addSheet('Movimientos bancarios', (movsAll ?? []).map((m: Record<string, unknown>) => ({
    id: m.id, fecha: m.fecha,
    cuenta: cbN.get(m.cuenta_id as number) ?? '',
    descripcion: m.descripcion,
    debito: Number(m.debito), credito: Number(m.credito), monto: Number(m.monto),
    saldo: m.saldo !== null ? Number(m.saldo) : null,
    conc_gasto: m.conciliado_gasto_id, conc_venta: m.conciliado_venta_id,
    categoria_manual: m.categoria_manual,
    transf_interna: m.es_transferencia_interna,
    nota: m.nota,
  })), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Fecha', key: 'fecha', width: 12 },
    { header: 'Cuenta', key: 'cuenta', width: 20 },
    { header: 'Descripcion', key: 'descripcion', width: 40 },
    { header: 'Debito', key: 'debito', width: 12 },
    { header: 'Credito', key: 'credito', width: 12 },
    { header: 'Monto', key: 'monto', width: 12 },
    { header: 'Saldo', key: 'saldo', width: 12 },
    { header: 'Conc. gasto', key: 'conc_gasto', width: 12 },
    { header: 'Conc. venta', key: 'conc_venta', width: 12 },
    { header: 'Categoria manual', key: 'categoria_manual', width: 20 },
    { header: 'Transf. interna', key: 'transf_interna', width: 14 },
    { header: 'Nota', key: 'nota', width: 30 },
  ])

  // 6) Stock actual
  const { data: stockAll } = await supa.from('stock').select('*')
  addSheet('Stock actual', (stockAll ?? []).map((s: Record<string, unknown>) => {
    // deno-lint-ignore no-explicit-any
    const p = presMap.get(s.presentacion_id as number) as any
    return {
      id: s.id,
      producto: p ? prodN.get(p.producto_id) ?? '' : '',
      presentacion: p?.nombre ?? '',
      ubicacion: ubicN.get(s.ubicacion_id as number) ?? '',
      unidades: Number(s.unidades),
      actualizado_en: s.actualizado_en,
    }
  // deno-lint-ignore no-explicit-any
  }).sort((a: any, b: any) => (a.producto || '').localeCompare(b.producto || '') || (a.presentacion || '').localeCompare(b.presentacion || '')), [
    { header: 'ID', key: 'id', width: 6 },
    { header: 'Producto', key: 'producto', width: 25 },
    { header: 'Presentacion', key: 'presentacion', width: 18 },
    { header: 'Ubicacion', key: 'ubicacion', width: 15 },
    { header: 'Unidades', key: 'unidades', width: 10 },
    { header: 'Actualizado', key: 'actualizado_en', width: 20 },
  ])

  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}
