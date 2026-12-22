import { logger } from './logger'

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string | undefined

function hasAny(haystack: string, needles: string[]) {
  return needles.some(needle => haystack.includes(needle))
}

export function formatUserError(t: TranslateFn, error: unknown, fallback: string): string {
  const raw = logger.getErrorMessage(error)
  const msg = raw.toLowerCase()

  const known: [string, string][] = [
    ['no backup file found', 'drive.notFound'],
    ['invalid backup file', 'drive.invalid'],
    ['another backup already exists', 'drive.exists'],
    ['storagequotaexceeded', 'drive.full'],
  ]
  for (const [text, key] of known) {
    if (msg.includes(text)) return `${fallback} ${t(key) ?? ''}`.trim()
  }

  // Before the sign-in check: Google's limit errors can mention authorization too.
  if (hasAny(msg, ['ratelimitexceeded', 'dailylimitexceeded'])) {
    return `${t('errors.rateLimit') ?? 'Límite de solicitudes alcanzado.'} ${t('errors.rateLimitHint') ?? 'Espera un momento e inténtalo de nuevo.'}`
  }

  if (hasAny(msg, ['oauth', 'client id', 'authorization', 'auth', 'token', 'redirect_uri_mismatch', 'invalid_scope'])) {
    return `${t('errors.oauth') ?? 'Error de autenticación de Google.'} ${t('errors.oauthHint') ?? 'Revisa Ajustes → Configuración de Google.'}`
  }

  if (hasAny(msg, ['network', 'failed to fetch', 'fetch', 'offline', 'econn', 'enet', 'timeout'])) {
    return `${t('errors.network') ?? 'No hay conexión o la red falló.'} ${t('errors.networkHint') ?? 'Comprueba tu conexión y vuelve a intentarlo.'}`
  }

  if (hasAny(msg, ['quota', 'rate limit', '429', 'too many requests'])) {
    return `${t('errors.rateLimit') ?? 'Límite de solicitudes alcanzado.'} ${t('errors.rateLimitHint') ?? 'Espera un momento e inténtalo de nuevo.'}`
  }

  // API errors carry the raw JSON response, which means nothing to the user.
  const readable = raw.split('{')[0].trim()
  return readable ? `${fallback} ${readable}` : fallback
}
