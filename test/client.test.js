import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { setup, runtime } from './runtime.js'

const headers = {'Content-Type':'application/json','X-DSH-Host-Selection':'1'}
async function web(t) {
  const h = await setup(t,{bare:true})
  await h.ctx.plugin(runtime('@deepseek-ai/dsh-client-connection')).await()
  const plugin = await import('../index.js')
  const fiber = h.ctx.plugin(plugin)
  await fiber.await()
  const {agent} = await h.create()
  const route = h.ctx.connection.createSharedFetchHandler('/api')
  const fetch = (path,init,kind='owner') => route.fetch(new Request(new URL(path,'http://localhost/'),init),{principal:{kind}})
  const call = (body,kind,custom = headers) => fetch('api/exec-host-permissions/state',{
    method:'POST',headers:custom,body:JSON.stringify({sessionId:agent.id,...body}),
  },kind)
  return { ...h, agent, fiber, fetch, call }
}

test('real DSH exact route only accepts owner, explicit JSON and the current revision', async t => {
  const {call, fiber, register, agent, allowed} = await web(t)
  register('private-dev')
  const denied = await call({op:'view'},'viewer')
  assert.equal(denied.status,403)
  assert.doesNotMatch(await denied.text(),/private-dev/)
  assert.equal((await call({op:'view'},'owner',{})).status,400)
  const response = await call({op:'view'})
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'no-store')
  const {revision} = await response.json()
  const save = {op:'save',revision,hosts:['local']}
  assert.equal((await call(save,'viewer')).status,403)
  assert.equal((await call({...save,hosts:[]})).status,400)
  assert.equal((await call({...save,hosts:['not-registered']})).status,400)
  assert.equal((await call({...save,admin:true})).status,400)
  assert.equal((await call(save)).status,200)
  assert.equal((await call({...save,hosts:['*']})).status,409)
  assert.deepEqual(allowed(agent),[{kind:'local'}])
  await fiber.dispose()
  assert.equal((await call({op:'view'})).status,404)
})

async function browser(t) {
  const webHost = await web(t)
  const dom = new JSDOM('<div id="root"></div>',{url:'http://localhost/',runScripts:'outside-only'})
  const {window} = dom
  // The isolated transport constructs Node Request objects, so use its AbortSignal brand.
  window.AbortController = global.AbortController
  const old = {window:global.window,document:global.document,IS_REACT_ACT_ENVIRONMENT:global.IS_REACT_ACT_ENVIRONMENT}
  Object.assign(global,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true})
  window.HTMLDialogElement.prototype.showModal = function(){ this.open = true }
  window.HTMLDialogElement.prototype.close = function(){ this.open = false }
  const root = createRoot(window.document.querySelector('#root'))
  t.after(async () => { await act(async () => root.unmount()); window.close(); Object.assign(global,old) })
  const slots = new Map(), blocks = new Map()
  let dict, plugin
  const pending = new Set()
  window.fetch = (...args) => {
    const p = webHost.fetch(...args).finally(() => pending.delete(p))
    pending.add(p)
    return p
  }
  window.__ModuleLoader__ = { load({factory}) { plugin = factory(id => { assert.equal(id,'react'); return React }) } }
  window.eval(readFileSync(new URL('../client.js', import.meta.url),'utf8'))
  plugin.apply({
    effect: cb => cb(), locale:{register(_,langs){dict=langs}},
    slots:{inject:(_,cb)=>cb(), register:(spec,component)=>slots.set(spec.name,{spec,component})},
    conversation:{blocks:{set:(id,x)=>blocks.set(id,x), storeFor:id=>({getSnapshot:()=>blocks.get(id)})}},
  })
  const render = async (slot,lang='zh') => {
    const { component, spec } = slots.get(slot)
    const props = {sessionId:webHost.agent.id,t:key=>dict[lang][key], ...spec.inject()}
    await act(async () => root.render(React.createElement(component,props)))
  }
  const doc = window.document
  const click = async query => {
    const el = doc.querySelector(query)
    assert.ok(el,query+' missing: '+doc.body.textContent)
    await act(async () => { el.click(); await Promise.all([...pending]) })
  }
  return {...webHost,render,click,doc,blocks}
}

