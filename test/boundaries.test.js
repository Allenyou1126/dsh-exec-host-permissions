import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, local, remote, relay, scope, runtime } from './runtime.js'

test('empty configuration leaves a native remote workspace alone, even after plugin reload',async t=>{
  let probes=0
  const h=await setup(t,{lookup:async(_,path)=>{probes++;return path}})
  h.register('dev'); h.register('unrelated')
  const {agent}=await h.create()
  const project=remote('dev','/project')
  h.ctx.execHostPolicy.setAllowedHosts(agent.session,[project])
  await h.ctx.execHostPolicy.setCurrentHost(agent,project)
  await h.turn(agent)
  assert.equal(probes,0)
  await h.fiber.dispose()
  await h.install({})
  const state=await h.ctx.get('execHostPermissions').view(agent.id)
  assert.equal(state.block,null)
  assert.deepEqual(state.ready,['dev'])
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[project])
  assert.equal(probes,0)
})

test('activation in an existing unconfigured session does not deny native tools before its next step',async t=>{
  const h=await setup(t,{bare:true})
  const {agent}=await h.create()
  await h.turn(agent)
  await h.install({})
  assert.equal(h.ctx.tools.checkGuards({agent,definition:{host:'bound'}}),undefined)
  assert.deepEqual((await h.ctx.get('execHostPermissions').view(agent.id)).ready,['local'])
  const {agent:child}=await h.create({origin:'subagent',parentSession:agent.id,delegationDepth:1})
  await h.turn(child,relay(agent))
  assert.deepEqual(h.allowed(child),[local])
})

test('a closed fixed session cannot trust a replaced registration on resume',async t=>{
  const h = await setup(t,{config:{defaultHosts:['dev']}})
  const remove = h.register('dev')
  const first = await h.create()
  await h.turn(first.agent)
  await first.dispose()
  remove(); h.register('dev')
  const {agent} = await h.ctx.agents.resume({resumeSessionId:first.agent.id})
  await h.turn(agent,undefined,false)
  await h.save(agent,['dev'])
  await h.turn(agent)
})

test('idle changes inherited at actual cut even with identical concrete lists',async t=>{
  const h = await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const a = await h.create()
  await h.turn(a.agent)
  const {session} = a.agent
  const initial = session.seq-1
  await h.save(a.agent,['local','dev'])
  const fixed = session.seq-1
  assert.ok(fixed>initial)
  await h.save(a.agent,['local'])
  const narrow = session.seq-1
  await a.dispose()
  const data = await h.ctx.sessionData.open(session.id,{mode:'read'})
  h.register('qa')
  for (const [at, expected] of [[initial,[local,remote('dev'),remote('qa')]],[fixed,[local,remote('dev')]],[narrow,[local]]]) {
    const {agent} = await h.ctx.agents.createFromData(await data.fork(crypto.randomUUID(),{at}))
    await h.turn(agent)
    assert.deepEqual(h.allowed(agent),expected)
  }
  await data.close()
})

test('first rejection cannot fall back to wider native or global defaults on reload',async t=>{
  const h = await setup(t,{config:{defaultHosts:['dev']}})
  const {agent} = await h.create()
  await h.turn(agent,undefined,false)
  await h.fiber.dispose()
  await h.install({defaultHosts:['*']})
  await h.turn(agent,undefined,false)
})

test('stale edit before first send requires explicit confirmation',async t=>{
  const h = await setup(t,{config:{defaultHosts:['*']}})
  const {agent} = await h.create()
  const {revision}=await h.state(agent)
  h.register('dev')
  await assert.rejects(h.api.save(agent.id,revision,['local']),/stale/)
  await h.turn(agent,undefined,false)
})

test('native revocation and changing project directory supersede a cached target',async t=>{
  let valid=true
  const h = await setup(t,{config:{defaultHosts:['*']},lookup:async(_,path)=>{
    if(!valid) throw Error('gone')
    return path
  }})
  h.register('dev')
  const {agent}=await h.create()
  h.ctx.execHostPolicy.setAllowedHosts(agent.session,[remote('dev','/original')])
  await h.ctx.execHostPolicy.setCurrentHost(agent,remote('dev','/project'))
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[local,remote('dev','/project')])
  valid=false
  await h.turn(agent,undefined,false)
  valid=true
  h.ctx.execHostPolicy.setAllowedHosts(agent.session,[local])
  await h.turn(agent,undefined,false)
  assert.deepEqual(h.allowed(agent),[local])
})

