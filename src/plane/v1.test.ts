import { assert, test } from 'orca/testing'
import { getItem, getItemByKey, listMyOpenItems, me } from './api'
import { fakeFetch } from './fake-fetch'
import { PlaneError } from './http'

const base = { apiBase: 'https://example.org', token: 'secret' }
const v1 = { ...base, apiVersion: 'v1' as const }
const page = (results: unknown[], next_cursor: string | null = null, next_page_results = false) => ({ results, next_cursor, next_page_results })
const item = (id: string, group: string | undefined, user = 'me', updated_at = '2026-01-01') => ({ id, name: id, sequence_id: Number(id), project: 'p', assignees: [{ id: user }], state: group ? { group } : null, updated_at })

test('v1 me uses the v1 endpoint with API key', async () => {
  const fake = fakeFetch(() => ({ json: { id: 'me', display_name: 'Me' } }))
  assert.deepEqual(await me(v1), { id: 'me', displayName: 'Me' })
  assert.equal(new URL(fake.calls[0].url).pathname, '/api/v1/users/me/')
  assert.equal((fake.calls[0].init.headers as Record<string, string>)['X-API-Key'], 'secret')
})

test('v1 pages projects and items, filters locally, keeps unknown states and sorts', async () => {
  const fake = fakeFetch((url) => {
    const cursor = url.searchParams.get('cursor')
    if (url.pathname.endsWith('/projects-lite/')) return { json: cursor ? page([{ id: 'q', identifier: 'QQ' }]) : page([{ id: 'p', identifier: 'PP' }], 'next', true) }
    if (url.pathname.includes('/p/')) return { json: cursor ? page([item('2', undefined, 'me', '2026-02-01'), item('3', 'completed')]) : page([item('1', 'started'), item('4', 'started', 'other')], 'more', true) }
    return { json: page([]) }
  })
  const result = await listMyOpenItems(v1, 'slug', 'me')
  assert.equal(result.completeness, 'complete')
  assert.deepEqual(result.rows.map((x: any) => x.identifier), ['PP-2', 'PP-1'])
  assert.equal(fake.calls.length, 5)
  const url = new URL(fake.calls[2].url)
  assert.equal(url.searchParams.get('expand'), 'state,assignees,labels')
  assert.equal(url.searchParams.get('order_by'), '-updated_at')
  assert.ok(Number(url.searchParams.get('per_page')) <= 1000)
})

test('v1 first item page failure after projects throws instead of returning an empty partial list', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { status: 500, json: { detail: 'items failed' } })
  await assert.rejects(listMyOpenItems(v1, 'slug', 'me'), (e: unknown) => e instanceof PlaneError && /items failed/.test(e.message))
})

test('v1 later item page failure keeps loaded items as partial', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : url.searchParams.has('cursor') ? { status: 500, json: { detail: 'items failed' } } : { json: page([item('1', 'started')], 'next', true) })
  const result = await listMyOpenItems(v1, 'slug', 'me')
  assert.equal(result.completeness, 'partial')
  assert.deepEqual(result.rows.map((x: any) => x.identifier), ['PP-1'])
})

test('v1 repeated item cursor is partial, while a project-only budget failure throws', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { json: page([item('1', 'started')], 'same', true) })
  const repeated = await listMyOpenItems(v1, 'slug', 'me')
  assert.equal(repeated.completeness, 'partial')
  const fake = fakeFetch(() => ({ json: page([{ id: 'p', identifier: 'PP' }], 'next', true) }))
  await assert.rejects(listMyOpenItems(v1, 'slug', 'me', { maxPages: 1 }), (e: unknown) => e instanceof PlaneError && !e.message.includes('newest'))
  assert.equal(fake.calls.length, 1)
})

test('v1 retry consumes the same strict request budget', async () => {
  const fake = fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { status: 429, headers: { 'retry-after': '0' }, json: {} })
  await assert.rejects(listMyOpenItems(v1, 'slug', 'me', { maxPages: 2 }), (e: unknown) => e instanceof PlaneError)
  assert.equal(fake.calls.length, 2)
})

test('v1 malformed project pages fail even after a valid project page', async () => {
  fakeFetch(() => ({ json: { results: null } }))
  await assert.rejects(listMyOpenItems(v1, 'slug', 'me'), (e: unknown) => e instanceof PlaneError)
  fakeFetch((url) => url.searchParams.has('cursor') ? { json: { results: null } } : { json: page([], 'next', true) })
  await assert.rejects(listMyOpenItems(v1, 'slug', 'me'), (e: unknown) => e instanceof PlaneError)
})

test('v1 missing sequence is unreadable and marks the scan partial without losing valid keys', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { json: page([{ ...item('1', 'started'), sequence_id: undefined }, item('2', 'started'), { ...item('3', 'started'), sequence_id: undefined, identifier: 'PP-3' }]) })
  const result = await listMyOpenItems(v1, 'slug', 'me')
  assert.equal(result.completeness, 'partial')
  assert.deepEqual(result.rows.map((x: any) => x.identifier), ['PP-2', 'PP-3'])
  assert.match(result.error ?? '', /unreadable/i)
})

test('v1 scan with only unreadable assigned items is partial', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { json: page([{ ...item('1', 'started'), sequence_id: undefined }]) })
  const result = await listMyOpenItems(v1, 'slug', 'me')
  assert.equal(result.completeness, 'partial')
  assert.deepEqual(result.rows, [])
})

test('v1 key lookup handles a Unicode project identifier', async () => {
  const fake = fakeFetch(() => ({ json: { id: 'x', project: 'p', sequence_id: 12 } }))
  const result = await getItem(v1, 'slug', 'p', '工具-12') as Record<string, unknown>
  assert.equal(result.identifier, '工具-12')
  assert.equal(decodeURIComponent(new URL(fake.calls[0].url).pathname), '/api/v1/workspaces/slug/work-items/工具-12/')
})

test('v1 UUID detail resolves its project identifier from projects-lite', async () => {
  fakeFetch((url) => url.pathname.endsWith('/projects-lite/') ? { json: page([{ id: 'p', identifier: 'PP' }]) } : { json: { id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', project: 'p', sequence_id: 12 } })
  const result = await getItem(v1, 'slug', 'p', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d') as Record<string, unknown>
  assert.equal(result.identifier, 'PP-12')
})

test('v1 detail uses identifier and UUID routes and expands parent', async () => {
  const fake = fakeFetch(() => ({ json: { id: 'x', name: 'x', sequence_id: 12, project: 'p', project_detail: { identifier: 'PP' } } }))
  await getItem(v1, 'slug', 'p', 'PP-12')
  await getItem(v1, 'slug', 'p', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d')
  await getItemByKey(v1, 'slug', 'PP-12')
  assert.deepEqual(fake.calls.map((c) => new URL(c.url).pathname), ['/api/v1/workspaces/slug/work-items/PP-12/', '/api/v1/workspaces/slug/projects/p/work-items/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d/', '/api/v1/workspaces/slug/work-items/PP-12/'])
  assert.ok(fake.calls.every((c) => new URL(c.url).searchParams.get('expand') === 'state,assignees,labels,parent'))
})