test('idle IM context does not disable the environment editor or get consumed by saving', async t => {
  const h = await browser(t)
  const source = {kind:'im',form:'relay'}
  await h.turn(h.agent,source)
  const {createUserMessage} = runtime('@deepseek-ai/dsh-llm')
  const passive = createUserMessage({source,content:[{type:'text',text:'IM background'}]})
  h.agent.inject(passive)
  await h.agent.whenIdle()
  assert.equal(h.agent.status,'idle')
  assert.equal(h.ctx.agents.turnBoundaryOf(h.agent.session).openTurnStartSeq,null)
  await h.render('conversation.session.panel.environment.row')
  await h.click('button')
  const dialog = h.doc.querySelector('dialog')
  assert.equal(dialog.querySelector('fieldset').disabled,false,dialog.querySelector('[role=alert]')?.textContent)
  await h.click('input[value="fixed"]')
  await h.click('button[type="submit"]')
  const api = h.ctx.get('execHostPermissions')
  await api.drain()
  assert.deepEqual((await api.view(h.agent.id)).manual,['local'])
  assert.deepEqual(h.agent.inbox.nextStep.map(m=>m.id),[passive.id])
  assert.equal(h.requests.length,1)
  await h.turn(h.agent,source)
  assert.equal(h.requests.at(-1).messages.filter(m=>m.id===passive.id).length,1)
})

test('a busy environment editor becomes editable when the IM turn ends',async t=>{
  const h=await browser(t)
  const win=h.doc.defaultView
  const timers=new Map()
  let id=0
  win.setInterval=fn=>{timers.set(++id,fn);return id}
  win.clearInterval=key=>timers.delete(key)
  Object.defineProperty(h.doc,'hidden',{value:false})
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  h.ctx.on('agent/request-finish',async(_,next)=>{entered.resolve();await release.promise;return next()})
  const running=h.turn(h.agent,{kind:'im',form:'relay'})
  await entered.promise
  try {
    await h.render('conversation.session.panel.environment.row')
    await h.click('button')
    assert.equal(h.doc.querySelector('fieldset').disabled,true)
  } finally {release.resolve();await running}
  await act(async()=>{for(const tick of timers.values())await tick()})
  assert.equal(h.doc.querySelector('fieldset').disabled,false)
  assert.equal(h.doc.querySelector('[role=alert]'),null)
})

test('an open busy editor never accepts changed permissions or retains a revoked owner view',async t=>{
  const h=await browser(t)
  const win=h.doc.defaultView
  const timers=new Set()
  win.setInterval=fn=>{timers.add(fn);return fn}
  win.clearInterval=fn=>timers.delete(fn)
  Object.defineProperty(h.doc,'hidden',{value:false})
  const poll=()=>act(async()=>{for(const tick of [...timers])await tick()})
  h.ctx.on('workspace/session-activity',async()=>[{kind:'job'}])
  await h.render('conversation.session.panel.environment.row')
  await h.click('button')
  h.register('dev')
  await poll()
  assert.match(h.doc.querySelector('[role=alert]').textContent,/重新加载/)
  assert.equal(h.doc.querySelector('button[type="submit"]').disabled,true)
  await h.click('footer button:first-child')
  win.fetch=async()=>new Response('forbidden',{status:403})
  await poll()
  assert.equal(h.doc.querySelector('dialog'),null)
  assert.equal(h.blocks.get(h.agent.id),undefined)
})

