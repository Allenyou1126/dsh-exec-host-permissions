import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, local, remote, relay, scope, runtime } from './runtime.js'

test('omitted config keeps native defaults distinct from invalid empty selection', async () => {
  const {Config} = await import('../index.js')
  assert.equal(Config({}).defaultHosts, undefined)
  assert.throws(() => Config({defaultHosts:[]}))
  assert.deepEqual(Config({defaultHosts:['*']}).defaultHosts,['*'])
})

test('preview does not connect; first request commits a dynamic grant and registration changes update it', async t => {
  const seen = []
  const h = await setup(t, {config:{defaultHosts:['*']},lookup:async id => { seen.push(id); return `/home/${id}` }})
  const remove = h.register('dev')
  const {agent} = await h.create()
  assert.equal((await h.state(agent)).from, 'global')
  assert.deepEqual(seen, [])
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent), [local,remote('dev')])
  remove()
  assert.ok(h.ctx.tools.checkGuards({agent,definition:{host:'bound'},host:{id:'dev'}}))
  h.register('qa')
  await h.api.drain()
  assert.deepEqual(h.allowed(agent), [local,remote('qa')])
  assert.equal(h.ctx.tools.checkGuards({agent,definition:{host:'bound'},host:{id:'qa',cwd:'/home/qa'}}), undefined)
})

test('manual selection wins across scope changes; reset after reload uses the frozen preset', async t => {
  const h = await setup(t, {config:{defaultHosts:['*']}})
  const key = {}
  const preset = scope.createScope(h.ctx, key)
  h.api.preset(preset.ctx, ['dev'])
  h.register('dev'); h.register('qa')
  const { agent } = await h.create()
  const initial = await h.state(agent)
  await h.save(agent, ['local'])
  const link = scope.bindScopeParent(scope.scopeOf(agent.ctx), key)
  assert.equal((await h.state(agent)).from, 'manual')
  await assert.rejects(h.api.save(agent.id, initial.revision, ['*']), /stale/)
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent), [local])
  link.rebind({})
  await h.fiber.dispose()
  await h.install({defaultHosts:['qa']})
  const api = h.ctx.get('execHostPermissions')
  await api.save(agent.id, (await api.view(agent.id)).revision, null)
  assert.deepEqual(h.allowed(agent), [remote('dev')])
  await preset.dispose()
})

test('remote workspace cannot silently gain local; missing workspace or invalid directory blocks requests', async t => {
  const h = await setup(t, {config:{defaultHosts:['local']}, lookup:async (_,dir) => {
    if (dir === '/gone') throw Error('no such project')
    return dir ?? '/home/test'
  }})
  const drop = h.register('dev')
  async function workspace(cwd) {
    const {agent} = await h.create()
    const host = remote('dev',cwd)
    h.ctx.execHostPolicy.setAllowedHosts(agent.session,[host])
    await h.ctx.execHostPolicy.setCurrentHost(agent,host)
    return agent
  }
  const agent = await workspace('/project')
  assert.equal((await h.state(agent)).block,'workspace')
  await h.turn(agent, undefined, false)
  assert.deepEqual(h.allowed(agent),[remote('dev','/project')])
  const second = await workspace('/project')
  await h.save(second,['*'])
  await h.turn(second)
  assert.deepEqual(h.allowed(second),[local,remote('dev','/project')])
  const bad = await workspace('/gone')
  await assert.rejects(h.save(bad,['*']),/workspace/)
  drop()
  await h.turn(second, undefined, false)
})

test('a fixed and a dynamic fork at identical host lists inherit the rule at the cut', async t => {
  const h = await setup(t, {config:{defaultHosts:['*']}})
  h.register('dev')
  const parent = await h.create()
  const {session} = parent.agent
  await h.turn(parent.agent)
  const first = session.snapshotEvents().at(-1).seq
  await h.save(parent.agent,['local','dev'])
  await h.turn(parent.agent)
  const second = session.snapshotEvents().at(-1).seq
  await parent.dispose()
  await h.api.drain()
  const data = await h.ctx.sessionData.open(session.id,{mode:'read'})
  const fork = async at => (await h.ctx.agents.createFromData(await data.fork(crypto.randomUUID(),{at}))).agent
  const dynamic = await fork(first)
  const fixed = await fork(second)
  await data.close()
  h.register('build')
  await h.turn(dynamic); await h.turn(fixed)
  assert.deepEqual(h.allowed(dynamic),[local,remote('build'),remote('dev')])
  assert.deepEqual(h.allowed(fixed),[local,remote('dev')])
  const resumed = await h.ctx.agents.resume({resumeSessionId:session.id})
  await h.turn(resumed.agent)
  assert.deepEqual(h.allowed(resumed.agent),h.allowed(fixed))
})

