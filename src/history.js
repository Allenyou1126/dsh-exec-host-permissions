import { defineDomain, domainTable, z } from './runtime.js'

const names = z.array(z.string().min(1)).min(1)
const policy = z.object({ from: z.enum(['manual','preset','global','native','inherited']), hosts: names })
const record = z.object({
  revision: z.string(), frozen: policy.nullable(), manual: names.nullable(), native: names,
  local: z.string(), workspace: z.string().nullable(), paths: z.record(z.string(), z.string()),
  pending: z.boolean(), started: z.boolean(), stale: z.array(z.string()),
  generations: z.record(z.string(),z.string()), external:names.nullable(), applied:names.nullable(),
})
const stamp = z.object({ id:z.string(), seq:z.number(), time:z.number() })
const spec = defineDomain({ name: 'exec_host_permissions', version: 1, tables: {
  sessions: domainTable(record), cuts: domainTable(stamp.extend({ record })),
} })

const receiptName = 'exec-host-selection-receipt'

/** Index Host-minted message IDs and user edit receipts, never model-authored content. */
export async function history(ctx) {
  const tickets = new WeakSet()
  ctx.commands.register({
    name:receiptName, description:'Execution host selection receipt (internal, read-only)', recordInput:false,
    handler:({signal}) => tickets.has(signal) ? {kind:'success'} : {kind:'error',text:'Use the host picker.'},
  })
  const index = await ctx.sessionProjections.register({
    key: 'execHostPermissionCut', stateVersion: 2,
    stateSchema: z.object({ inherited:z.number(), last:stamp.nullable(), pending:z.string().nullable(),
      paths:z.record(z.string(),z.string()) }),
    init: (_, inherited) => ({ inherited, last:null, pending:null, paths:{} }),
    apply(state, event) {
      const {type,seq,time,data} = event
      if (type === 'workspace-root/change' && data.host) {
        return {...state,paths:{...state.paths,[data.host.id]:data.host.cwd}}
      }
      if (seq >= state.inherited) return state
      if (type === 'command/run' && data.name === receiptName) return {...state,pending:data.commandId}
      if (type === 'command/done' && state.pending === data.commandId) {
        return {...state,pending:null,last:data.kind === 'success' ? {id:data.commandId,seq,time} : state.last}
      }
      if (type === 'assistant/message') return {...state,last:{ id:data.message.id, seq,time }}
      return state
    },
  })
  const db = await ctx.storageDomain.open(spec)
  const sessions = db.table('sessions')
  const cuts = db.table('cuts')
  const pending = new Map()
  return {
    read: id => sessions.get(id),
    write: (id, value) => sessions.put(id, value),
    close: () => db.close(),
    paths: session => index.stateOf(session).paths,
    async receipt(agent) {
      const {signal} = new AbortController()
      tickets.add(signal)
      const result = await ctx.commands.execute(agent,`/${receiptName}`,[],signal)
      if (result?.result.kind !== 'success') throw Error('incomplete')
      const event = agent.session.eventAt(agent.session.seq-1)
      if (event?.type !== 'command/done' || event.data.commandId !== result.commandId) throw Error('incomplete')
      return event
    },
    remember(event, record) {
      const id = event.type === 'command/done' ? event.data.commandId : event.data.message.id
      if (pending.has(id) || cuts.get(id)) return
      const job = cuts.put(id, { id, time:event.time, seq:event.seq, record })
        .finally(() => pending.delete(id))
      pending.set(id, job)
      return job
    },
    async fork(session) {
      const {last,pending:unfinished} = index.stateOf(session)
      if (!last || unfinished) return
      await pending.get(last.id)
      const cut = cuts.get(last.id)
      if (cut?.seq === last.seq && cut.time === last.time) return cut.record
    },
  }
}
