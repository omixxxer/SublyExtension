import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DriveBackupExistsError, driveLoadAppStateJson, driveSaveAppStateJson } from './googleDrive'

/** Minimal appDataFolder. */
let files: Map<string, string>
let failWith: { status: number; body: string } | null
let removedTokens: string[]
let uploads: number

beforeEach(() => {
  files = new Map()
  failWith = null
  removedTokens = []
  uploads = 0
  vi.stubGlobal('chrome', {
    runtime: {},
    identity: {
      getAuthToken: (_: unknown, cb: (t: string) => void) => cb('token'),
      removeCachedAuthToken: ({ token }: { token: string }, cb: () => void) => { removedTokens.push(token); cb() },
    },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const id = url.pathname.split('/files/')[1]
    if (failWith) return new Response(failWith.body, { status: failWith.status })
    if (!id && init.method === 'GET') {
      return Response.json({ files: [...files.keys()].slice(-1).map(f => ({ id: f, modifiedTime: '2026-01-01T00:00:00Z' })) })
    }
    if (!id) {
      files.set('new', '')
      return Response.json({ id: 'new' })
    }
    if (!files.has(id)) return new Response('File not found', { status: 404 })
    if (init.method === 'GET') return new Response(files.get(id))
    uploads += 1
    if (uploads === 1) await new Promise(r => setTimeout(r, 20)) // the first upload is the slowest
    files.set(id, String(init.body))
    return Response.json({ id, modifiedTime: '2026-02-02T00:00:00Z' })
  }))
})

afterEach(() => vi.unstubAllGlobals())

const save = (json: string, extra = {}) => driveSaveAppStateJson({ getJson: () => json, ...extra })

describe('Drive backup', () => {
  it('creates the first backup and updates the linked one', async () => {
    const { fileId } = await save('one')
    await save('two', { fileId })
    expect([...files]).toEqual([['new', 'two']])
  })

  it('does not replace a backup this device is not linked to', async () => {
    files.set('other', 'old data')
    await expect(save('mine')).rejects.toBeInstanceOf(DriveBackupExistsError)
    expect(files.get('other')).toBe('old data')
    await save('mine', { overwrite: true })
    expect([...files]).toEqual([['other', 'mine']])
  })

  it('starts again when the linked file is gone', async () => {
    expect((await save('x', { fileId: 'deleted' })).fileId).toBe('new')
    expect(files.get('new')).toBe('x')
  })

  it('restores the latest backup when the linked file is gone', async () => {
    files.set('other', 'data')
    expect(await driveLoadAppStateJson({ fileId: 'deleted' })).toMatchObject({ fileId: 'other', jsonText: 'data' })
  })

  it('says so when there is nothing to restore', async () => {
    await expect(driveLoadAppStateJson({})).rejects.toThrow('No backup file found')
  })

  it('ends with the newest data after overlapping saves', async () => {
    files.set('f', '')
    let data = 'first'
    const getJson = () => data
    const a = driveSaveAppStateJson({ getJson, fileId: 'f' })
    data = 'second'
    await Promise.all([a, driveSaveAppStateJson({ getJson, fileId: 'f' })])
    expect(files.get('f')).toBe('second')
  })

  it('keeps saving after a failed save', async () => {
    files.set('f', '')
    failWith = { status: 500, body: 'oops' }
    await expect(save('x', { fileId: 'f' })).rejects.toThrow()
    failWith = null
    await save('y', { fileId: 'f' })
    expect(files.get('f')).toBe('y')
  })

  it.each([
    [401, 'expired', 1],
    [403, 'insufficientPermissions', 1],
    [403, '{"reason":"userRateLimitExceeded"}', 0],
    [403, '{"reason":"storageQuotaExceeded"}', 0],
    [500, 'oops', 0],
  ])('on %i %s drops the token %i times', async (status, body, times) => {
    failWith = { status, body }
    await expect(save('x', { fileId: 'f' })).rejects.toThrow()
    expect(removedTokens).toHaveLength(times)
  })
})