test('new session and environment controls share intent, keep all distinct from fixed and restore defaults',async t=>{
  const h = await browser(t)
  h.register('dev')
  await h.render('conversation.hero.options')
  await h.click('button')
  assert.match(h.doc.body.textContent,/未来注册/)
  await h.click('input[value="all"]')
  assert.ok(h.blocks.get(h.agent.id))
  await h.click('button[type="submit"]')
  await h.ctx.get('execHostPermissions').drain()
  assert.deepEqual((await h.ctx.get('execHostPermissions').view(h.agent.id)).manual,['*'])
  await h.turn(h.agent)
  await h.render('conversation.session.panel.environment.row','en')
  await h.click('button')
  assert.match(h.doc.body.textContent,/Available hosts/)
  await h.click('input[value="fixed"]')
  await h.click('input[type="checkbox"][value="dev"]')
  await h.click('button[type="submit"]')
  await h.ctx.get('execHostPermissions').drain()
  assert.deepEqual(h.allowed(h.agent),[{kind:'local'}])
  await h.click('button')
  await h.click('input[value="default"]')
  await h.click('button[type="submit"]')
  await h.ctx.get('execHostPermissions').drain()
  assert.equal((await h.ctx.get('execHostPermissions').view(h.agent.id)).manual,null)
})

test('cancel drops selection, stale save keeps draft and reload restores the authoritative choices', async t => {
  const h = await browser(t)
  h.register('dev')
  await h.render('conversation.hero.options')
  await h.click('button')
  await h.click('input[value="all"]')
  await h.click('footer button:nth-child(2)')
  assert.equal(h.blocks.get(h.agent.id),undefined)
  await h.click('button')
  assert.ok(h.doc.querySelector('input[value="default"]').checked)
  await h.click('input[value="all"]')
  h.register('qa')
  await h.click('button[type="submit"]')
  assert.match(h.doc.querySelector('[role=alert]').textContent,/重新加载/)
  assert.ok(h.doc.querySelector('input[value="all"]').checked)
  assert.ok(h.doc.querySelector('button[type="submit"]').disabled)
  await h.click('footer button:first-child')
  assert.ok(h.doc.querySelector('input[value="default"]').checked)
  assert.ok(h.doc.querySelector('input[value="qa"]'))
})

test('an unavailable fixed member is visible and removable, not a hidden stale selection', async t => {
  const h = await browser(t)
  const remove = h.register('dev')
  const api = h.ctx.get('execHostPermissions')
  await api.save(h.agent.id,(await api.view(h.agent.id)).revision,['local','dev'])
  remove()
  await api.drain()
  await h.render('conversation.hero.options')
  assert.match(h.doc.querySelector('button').textContent,/可用主机.*1\/2/)
  await h.click('button')
  await h.click('input[type="checkbox"][value="dev"]')
  await h.click('button[type="submit"]')
  assert.deepEqual((await api.view(h.agent.id)).manual,['local'])
})

test('a failed read replaces stale summaries; save timeout requires explicit reconciliation', async t => {
  const h = await browser(t)
  const win = h.doc.defaultView
  await h.render('conversation.hero.options')
  const original = win.fetch
  win.fetch = async () => { throw Error('network') }
  await h.click('button')
  assert.match(h.doc.querySelector('button').textContent,/暂时无法/)
  win.fetch = original
  await h.click('button')
  const stalled = Promise.withResolvers()
  let signal
  win.fetch = (_,opts) => { signal = opts.signal; return stalled.promise }
  const previous = win.setTimeout
  win.setTimeout = (fn,delay,...args) => previous(fn,delay > 1000 ? 1 : delay,...args)
  await h.click('button[type="submit"]')
  await act(async () => { await new Promise(resolve => previous(resolve,15)) })
  assert.ok(signal?.aborted)
  assert.match(h.doc.querySelector('[role=alert]').textContent,/重新加载/)
  assert.ok(h.doc.querySelector('button[type="submit"]').disabled)
  assert.equal(h.doc.querySelector('footer button').disabled,false)
  win.fetch = original
  await h.click('footer button')
  assert.equal(h.doc.querySelector('button[type="submit"]').disabled,false)
})
