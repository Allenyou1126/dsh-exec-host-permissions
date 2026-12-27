import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { choose, plan, rule } from './rules.js'
import { DirectoryPool } from './directory.js'
import { history } from './history.js'
import { ExecHostFiles, scopeOf, scopeChainOf } from './runtime.js'

export const inject = ['agents','sessions','sessionProjections','storageDomain','execHosts','execHostPolicy','tools','commands']

function directoryLookup(registry) {
  const access = new ExecHostFiles(registry)
  return async (id, path, signal) => {
    const handle = registry.handle(id)
    const requested = path ?? (await registry.capabilities(handle, {signal})).home
    const files = access.files(handle)
    const resolved = await files.resolve(requested, {signal})
    if ((await files.stat(resolved, signal))?.type !== 'directory') throw Error('directory')
    const cwd = files.processPath(resolved)
    if (path !== undefined && cwd !== path) throw Error('directory changed')
    return cwd
  }
}

const ids = (entries, local) => entries.map(h => h.kind === 'local' ? local : h.id)
const copy = value => structuredClone(value)
const failure = reason => { throw new Error(reason) }

export async function mount(ctx, config, lookup = directoryLookup(ctx.execHosts)) {
  const global = config.defaultHosts === undefined ? undefined : rule(config.defaultHosts)
  const store = await history(ctx)
  const policy = ctx.execHostPolicy
  const local = policy.localAlias
  const agents = ctx.agents
  const pool = new DirectoryPool(lookup)
  const presets = new WeakMap()
  const active = new Map()
  const jobs = new Set()
  let epoch = 0
  let handles = []
  let closed = false
  const track = job => {
    jobs.add(job)
    job.then(() => jobs.delete(job), () => jobs.delete(job))
    return job
  }
  async function drain() { while (jobs.size) await Promise.allSettled([...jobs]) }
  function owned(s) { return !closed && active.get(s.agent.id) === s }
  function current(id) {
    const agent = agents.get(id)
    if (!agent || closed) failure('unknown')
    return active.get(id) ?? attach(agent)
  }
  function attach(agent) {
    const session = agent.session
    const saved = copy(store.read(agent.id))
    const s = {agent, record:saved, fresh:agents.turnBoundaryOf(session).lastTurn === 0,
      busy:false, queue:Promise.resolve(), problem:saved?.pending ? 'incomplete' : null,
      ready:new Map(), errors:[], senders:new Set(), inbox:new Map(), limits:[], turn:null, version:randomUUID()}
    active.set(agent.id, s)
    return s
  }
  function baseline(s) {
    if (s.record) return s.record
    const session = s.agent.session
    const hosts = policy.allowedHosts(session)
    const selected = policy.currentHost(session)
    const workspace = selected.kind === 'exec-host' && hosts.length === 1 ? selected.id : null
    const native = ids(hosts,local)
    return { native, local, workspace, revision:s.version, pending:false, manual:null,
      generations:{}, external:null, applied:null,
      frozen:s.fresh ? null : { from:'native', hosts:native }, started:!s.fresh, stale:[],
      paths:{...Object.fromEntries(hosts.filter(h => h.kind === 'exec-host').map(h => [h.id,h.cwd])),
        ...store.paths(session)} }
  }
  function defaults(s, initial) {
    if (initial.frozen) return initial.frozen
    const key = scopeChainOf(scopeOf(s.agent.ctx)).find(k => presets.has(k))
    return choose({preset:presets.get(key), global, native:initial.native})
  }
  function selection(s, r) {
    if (r.local !== local) failure('alias')
    return r.manual ? {from:'manual',hosts:rule(r.manual)} : defaults(s,r)
  }
  // A native-only session belongs to DSH. In particular, installing the bundle
  // mid-turn must not require a new pre-step before a local tool can run.
  function nativeOnly(s) {
    if (s.busy || s.problem || s.record?.pending || s.record?.manual || s.record?.applied ||
        s.limits.length || s.senders.size) return false
    const header = s.agent.session.header
    if (header.isSeeded || header.origin === 'subagent') return false
    return defaults(s,baseline(s)).from === 'native'
  }
  function revision(s) {
    const r = baseline(s)
    return JSON.stringify([s.version, r.revision, epoch, defaults(s,r)])
  }
  function links(s) {
    const parent = s.agent.session.header.origin === 'subagent' ? s.agent.session.header.parentSession : undefined
    return new Set(parent ? [parent, ...s.senders] : s.senders)
  }
  function ceilings(s, seen) {
    const limits = [...links(s)].map(id => effective(active.get(id), seen))
    if (s.record?.external) limits.push(s.record.external)
    for (const grant of s.limits) {
      // Registry changes follow a wildcard, but later manual broadening is not retroactive.
      const source = active.get(grant?.id)
      if (!grant || source?.record?.revision !== grant.revision || source.turn !== grant.turn || grant.reply) {
        limits.push(grant?.targets ?? [])
      }
    }
    return limits
  }
  function effective(s, seen = new Set()) {
    if (!s || !owned(s) || s.problem || s.busy || s.record?.pending || seen.has(s)) return []
    const actual = ids(policy.allowedHosts(s.agent.session),local)
    if (nativeOnly(s)) return actual.filter(id => id === local || handles.includes(id))
    const next = new Set(seen).add(s)
    const limits = ceilings(s,next)
    return actual.filter(id => s.ready.has(id) && limits.every(limit => limit.includes(id)) &&
      (id === local || pool.generation(id) === s.ready.get(id).generation))
  }
  function resolvePlan(s,r) {
    const chosen = selection(s,r)
    const limits = ceilings(s,new Set([s]))
    const usable = chosen.hosts[0] === '*' ? handles : handles.filter(id => !r.stale.includes(id) &&
      (!Object.hasOwn(r.generations,id) || r.generations[id] === pool.generation(id)))
    return { ...plan(chosen.hosts,local,usable,r.workspace,limits), ...chosen }
  }
  function enqueue(s, work) {
    const job = s.queue.then(async () => {
      if (!owned(s)) failure('disposed')
      return work()
    })
    s.queue = job.catch(() => {})
    return track(job)
  }
  async function inherit(s) {
    if (s.record) return
    const session = s.agent.session
    const parentId = session.header.parentSession
    let source
    if (session.header.origin === 'subagent') {
      const parent = active.get(parentId)
      source = parent?.record ?? store.read(parentId)
      // A parent already running at activation has no plugin history. Inherit
      // its concrete native ceiling only, never infer a dynamic grant.
      if (!source && parent && nativeOnly(parent)) {
        const r = baseline(parent)
        source = {...r, started:true, frozen:{from:'native',hosts:r.native}}
      }
    }
    else if (session.header.isSeeded) source = await store.fork(session)
    else return
    if (!source || source.pending || !source.frozen) {
      s.problem = 'lineage'
      return
    }
    s.record = { ...copy(source), revision:randomUUID(), manual:null, applied:null,
      frozen:{from:'inherited', hosts:source.manual ?? source.frozen.hosts} }
    await store.write(s.agent.id,s.record)
  }
  async function refresh(s, { start = false, manual, retry = false } = {}) {
    await inherit(s)
    if (!owned(s)) failure('disposed')
    if (s.problem === 'lineage' && !manual) failure('lineage')
    const r = copy(baseline(s))
    if (r.pending && manual === undefined) failure('incomplete')
    const session = s.agent.session
    const original = policy.allowedHosts(session)
    if (s.problem === 'lineage' && manual) r.frozen = {from:'manual', hosts:manual}
    const currentDefaults = defaults(s,r)
    const scope = scopeChainOf(scopeOf(s.agent.ctx))
    const snapshot = epoch
    function check() {
      if (!owned(s) || epoch !== snapshot || !isDeepStrictEqual(policy.allowedHosts(session),original)) failure('stale')
      const now = scopeChainOf(scopeOf(s.agent.ctx))
      if (scope.length !== now.length || scope.some((key,i) => key !== now[i]) ||
          !isDeepStrictEqual(defaults(s,baseline(s)),currentDefaults)) failure('stale')
      if (manual !== undefined && !idle(s)) failure('busy')
    }
    const actual = ids(original,local)
    if (r.applied && r.applied.some(id => !actual.includes(id))) {
      r.external = actual
      s.record.external = actual
      await store.write(s.agent.id,s.record)
    }
    if (start && !r.started) {
      r.frozen = currentDefaults
      r.started = true
      // A denied first request still consumes a turn. Remember its real defaults before checking availability.
      s.record = copy(r)
      await store.write(s.agent.id,r)
    }
    if (manual === undefined && nativeOnly(s)) return
    let receipt
    if (manual !== undefined) {
      r.manual = manual
      r.stale = []
      r.generations = {}
      // Persist intent before remote work. A failed narrowing must survive restart as blocked.
      s.record = {...r, revision:randomUUID(), pending:true}
      await store.write(s.agent.id,s.record)
      check()
      receipt = await store.receipt(s.agent)
    }
    check()
    const routed = store.paths(session)
    for (const id of Object.keys(r.generations)) {
      if (pool.generation(id) === r.generations[id]) continue
      if (!r.stale.includes(id)) r.stale.push(id)
      if (id !== r.workspace) delete r.paths[id]
    }
    const decision = resolvePlan(s,r)
    if (decision.block) failure(decision.block)
    const ready = new Map()
    const errors = decision.missing.map(id => ({id, error:r.stale.includes(id) ? 'reselect' : 'removed'}))
    const entries = await Promise.all(decision.targets.map(async id => {
      if (id === local) {
        ready.set(id,{})
        return {kind:'local'}
      }
      const generation = pool.generation(id)
      const path = Object.hasOwn(routed,id) ? routed[id] : Object.hasOwn(r.paths,id) ? r.paths[id] : undefined
      const old = s.ready.get(id)
      const result = !retry && old?.generation === generation && !path
        ? old : await pool.resolve(id,path)
      if (result.error) { errors.push({id,error:result.error}); return }
      Object.defineProperty(r.generations,id,{value:generation,enumerable:true,configurable:true,writable:true})
      ready.set(id,{generation,cwd:result.cwd})
      return {kind:'exec-host',id,cwd:result.cwd}
    }))
    const allowed = entries.filter(Boolean)
    check()
    s.errors = errors
    if (r.workspace && !ready.has(r.workspace)) failure('workspace')
    if (!allowed.length) failure('empty')
    r.applied = ids(allowed,local)
    const changed = !s.record || manual !== undefined || !isDeepStrictEqual(s.record, r)
    if (changed && manual === undefined) {
      // A wildcard's membership changed, not the user's intent or delegation revision.
      s.record = {...r,pending:true}
      await store.write(s.agent.id,s.record)
    }
    check()
    policy.setAllowedHosts(session,allowed)
    if (!isDeepStrictEqual(policy.allowedHosts(session),allowed)) failure('incomplete')
    if (changed) {
      if (manual !== undefined) r.revision = s.record.revision
      r.pending = false
      await ctx.sessions.flush(session)
      await store.write(s.agent.id,r)
      if (receipt) await store.remember(receipt,copy(r))
    }
    s.record = r
    s.ready = ready
    s.problem = null
  }
  function syncRegistry() {
    epoch++
    const previous = handles
    handles = ctx.execHosts.list().map(h => h.handle).sort()
    const removed = previous.filter(id => !handles.includes(id))
    pool.sync(handles)
    const updates = new Map()
    function update(s, visiting) {
      if (!s?.record || visiting.has(s) || nativeOnly(s)) return
      if (updates.has(s)) return updates.get(s)
      const path = new Set(visiting).add(s)
      const parents = [...links(s)].map(id => update(active.get(id),path))
      for (const id of removed) {
        s.ready.delete(id)
        if (!s.record.stale.includes(id)) s.record.stale.push(id)
        if (id !== s.record.workspace) delete s.record.paths[id]
      }
      const task = track(enqueue(s, async () => {
        await Promise.all(parents)
        if (removed.length) await store.write(s.agent.id,s.record)
        if (s.record.started || s.record.manual) await refresh(s)
      }).catch(err => { if (owned(s)) s.problem = reason(err) }))
      updates.set(s,task)
      return task
    }
    for (const s of active.values()) update(s,new Set())
  }
  function idle(s) {
    const {agent} = s
    if (agent.status !== 'idle' || agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null ||
        agent.inbox.nextTurn.length) return false
    // IM inject queues context for the next step without waking the agent.
    // A live steer is covered by the running/open-turn checks above.
    return agent.inbox.nextStep.every(({source}) => source.kind === 'im' && source.form === 'relay')
  }
  async function occupied(s) {
    if (!idle(s)) return true
    const activity = await ctx.waterfall('workspace/session-activity', {sessionId:s.agent.id},async () => [])
    return activity.some(a => a.kind !== 'schedule') || !idle(s)
  }
  async function view(id) {
    const s = current(id)
    if (!s.record && !s.busy && (s.agent.session.header.isSeeded || s.agent.session.header.origin === 'subagent')) {
      await enqueue(s, () => inherit(s))
    }
    const busy = s.busy || await occupied(s)
    if (!owned(s)) failure('disposed')
    const r = baseline(s)
    const decision = resolvePlan(s,r)
    return copy({revision:revision(s), local, hosts:ctx.execHosts.list(), manual:r.manual,
      from:decision.from, selected:decision.hosts, defaults:defaults(s,r), workspace:r.workspace,
      ready:effective(s), missing:decision.missing, errors:s.errors, busy, block:s.problem ?? decision.block})
  }
  async function save(id, expected, hosts) {
    const s = current(id)
    if (s.busy || !idle(s)) failure('busy')
    const stale = expected !== revision(s)
    const manual = hosts === null ? null : rule(hosts)
    const unknown = manual?.some(name => name !== local && name !== '*' && !handles.includes(name))
    if (stale || unknown) {
      // An obsolete client must not overwrite a newer choice. Lock an unconfirmed default before first use.
      if (s.fresh && !s.record?.manual && !s.record?.started) {
        s.record = {...baseline(s),pending:true}
        s.problem = 'incomplete'
        await store.write(s.agent.id,s.record)
      }
      failure(stale?'stale':'unknown')
    }
    s.busy = true
    try {
      await enqueue(s,async () => {
        if (await occupied(s)) failure('busy')
        if (revision(s) !== expected) failure('stale')
        await refresh(s,{manual,retry:true})
      })
    } catch (err) {
      s.problem = reason(err)
      throw err
    } finally { s.busy = false }
    return view(id)
  }
  function preset(owner, hosts) {
    const key = scopeOf(owner)
    if (!key || presets.has(key)) failure('Invalid or duplicate preset scope')
    const names = rule(hosts)
    owner.effect(() => { presets.set(key,names); return () => presets.delete(key) })
  }
  syncRegistry()
  ctx.on('exec-hosts/change',syncRegistry)
  ctx.on('agent/created',({agent}) => { attach(agent) })
  ctx.on('agent/disposed',({agent}) => { if (active.get(agent.id)?.agent === agent) active.delete(agent.id) })
  for (const agent of agents.list()) attach(agent)
  ctx.on('session/event',(session,event) => {
    const s = active.get(session.id)
    if (!s || s.agent.session !== session || event.type !== 'assistant/message' || !s.record || s.problem) return
    const job = store.remember(event, copy(s.record))
    if (job) track(job.catch(() => { s.problem = 'lineage' }))
  })
  ctx.on('agent/inbox/inserted', ({agent,message}) => {
    if (message.source.kind !== 'agent-message') return
    const id = message.source.senderSessionId
    const sender = active.get(id)
    const target = active.get(agent.id)
    if (sender && target && (sender.record || nativeOnly(sender))) {
      const targets = effective(sender)
      const reply = links(sender).has(agent.id)
      target.inbox.set(message.id,{id, revision:sender.record?.revision ?? sender.version, turn:sender.turn, targets, reply})
    }
  })
  ctx.on('agent/inbox/discarded', ({agent,message}) => { active.get(agent.id)?.inbox.delete(message.id) })
  ctx.on('agent/pre-step', async ({agent, messages, turn}, next) => {
    const s = current(agent.id)
    if (s.busy || s.record?.pending || s.problem === 'incomplete') return {kind:'reject'}
    if (s.turn !== turn) { s.turn = turn; s.senders.clear(); s.limits = [] }
    for (const {source,id} of messages) if (source.kind === 'agent-message') {
      const grant = s.inbox.get(id)
      if (!grant?.reply) s.senders.add(source.senderSessionId)
      s.limits.push(grant)
      s.inbox.delete(id)
    }
    try {
      await enqueue(s, () => refresh(s,{start:true}))
      if (!effective(s).length) failure('empty')
    } catch (err) {
      s.problem = reason(err)
      return {kind:'reject'}
    }
    return next()
  })
  ctx.tools.guard(({agent,definition,host,arguments:args,name}) => {
    if (!agent) return
    const s = active.get(agent.id)
    if (!s || s.agent !== agent) return 'Execution host policy unavailable'
    if (nativeOnly(s)) return
    if (definition?.host === 'independent') return
    const targets = effective(s)
    if (definition?.host === 'explicit') {
      if (name === 'change_host' && targets.includes(args?.host)) return
      return 'Explicit execution target is not authorized'
    }
    const id = host?.id ?? local
    if (!targets.includes(id) || (host && s.ready.get(id)?.cwd !== host.cwd)) return 'Execution target not authorized'
  })
  const api = { view, save, preset, drain }
  ctx.provide('execHostPermissions', api)
  ctx.effect(() => async () => {
    closed = true
    pool.dispose()
    await drain()
    await store.close()
  })
  return api
}

function reason(error) {
  return ['empty','workspace','stale','lineage','busy','alias'].includes(error?.message) ? error.message : 'incomplete'
}
