import { getAuthToken, isExtension } from './chromeAuth'

type DriveFile = {
  id: string
  name?: string
  modifiedTime?: string
}

type DriveFilesListResponse = {
  files?: DriveFile[]
}

type DriveCreateFileResponse = {
  id: string
}

type DriveUploadResponse = {
  id: string
  modifiedTime?: string
}

/**
 * Error returned by Drive API with HTTP status code for better error handling.
 */
class DriveApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: string,
  ) {
    super(message)
    this.name = 'DriveApiError'
  }
}

/** Drive already holds a backup that this device isn't linked to; saving would destroy it. */
export class DriveBackupExistsError extends Error {
  constructor(public modifiedTime?: string) {
    super('Another backup already exists in Drive')
    this.name = 'DriveBackupExistsError'
  }
}

/** 401 = expired token, 403 = missing permission. Drive also uses 403 for its usage limits. */
function isAuthFailure(e: unknown): e is DriveApiError {
  if (!(e instanceof DriveApiError)) return false
  return e.status === 401 || (e.status === 403 && !/rateLimitExceeded|quotaExceeded|dailyLimitExceeded/i.test(e.body ?? ''))
}

function isMissing(e: unknown): boolean {
  return e instanceof DriveApiError && e.status === 404
}

async function getDriveAuthToken(interactive: boolean): Promise<string> {
  if (!isExtension()) throw new Error('Google Drive backup requires Chrome Extension environment.')
  return await getAuthToken(interactive)
}

async function removeCachedToken(token: string): Promise<void> {
  if (!isExtension()) return
  await new Promise<void>((resolve) => {
    chrome.identity.removeCachedAuthToken({ token }, () => resolve())
  })
}

async function driveApiRequest<T>(args: {
  token: string
  method: 'GET' | 'POST' | 'PATCH'
  url: string
  body?: unknown
  headers?: Record<string, string>
}): Promise<T> {
  const res = await fetch(args.url, {
    method: args.method,
    headers: {
      Authorization: `Bearer ${args.token}`,
      ...(args.body ? { 'Content-Type': 'application/json' } : {}),
      ...(args.headers ?? {}),
    },
    body: args.body ? JSON.stringify(args.body) : undefined,
  })

  const text = await res.text()
  if (!res.ok) {
    const msg = text || `${res.status} ${res.statusText}`
    throw new DriveApiError(res.status, msg, text)
  }
  return (text ? (JSON.parse(text) as T) : (undefined as T))
}

async function driveMediaRequest(args: {
  token: string
  method: 'GET' | 'PATCH'
  url: string
  body?: string
  contentType?: string
}): Promise<{ text: string; headers: Headers }> {
  const res = await fetch(args.url, {
    method: args.method,
    headers: {
      Authorization: `Bearer ${args.token}`,
      ...(args.method === 'PATCH'
        ? { 'Content-Type': args.contentType ?? 'application/octet-stream' }
        : {}),
    },
    body: args.body,
  })

  const text = await res.text()
  if (!res.ok) {
    const msg = text || `${res.status} ${res.statusText}`
    throw new DriveApiError(res.status, msg, text)
  }

  return { text, headers: res.headers }
}

const DEFAULT_BACKUP_NAME = 'subly-state.json'

export type DriveBackupResult = {
  fileId: string
  modifiedTime?: string
}

async function findBackupFileId(token: string, name: string): Promise<DriveBackupResult | null> {
  const q = [`name='${name.replace(/'/g, "\\'")}'`, 'trashed=false'].join(' and ')
  const url = new URL('https://www.googleapis.com/drive/v3/files')
  url.searchParams.set('spaces', 'appDataFolder')
  url.searchParams.set('q', q)
  url.searchParams.set('orderBy', 'modifiedTime desc')
  url.searchParams.set('pageSize', '1')
  url.searchParams.set('fields', 'files(id,name,modifiedTime)')

  const list = await driveApiRequest<DriveFilesListResponse>({
    token,
    method: 'GET',
    url: url.toString(),
  })

  const file = (list.files ?? [])[0]
  if (!file?.id) return null
  return { fileId: file.id, modifiedTime: file.modifiedTime }
}

