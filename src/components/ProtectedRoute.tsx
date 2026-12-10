import { Navigate, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { useAuth } from '../lib/auth'
import type { Rol } from '../lib/types'

// Pantalla de inicio segun rol: a donde mandamos a alguien que cae en una ruta
// que su rol no puede ver (por ej. una URL vieja que el navegador recordo de
// otra sesion). Debe coincidir con las redirecciones de Dashboard.
function inicioDe(rol: Rol): string {
  if (rol === 'campo') return '/pendientes'
  if (rol === 'contador') return '/contabilidad'
  return '/'
}

export function ProtectedRoute({
  children,
  roles,
}: {
  children: ReactNode
  roles?: Rol[]
}) {
  const { session, perfil, cargando } = useAuth()
  const loc = useLocation()

  if (cargando) {
    return (
      <div className="flex h-screen items-center justify-center text-oliva-700">
        Cargando…
      </div>
    )
  }
  if (!session) {
    return <Navigate to="/login" state={{ from: loc }} replace />
  }
  if (roles && perfil && !roles.includes(perfil.rol)) {
    // En vez de dejar al usuario en un callejon sin salida, lo llevamos a su
    // pantalla de inicio. Solo mostramos el aviso si ya esta en su inicio (no
    // deberia pasar: el inicio siempre es accesible para su rol) para evitar bucles.
    const inicio = inicioDe(perfil.rol)
    if (loc.pathname !== inicio) {
      return <Navigate to={inicio} replace />
    }
    return (
      <div className="p-8">
        <h1 className="text-xl font-semibold">Sin acceso</h1>
        <p className="text-sm text-oliva-700 mt-2">
          Tu rol ({perfil.rol}) no puede ver esta sección.
        </p>
        <a href={import.meta.env.BASE_URL} className="inline-block mt-4 btn-primary">Volver al inicio</a>
      </div>
    )
  }
  return <>{children}</>
}
