import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')

describe('privacy policy', () => {
  it.each(['public/PRIVACY.md', 'docs/PRIVACY.md'])('%s is the same as PRIVACY.md', (path) => {
    expect(read(path)).toBe(read('PRIVACY.md'))
  })

  it('names every site the extension can reach', () => {
    const { host_permissions } = JSON.parse(read('public/manifest.json'))
    for (const pattern of host_permissions) {
      const host = new URL(pattern.replace('*', '')).hostname
      expect(read('PRIVACY.md')).toContain(host)
      expect(read('docs/PRIVACY.html')).toContain(host)
      expect(read('PUBLISHING.md')).toContain(host)
    }
  })
})
