import { createRequire } from 'node:module'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export const runtime = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const { Context } = runtime('@deepseek-ai/cordis')
const { createUserMessage, LlmAdapter } = runtime('@deepseek-ai/dsh-llm')
export const scope = runtime('@deepseek-ai/dsh-scope')
export const local = { kind: 'local' }
export const remote = (id, cwd = `/home/${id}`) => ({ kind: 'exec-host', id, cwd })
export const relay = sender => ({ kind: 'agent-message', form: 'relay', senderSessionId: sender.id })

export async function setup(t, options = {}) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'dsh-permissions-'))
  const ctx = new Context()
  t.after(async () => { try { await ctx.fiber.dispose() } finally { dir.remove() } })
  const cfg = {
    'storage-json': { root: join(dir.path, 'domains') }, 'storage-domain': { backend: 'json' },
    'session-persistence-jsonl': { root: join(dir.path, 'sessions'), compression: 'none' },
    'exec-host-policy': { style: 'parameter' },
  }
  for (const name of ['storage', 'storage-json', 'storage-domain', 'session-persistence-jsonl', 'session-store',
    'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-registry-native',
    'agent', 'llm', 'agent-loop', 'commands', 'exec-host', 'fs-local', 'working-directory', 'exec-host-policy']) {
    const m = runtime('@deepseek-ai/dsh-' + name)
    await ctx.plugin(m.default ?? m, cfg[name] ?? {}).await()
  }
  const requests = []
  class Offline extends LlmAdapter {
    async *stream(request) {
      requests.push(request)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['offline'], new Offline())
  const register = handle => ctx.execHosts.register({handle, displayName: handle}, {
    async open() { throw new Error('Fixture must not use a network transport') },
  })
  const create = (meta, setup) => ctx.agents.create({ meta, setup, agentOptions:{provider:'offline',model:'test'} })
  const turn = async (agent, source = {kind:'user'}, accepted = true) => {
    const count = requests.length
    agent.followup(createUserMessage({ content: [{type:'text',text:'test'}], source }))
    await agent.whenIdle()
    const last = agent.session.snapshotEvents().at(-1)
    assert.equal(last.data.reason?.kind, accepted ? 'completed' : 'blocked', JSON.stringify(last))
    assert.equal(requests.length, count + Number(accepted))
  }
  const lookup = options.lookup ?? (async (id, path) => path ?? `/home/${id}`)
  const { mount, inject } = await import('../src/host.js')
  const install = async config => {
    const f = ctx.plugin({inject, async apply(c) { await mount(c, config, lookup) }})
    await f.await()
    assert.ok(ctx.get('execHostPermissions'))
    return f
  }
  const fiber = options.bare ? undefined : await install(options.config ?? {})
  const api = ctx.get('execHostPermissions')
  const allowed = agent => ctx.execHostPolicy.allowedHosts(agent.session)
  const state = agent => api.view(agent.id)
  const save = async (agent, hosts) => api.save(agent.id, (await state(agent)).revision, hosts)
  return { ctx, api, allowed, state, save, create, turn, requests, register, install, fiber }
}