test('external removal is not undone by wildcard expansion',async t=>{
  const h=await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const {agent}=await h.create()
  await h.turn(agent)
  h.ctx.execHostPolicy.setAllowedHosts(agent.session,[local])
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[local])
})

test('preset change during directory resolution cancels outdated save',async t=>{
  const wait = Promise.withResolvers(), entered=Promise.withResolvers()
  const h=await setup(t,{config:{defaultHosts:['*']},lookup:async()=>{entered.resolve();return wait.promise}})
  h.register('dev')
  const key={}
  const preset=scope.createScope(h.ctx,key)
  h.api.preset(preset.ctx,['local'])
  const {agent}=await h.create()
  const result=h.save(agent,null)
  await entered.promise
  scope.bindScopeParent(scope.scopeOf(agent.ctx),key)
  wait.resolve('/app')
  await assert.rejects(result,/stale/)
  assert.deepEqual(h.allowed(agent),[local])
  await preset.dispose()
})

test('relay limits survive sender task change, and child replies do not cause cycles',async t=>{
  const h=await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const {agent:parent}=await h.create()
  await h.turn(parent)
  const child=async()=> (await h.create({origin:'subagent',parentSession:parent.id,delegationDepth:1})).agent
  const a=await child(), b=await child(), c=await child()
  await h.turn(a,relay(parent)); await h.save(a,['local'])
  await h.turn(b,relay(a))
  c.inject(runtime('@deepseek-ai/dsh-llm').createUserMessage({source:relay(b),content:[{type:'text',text:'queued'}]}))
  await h.turn(b,relay(parent))
  await h.turn(c)
  assert.deepEqual(h.allowed(c),[local])
  await h.turn(parent,relay(c))
  assert.deepEqual(h.allowed(parent),[local])
})

test('a previously committed narrowed grant cannot be widened by a reused edit token',async t=>{
  const h=await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const {agent}=await h.create()
  const {revision}=await h.state(agent)
  await h.api.save(agent.id,revision,['local'])
  await assert.rejects(h.api.save(agent.id,revision,['*']),/stale/)
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[local])
  const result=await h.ctx.commands.execute(agent,'/exec-host-selection-receipt',[],new AbortController().signal)
  assert.equal(result.result.kind,'error')
  assert.deepEqual(h.allowed(agent),[local])
})

test('a delayed remote lookup cannot grant a new registration',async t=>{
  const entered=Promise.withResolvers(), result=Promise.withResolvers()
  const h=await setup(t,{lookup:()=>{entered.resolve();return result.promise}})
  const drop=h.register('dev')
  const {agent}=await h.create()
  const edit=h.save(agent,['dev'])
  await entered.promise
  drop(); h.register('dev'); result.resolve('/old')
  await assert.rejects(edit,/stale/)
  await h.api.drain()
  assert.deepEqual(h.allowed(agent),[local])
  await h.turn(agent,undefined,false)
})

test('a fork with no trusted cut cannot use a stale wildcard via restore-default',async t=>{
  const h=await setup(t,{config:{defaultHosts:['*']}})
  h.register('dev')
  const parent=await h.create()
  await h.turn(parent.agent)
  const session=parent.agent.session
  const early=session.snapshotEvents().find(e=>e.type==='user/message').seq
  await parent.dispose()
  const data=await h.ctx.sessionData.open(session.id,{mode:'read'})
  const {agent}=await h.ctx.agents.createFromData(await data.fork(crypto.randomUUID(),{at:early}),
    {agentOptions:{provider:'offline',model:'test'}})
  await data.close()
  await h.turn(agent,undefined,false)
  await assert.rejects(h.save(agent,null),/lineage/)
  await h.save(agent,['local'])
  await h.turn(agent)
  assert.deepEqual(h.allowed(agent),[local])
})
