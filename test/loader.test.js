import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('real DSH launcher without shell-only variables loads Host and preset in isolated scopes', () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'dsh-host-loader-'))
  try {
    const patch = join(tmp.path, 'smoke.yml')
    const probe = join(tmp.path, 'probe.mjs')
    const entry = JSON.stringify(fileURLToPath(new URL('../index.js',import.meta.url)))
    writeFileSync(probe, `
      export const inject = ['agents','agentPresets','execHostPermissions']
      export async function apply(ctx) {
        const h = await ctx.agents.create({agentOptions:{provider:'offline',model:'test'},
          setup:async scope => {await ctx.agentPresets.mount(scope,'offline-check')} })
        try {
          const {id} = h.agent
          const describe = async () => {
            const view = await ctx.execHostPermissions.view(id)
            console.log('SMOKE:',view.from,JSON.stringify(view.selected))
          }
          await describe()
          await ctx.agentPresets.select(h.agent,'fallback-check')
          await describe()
        } finally { await h.dispose() }
      }
    `)
    writeFileSync(patch, `- id: headless-runner
  disabled: true
- insert:
    - id: exec-host
      name: '@deepseek-ai/dsh-exec-host'
    - id: exec-host-policy
      name: '@deepseek-ai/dsh-exec-host-policy'
      config: {style: parameter}
    - id: exec-host-permissions
      name: ${entry}
      config: { defaultHosts: ['*'] }
    - id: preset-offline-check
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: offline-check
        plugins:
          - id: exec-host-permissions
            name: ${entry}
            config: { defaultHosts: [local] }
    - id: preset-fallback-check
      name: '@deepseek-ai/dsh-agent-preset'
      config: {id: fallback-check, plugins: []}
    - id: probe
      name: ${JSON.stringify(probe)}
      inject: [execHostPermissions, agents, agentPresets]
`)
    const result = spawnSync(process.execPath,[join(process.env.DSH_INSTALL_DIR,'lib/bin.js'),
      '--profile','headless','--patch',patch,'smoke'],{
      cwd:tmp.path,env:{PATH:process.env.PATH,DSH_HOME:tmp.path},timeout:15000,encoding:'utf8',maxBuffer:4e6,
    })
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/SMOKE: preset \["local"\]/,result.stderr)
    assert.match(result.stdout,/SMOKE: global \["\*"\]/,result.stderr)
    console.log(result.stdout.trim())
  } finally { tmp.remove() }
})
