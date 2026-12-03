import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addType, cleanTypeName, deleteEntry, deleteType, exportLibraryJSON, importLibraryJSON, listEntries, listTypes, putEntry,
  renameType, resetLibraryStoreForTest, setEntryCategory,
} from '../three/poseLibraryStore.js'

const entry = (id, kind, extra = {}) => ({ id, kind, name: id, createdAt: Date.now(), thumb: { segs: [] }, data: {}, ...extra })

beforeEach(() => { try { localStorage.clear() } catch { /* not available */ } })
afterEach(async () => {
  for (const e of await listEntries()) await deleteEntry(e.id)
  resetLibraryStoreForTest()
})

describe('pose types', () => {
  it('tidies a name', () => {
    expect(cleanTypeName('  my   poses ')).toBe('my poses')
    expect(cleanTypeName('x'.repeat(50))).toHaveLength(30)
    expect(cleanTypeName(null)).toBe('')
  })

  it('adds types per kind and never makes the same one twice', () => {
    expect(addType('body', 'Dance')).toBe('Dance')
    expect(addType('body', ' dance ')).toBe('Dance')
    expect(addType('hand', 'Dance')).toBe('Dance')
    expect(listTypes('body')).toEqual(['Dance'])
    expect(listTypes('hand')).toEqual(['Dance'])
    expect(listTypes('animation')).toEqual([])
    expect(addType('body', '   ')).toBe('')
  })

  it('reuses the spelling of a preset type that already exists', () => {
    expect(addType('body', 'sitting', ['Sitting', 'Standing'])).toBe('Sitting')
  })

  it('files an entry under a type and takes it out again', async () => {
    await putEntry(entry('a', 'body'))
    await setEntryCategory('a', 'Dance')
    expect((await listEntries()).find((e) => e.id === 'a').category).toBe('Dance')
    await setEntryCategory('a', '')
    expect((await listEntries()).find((e) => e.id === 'a').category).toBeUndefined()
    expect(await setEntryCategory('missing', 'Dance')).toBeNull()
  })

  it('renames a type everywhere it is used, but only for its own kind', async () => {
    addType('body', 'Dance')
    await putEntry(entry('b1', 'body', { category: 'Dance' }))
    await putEntry(entry('b2', 'body', { category: 'Other' }))
    await putEntry(entry('h1', 'hand', { category: 'Dance' }))
    expect(await renameType('body', 'Dance', 'Ballet')).toBe('Ballet')
    const byId = Object.fromEntries((await listEntries()).map((e) => [e.id, e.category]))
    expect(byId).toEqual({ b1: 'Ballet', b2: 'Other', h1: 'Dance' })
    expect(listTypes('body')).toEqual(['Ballet'])
  })

  it('will not rename a type to one that already exists', async () => {
    addType('body', 'Dance'); addType('body', 'Mime')
    expect(await renameType('body', 'Dance', 'mime')).toBe('')
    expect(listTypes('body')).toEqual(['Dance', 'Mime'])
  })

  it('deleting a type keeps what was filed under it', async () => {
    addType('animation', 'Moves')
    await putEntry(entry('c1', 'animation', { category: 'Moves' }))
    await deleteType('animation', 'Moves')
    expect(listTypes('animation')).toEqual([])
    const kept = (await listEntries()).find((e) => e.id === 'c1')
    expect(kept).toBeTruthy()
    expect(kept.category).toBeUndefined()
  })

  it('travels with a library backup', async () => {
    addType('body', 'Dance')
    await putEntry(entry('d1', 'body', { category: 'Dance' }))
    const file = await exportLibraryJSON()
    expect(file.types.body).toEqual(['Dance'])
    localStorage.clear()
    for (const e of await listEntries()) await deleteEntry(e.id)
    await importLibraryJSON(file)
    expect(listTypes('body')).toEqual(['Dance'])
    expect((await listEntries()).find((e) => e.id === 'd1').category).toBe('Dance')
  })
})
