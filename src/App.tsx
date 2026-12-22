import { useMemo } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { DamagedDataNotice } from './components/DamagedDataNotice'
import { ErrorBoundary } from './components/ErrorBoundary'
import FaultyTerminal from './components/FaultyTerminal'
import { OnboardingStepper } from './components/OnboardingStepper'
import PillNav from './components/PillNav'
import { useI18n } from './lib/i18n'
import { logger } from './lib/logger'
import { useReducedMotion } from './lib/useReducedMotion'

// Outside the component: a new array on each render would rebuild the WebGL scene.
const BACKGROUND_GRID: [number, number] = [3, 2]

export default function App() {
  const { t } = useI18n()
  const location = useLocation()
  const reducedMotion = useReducedMotion()

  const activeHref = location.pathname === '/' ? '/dashboard' : location.pathname
  const logoUrl = '/logo-source.png'

  const items = useMemo(() => [
    { label: t('nav.dashboard') ?? 'Dashboard', href: '/dashboard' },
    { label: t('nav.subscriptions') ?? 'Suscripciones', href: '/subscriptions' },
    { label: t('nav.calendar') ?? 'Calendario', href: '/calendar' },
    { label: t('nav.settings') ?? 'Ajustes', href: '/settings' },
  ], [t])

  return (
    <div className="relative min-h-screen text-slate-900 dark:text-white">
      <OnboardingStepper />
      <div className="pointer-events-none fixed inset-0 -z-10">
        <FaultyTerminal
          className="h-full w-full"
          scale={1.0}
          gridMul={BACKGROUND_GRID}
          dpr={1}
          still={reducedMotion}
          digitSize={1.5}
          brightness={1.8}
          scanlineIntensity={0.45}
          noiseAmp={1.0}
          clearColor="#000000"
          baseColor="#020617"
        />
      </div>

      <div className="min-h-screen bg-slate-50/65 dark:bg-slate-950/65">
        <header className="sticky top-0 z-10 bg-transparent">
          <PillNav
            logo={logoUrl}
            logoAlt="Subly"
            items={items}
            navLabel={t('nav.main') ?? 'Principal'}
            menuLabel={t('nav.menu') ?? 'Menú'}
            activeHref={activeHref}
            baseColor="#e2e8f0"
            pillColor="#5227ff"
            hoveredPillTextColor="#e2e8f0"
            pillTextColor="#e2e8f0"
          />
        </header>

        <main className="mx-auto max-w-3xl px-4 py-4">
          <DamagedDataNotice />
          <ErrorBoundary
            resetKey={location.pathname}
            title={t('common.error') ?? 'Error'}
            message={t('common.errorBody') ?? 'Se produjo un error inesperado. Intenta recargar.'}
            resetLabel={t('common.retry') ?? 'Reintentar'}
            reloadLabel={t('common.reload') ?? 'Recargar'}
            onError={error => logger.error('A view crashed', { context: 'ErrorBoundary', error })}
          >
            <Outlet />
          </ErrorBoundary>
        </main>

        {/* Attribution required by the free exchange rate service. */}
        <footer className="px-4 pb-4 text-center text-xs text-slate-700 dark:text-slate-400">
          <a className="underline" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">
            Rates By Exchange Rate API
          </a>
        </footer>
      </div>
    </div>
  )
}