async function createBackupFile(token: string, name: string): Promise<DriveBackupResult> {
  const created = await driveApiRequest<DriveCreateFileResponse>({
    token,
    method: 'POST',
    url: 'https://www.googleapis.com/drive/v3/files',
    body: {
      name,
      parents: ['appDataFolder'],
      mimeType: 'application/json',
    },
  })
  return { fileId: created.id }
}

async function uploadBackupFile(token: string, fileId: string, json: string): Promise<DriveBackupResult> {
  const url = new URL(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set('uploadType', 'media')
  url.searchParams.set('fields', 'id,modifiedTime')

  const res = await driveMediaRequest({
    token,
    method: 'PATCH',
    url: url.toString(),
    body: json,
    contentType: 'application/json; charset=utf-8',
  })

  const parsed = res.text ? (JSON.parse(res.text) as DriveUploadResponse) : ({ id: fileId } as DriveUploadResponse)
  return { fileId: parsed.id || fileId, modifiedTime: parsed.modifiedTime }
}

async function downloadBackupFile(token: string, fileId: string): Promise<string> {
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set('alt', 'media')
  const res = await driveMediaRequest({ token, method: 'GET', url: url.toString() })
  return res.text
}

/** Runs a task with a token, dropping the token only when Google rejected it. */
async function withDriveToken<T>(interactive: boolean, task: (token: string) => Promise<T>): Promise<T> {
  const token = await getDriveAuthToken(interactive)
  try {
    return await task(token)
  } catch (e) {
    if (!isAuthFailure(e)) throw e
    await removeCachedToken(token)
    const phrase = e.status === 401 ? 'Your Google authorization has expired.' : 'Google Drive access denied.'
    throw new Error(`${phrase} Reconnect in Settings.`)
  }
}

let saveQueue: Promise<unknown> = Promise.resolve()

/**
 * Save the app state JSON into Drive appDataFolder (create or update).
 * Saves run one at a time and `getJson` is read when its turn comes, so an older copy
 * can't land on top of a newer one.
 * Throws DriveBackupExistsError instead of replacing a backup this device isn't linked to,
 * unless `overwrite` is set.
 */
export function driveSaveAppStateJson(args: {
  getJson: () => string
  fileId?: string
  interactive?: boolean
  overwrite?: boolean
}): Promise<DriveBackupResult> {
  const save = () => withDriveToken(args.interactive ?? true, async (token) => {
    if (args.fileId) {
      try {
        return await uploadBackupFile(token, args.fileId, args.getJson())
      } catch (e) {
        // The linked file is gone (e.g. the app data was cleared in Drive): start again.
        if (!isMissing(e)) throw e
      }
    }

    const found = await findBackupFileId(token, DEFAULT_BACKUP_NAME)
    if (found && !args.overwrite) throw new DriveBackupExistsError(found.modifiedTime)
    const { fileId } = found ?? await createBackupFile(token, DEFAULT_BACKUP_NAME)
    return await uploadBackupFile(token, fileId, args.getJson())
  })

  const run = saveQueue.then(save)
  saveQueue = run.catch(() => undefined)
  return run
}

/**
 * Load the app state JSON from Drive appDataFolder: the linked file, or the latest backup.
 */
export async function driveLoadAppStateJson(args: {
  fileId?: string
  interactive?: boolean
}): Promise<{ fileId: string; modifiedTime?: string; jsonText: string }> {
  return await withDriveToken(args.interactive ?? true, async (token) => {
    if (args.fileId) {
      try {
        return { fileId: args.fileId, jsonText: await downloadBackupFile(token, args.fileId) }
      } catch (e) {
        if (!isMissing(e)) throw e
      }
    }

    const found = await findBackupFileId(token, DEFAULT_BACKUP_NAME)
    if (!found) throw new Error('No backup file found')
    return { ...found, jsonText: await downloadBackupFile(token, found.fileId) }
  })
}