test('continuations respect live ancestor and sender ceilings; an empty intersection is refused', async t => {
  const h = await setup(t, {config:{defaultHosts:['*']}})
  h.register('dev')
  const {agent: parent} = await h.create()
  await h.turn(parent)
  const {agent: child} = await h.create({origin:'subagent',parentSession:parent.id,delegationDepth:1})
  await h.turn(child, relay(parent))
  h.register('qa')
  await h.api.drain()
  assert.deepEqual(h.allowed(child),[local,remote('dev'),remote('qa')])
  await h.save(parent,['local'])
  await h.turn(child, relay(parent))
  assert.deepEqual(h.allowed(child),[local])
  const {agent: grandchild} = await h.create({origin:'subagent',parentSession:child.id,delegationDepth:2})
  await h.turn(grandchild,relay(child))
  assert.deepEqual(h.allowed(grandchild),[local])
  const {agent: other} = await h.create()
  await h.save(other,['dev']); await h.turn(other)
  await h.turn(grandchild,relay(other),false)
  assert.ok(h.ctx.tools.checkGuards({agent:grandchild,definition:{host:'bound'}}))
})

test('simultaneous saves and activity cannot override an in-flight edit', async t => {
  const pending = Promise.withResolvers()
  const h = await setup(t,{lookup:()=>pending.promise})
  h.register('dev')
  const {agent} = await h.create()
  const {revision} = await h.state(agent)
  const a = h.api.save(agent.id,revision,['dev'])
  await assert.rejects(h.api.save(agent.id,revision,['*']),/busy|stale/)
  assert.ok(h.ctx.tools.checkGuards({agent, definition:{host:'bound'}}))
  pending.resolve('/app')
  await a
  assert.deepEqual(h.allowed(agent),[remote('dev','/app')])
  h.ctx.on('workspace/session-activity', async () => [{kind:'job'}])
  await assert.rejects(h.save(agent,['*']),/busy/)
})

test('passive IM input cannot mask real activity, a queued turn, or another pending input', async t=>{
  const h=await setup(t)
  const {createUserMessage}=runtime('@deepseek-ai/dsh-llm')
  const im=()=>createUserMessage({source:{kind:'im',form:'relay'},content:[{type:'text',text:'IM'}]})
  const {agent}=await h.create()
  agent.inject(im())
  const blocked=async()=>{
    assert.equal((await h.state(agent)).busy,true)
    await assert.rejects(h.save(agent,['local']),/busy/)
  }
  for(const kind of ['turn','job','subagent','approval']) {
    const stop=h.ctx.on('workspace/session-activity',async(_,next)=>[{kind},...await next()])
    await blocked()
    await stop()
  }
  const queued=im()
  agent.send(queued,'next-turn',false)
  await blocked()
  agent.inbox.remove(queued.id)
  agent.inject(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'pending'}]}))
  await blocked()
})

test('a real IM turn with a pending IM message still refuses writes',async t=>{
  const h=await setup(t)
  const {agent}=await h.create()
  const entered=Promise.withResolvers(), release=Promise.withResolvers()
  h.ctx.on('agent/request-finish',async(_,next)=>{entered.resolve();await release.promise;return next()})
  const source={kind:'im',form:'relay'}
  const running=h.turn(agent,source)
  await entered.promise
  try {
    agent.inject(runtime('@deepseek-ai/dsh-llm').createUserMessage({source,content:[{type:'text',text:'IM'}]}))
    assert.equal((await h.state(agent)).busy,true)
    await assert.rejects(h.save(agent,['local']),/busy/)
    agent.inbox.clear()
  } finally {release.resolve();await running}
})

