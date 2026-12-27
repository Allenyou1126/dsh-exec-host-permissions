export function rule(value) {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length ||
      (value.includes('*') && value.length !== 1) || value.some(id =>
        typeof id !== 'string' || !id || id.trim() !== id || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(id))) {
    throw new Error('Expected a nonempty list of unique host names or ["*"]')
  }
  return [...value].sort()
}

export function choose({ manual, preset, global, native }) {
  for (const [from, hosts] of Object.entries({ manual, preset, global, native })) {
    if (hosts !== undefined) return { from, hosts: rule(hosts) }
  }
  throw new Error('Missing native policy')
}

/** Expand intent only against this registry, never against a cached or inherited list. */
export function plan(hosts, local, handles, workspace = null, ceilings = []) {
  if (local === '*' || handles.includes(local) || handles.includes('*')) throw new Error('Reserved host name')
  const all = [local, ...handles.toSorted()]
  rule(all)
  const fixed = rule(hosts)
  const wanted = new Set(fixed[0] === '*' ? all : fixed)
  const targets = all.filter(id => wanted.has(id) && ceilings.every(list => list.includes(id)))
  const missing = [...wanted].filter(id => !all.includes(id))
  const block = workspace && !targets.includes(workspace) ? 'workspace' : targets.length ? null : 'empty'
  return { targets, missing, block }
}
