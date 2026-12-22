// Plane Community v1 uses project-scoped pages and a different cursor envelope.
import { type Conn, env, PlaneError, planeGet } from './http'
import type { ListOptions, ListResult } from './api'

type Row = Record<string, unknown>
const record = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
const string = (v: unknown): string => typeof v === 'string' ? v : ''
const LIMIT = 50
const DURATION = 90_000
const EXPAND = 'state,assignees,labels,parent'

/** Validate the workspace without consuming the list scan's request budget. */
export async function validateV1Workspace(conn: Conn, slug: string): Promise<void> {
  const body = record(await planeGet(conn, `/api/v1/workspaces/${encodeURIComponent(slug)}/projects-lite/`, { query: { per_page: '1000' } }))
  if (!Array.isArray(body.results) || typeof body.next_page_results !== 'boolean') throw new PlaneError('bad_response', 'Plane sent a malformed project page.')
  for (const raw of body.results) {
    const project = record(raw)
    if (!string(project.id) || !string(project.identifier)) throw new PlaneError('bad_response', 'Plane sent an unreadable project.')
  }
}

function normalize(raw: unknown, prefix = '', key = ''): Row {
  const row = record(raw)
  const project = record(row.project_detail)
  const projectPrefix = string(row.project_identifier) || string(project.identifier) || prefix
  const sequence = row.sequence_id
  const sequenceText = typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0 ? String(sequence) : typeof sequence === 'string' && /^\d+$/.test(sequence) ? sequence : ''
  const identifier = string(row.identifier) || key || (projectPrefix && sequenceText ? `${projectPrefix}-${sequenceText}` : '')
  return { ...row, identifier, project_id: string(row.project_id) || string(row.project) || string(project.id) }
}

export async function listV1(conn: Conn, slug: string, userId: string, options: ListOptions): Promise<ListResult> {
  const root = `/api/v1/workspaces/${encodeURIComponent(slug)}`
  const deadline = Math.min(options.deadline ?? Infinity, env.now() + DURATION)
  const limit = Math.max(0, Math.min(options.maxPages ?? LIMIT, LIMIT))
  let requests = 0
  let unreadable = 0
  const rows: Row[] = []
  const projects: Row[] = []
  const beforeAttempt = () => {
    if (requests >= limit || env.now() >= deadline) throw new PlaneError('timeout', 'The Community scan budget was exhausted.')
    requests++
  }
  const walk = async (path: string, query: Record<string, string>, consume: (rows: unknown[]) => void) => {
    const seen = new Set<string>()
    let cursor = ''
    for (;;) {
      const body = record(await planeGet(conn, path, { query: { ...query, ...(cursor ? { cursor } : {}) }, signal: options.signal, deadline, beforeAttempt }))
      if (!Array.isArray(body.results) || typeof body.next_page_results !== 'boolean') throw new PlaneError('bad_response', 'Plane sent a malformed page.')
      consume(body.results)
      if (!body.next_page_results) return
      const next = body.next_cursor
      if (typeof next !== 'string' || !next || seen.has(next)) throw new PlaneError('bad_response', 'Plane sent a repeated or malformed page cursor.')
      seen.add(next)
      cursor = next
    }
  }
  try {
    await walk(`${root}/projects-lite/`, { per_page: '1000' }, (results) => {
      for (const raw of results) {
        const project = record(raw)
        if (!string(project.id) || !string(project.identifier)) throw new PlaneError('bad_response', 'Plane sent an unreadable project.')
        if (!project.archived_at) projects.push(project)
      }
    })
    for (const project of projects) {
      const id = string(project.id)
      await walk(`${root}/projects/${encodeURIComponent(id)}/work-items/`, { per_page: '1000', expand: 'state,assignees,labels', order_by: '-updated_at' }, (results) => {
        for (const raw of results) {
          const row = record(raw)
          if (!Array.isArray(row.assignees)) throw new PlaneError('bad_response', 'Plane sent an item without assignee details.')
          const assigned = row.assignees.some((person) => (typeof person === 'string' ? person : string(record(person).id)) === userId)
          const group = string(record(row.state).group)
          if (assigned && group !== 'completed' && group !== 'cancelled') {
            const normalized = normalize(row, string(project.identifier))
            if (normalized.identifier) rows.push(normalized)
            else unreadable++
          }
        }
      })
    }
    rows.sort((a, b) => string(b.updated_at).localeCompare(string(a.updated_at)))
    return unreadable
      ? { rows, completeness: 'partial', error: `${unreadable} items were unreadable.` }
      : { rows, completeness: 'complete' }
  } catch (error) {
    if (rows.length === 0 || !(error instanceof PlaneError)) throw error
    rows.sort((a, b) => string(b.updated_at).localeCompare(string(a.updated_at)))
    return { rows, completeness: 'partial', error: error.message }
  }
}

export async function detailV1(conn: Conn, slug: string, projectId: string | undefined, id: string, signal?: AbortSignal): Promise<unknown> {
  const root = `/api/v1/workspaces/${encodeURIComponent(slug)}`
  const byKey = !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  const path = byKey ? `${root}/work-items/${encodeURIComponent(id)}/` : `${root}/projects/${encodeURIComponent(projectId ?? '')}/work-items/${encodeURIComponent(id)}/`
  const raw = await planeGet(conn, path, { query: { expand: EXPAND }, signal })
  let prefix = ''
  const row = record(raw)
  if (!byKey && !string(row.identifier) && !string(row.project_identifier) && !string(record(row.project_detail).identifier)) {
    const deadline = env.now() + DURATION
    let attempts = 0
    let cursor = ''
    const seen = new Set<string>()
    for (;;) {
      const body = record(await planeGet(conn, `${root}/projects-lite/`, {
        query: { per_page: '1000', ...(cursor ? { cursor } : {}) }, signal, deadline,
        beforeAttempt: () => { if (attempts++ >= LIMIT || env.now() >= deadline) throw new PlaneError('timeout', 'The Community project lookup budget was exhausted.') }
      }))
      if (!Array.isArray(body.results) || typeof body.next_page_results !== 'boolean') throw new PlaneError('bad_response', 'Plane sent a malformed project page.')
      const project = body.results.map(record).find((p: Row) => p.id === projectId)
      if (project) { prefix = string(project.identifier); break }
      if (!body.next_page_results) break
      if (typeof body.next_cursor !== 'string' || !body.next_cursor || seen.has(body.next_cursor)) throw new PlaneError('bad_response', 'Plane sent a repeated or malformed page cursor.')
      cursor = body.next_cursor
      seen.add(cursor)
    }
    if (!prefix) throw new PlaneError('bad_response', 'Plane did not identify the item project.')
  }
  return normalize(raw, prefix, byKey ? id : '')
}