test('a failed narrowing cannot silently run under an older broad grant', async t => {
  let down = false
  const h = await setup(t,{config:{defaultHosts:['*']}, lookup:async () => {
    if (down) throw Error('offline')
    return '/app'
  }})
  h.register('dev')
  const {agent} = await h.create()
  await h.turn(agent)
  down = true
  await assert.rejects(h.save(agent,['dev']),/empty/)
  await h.turn(agent, undefined, false)
  assert.ok(h.ctx.tools.checkGuards({agent, definition:{host:'bound'}}))
})

test('a sender cannot widen an already queued delegation by gaining another host', async t => {
  const h = await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const {agent:sender} = await h.create()
  const {agent:target} = await h.create()
  await h.save(sender,['local']); await h.turn(sender)
  await h.turn(target)
  const {createUserMessage} = (await import('./runtime.js')).runtime('@deepseek-ai/dsh-llm')
  target.inject(createUserMessage({source:relay(sender),content:[{type:'text',text:'later'}]}))
  await h.save(sender,['*'])
  await h.turn(target)
  assert.deepEqual(h.allowed(target),[local])
  await h.turn(target)
  assert.deepEqual(h.allowed(target),[local,remote('dev')])
})

test('fixed grants stay closed across same-name replacement until reselected', async t => {
  const h = await setup(t,{config:{defaultHosts:['dev']}})
  const remove = h.register('dev')
  const {agent} = await h.create()
  await h.turn(agent)
  remove(); h.register('dev')
  await h.api.drain()
  assert.ok(h.ctx.tools.checkGuards({agent, definition:{host:'bound'},host:remote('dev')}))
  assert.equal((await h.state(agent)).block,'empty')
  await h.save(agent,['dev'])
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[remote('dev')])
})

test('unavailable host does not suppress other ready grants or fall back to local', async t => {
  const h = await setup(t,{config:{defaultHosts:['dev','qa']},lookup:async id => {
    if (id === 'qa') throw Error('private')
    return '/home/dev'
  }})
  h.register('dev'); h.register('qa')
  const {agent} = await h.create()
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[remote('dev')])
  assert.deepEqual((await h.state(agent)).errors,[{id:'qa',error:'unavailable'}])
  assert.ok(h.ctx.tools.checkGuards({agent, definition:{host:'bound'}}))
})

test('bundle entry registers scoped defaults while the Host alone owns writes and guards', async t => {
  const h = await setup(t,{bare:true})
  const plugin = await import('../index.js')
  const root = h.ctx.plugin(plugin,{defaultHosts:['*']})
  await root.await()
  const api = h.ctx.get('execHostPermissions')
  const key = {}
  const preset = scope.createScope(h.ctx,key)
  await preset.ctx.plugin(plugin,{defaultHosts:['local']}).await()
  const {agent} = await h.create()
  scope.bindScopeParent(scope.scopeOf(agent.ctx),key)
  assert.equal((await api.view(agent.id)).from,'preset')
  assert.equal((await api.view((await h.create()).agent.id)).from,'global')
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[local])
  await preset.dispose()
  await root.dispose()
  assert.equal(h.ctx.get('execHostPermissions'),undefined)
})

test('the DSH tool pipeline blocks a prepared remote call after same-name replacement', async t => {
  const h = await setup(t,{config:{defaultHosts:['dev']}})
  const remove = h.register('dev')
  const {agent} = await h.create()
  const {defineTool} = runtime('@deepseek-ai/dsh-tools')
  h.ctx.tools.register(defineTool({ name:'show_host',host:'bound',description:'report actual execution target',
    parameters:{}, output:{schema:{type:'string'}, render:(_,text)=>[{type:'text',text}]},
    execute:async (_,e)=>`executed:${e.host?.id ?? 'local'}` }))
  await h.turn(agent)
  const call = async args => JSON.stringify(await h.ctx.tools.execute({agent,signal:new AbortController().signal,
    calls:[{type:'tool-call',name:'show_host',id:crypto.randomUUID(),arguments:JSON.stringify(args)}]}))
  assert.match(await call({host:'dev'}), /executed:dev/)
  assert.doesNotMatch(await call({}), /executed:/)
  remove(); h.register('dev')
  assert.doesNotMatch(await call({host:'dev'}), /executed:/)
})
