import { describe, expect, it } from 'vite-plus/test'
import { resolveMatchMode, supportsSourceTags } from '~/utils/matchMode'

describe('resolveMatchMode', () => {
  it('keeps every mode for GRB', () => {
    for (const mode of ['geometry', 'source', 'both'] as const)
      expect(resolveMatchMode(mode, 'grb')).toEqual({ downgraded: false, mode })
  })

  it('falls back to geometry for sources without source tags', () => {
    for (const src of ['knw', 'picc', 'urbis'] as const) {
      expect(resolveMatchMode('both', src)).toEqual({ downgraded: true, mode: 'geometry' })
      expect(resolveMatchMode('source', src)).toEqual({ downgraded: true, mode: 'geometry' })
      expect(resolveMatchMode('geometry', src)).toEqual({ downgraded: false, mode: 'geometry' })
    }
  })

  it('only GRB supports source tags', () => {
    expect(supportsSourceTags('grb')).toBe(true)
    expect(supportsSourceTags('picc')).toBe(false)
  })
})
