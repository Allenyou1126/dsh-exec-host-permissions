import test from 'node:test'
import assert from 'node:assert/strict'
import { rule, choose, plan } from '../src/rules.js'
import { DirectoryPool } from '../src/directory.js'

test('invalid or ambiguous host lists cannot silently widen to defaults', () => {
  for (const value of [[], ['', 'a'], ['*','a'], ['a','a'], [' a'], [1], null, '*', ['a\nb']]) {
    assert.throws(() => rule(value))
  }
  assert.deepEqual(rule(['qa','dev']), ['dev','qa'])
  assert.throws(() => plan(['*'], 'desk', ['desk']))
  assert.throws(() => plan(['*'], 'desk', ['*']))
})

test('manual overrides scoped preset and global defaults; no defaults means native', () => {
  const defaults = { global: ['*'], preset: ['local','dev'], native: ['local'] }
  assert.deepEqual(choose({ ...defaults, manual: ['dev'] }), { from: 'manual', hosts: ['dev'] })
  assert.deepEqual(choose(defaults), { from: 'preset', hosts: ['dev','local'] })
  assert.equal(choose({ ...defaults, preset: undefined }).from, 'global')
  assert.deepEqual(choose({ native: ['qa'] }), { from: 'native', hosts: ['qa'] })
})

test('fixed selection is not a wildcard; remote workspace and delegation cannot expand it', () => {
  const list = ['qa','dev']
  assert.deepEqual(plan(['*'], 'desk', list).targets, ['desk','dev','qa'])
  assert.deepEqual(plan(['dev','desk'], 'desk', list).targets, ['desk','dev'])
  assert.deepEqual(plan(['dev','missing'], 'desk', list).missing, ['missing'])
  assert.equal(plan(['desk'], 'desk', list, 'dev').block, 'workspace')
  assert.equal(plan(['dev'], 'desk', [], 'dev').block, 'workspace')
  assert.deepEqual(plan(['*'], 'desk', list, null, [['dev','qa'],['qa']]).targets, ['qa'])
  assert.equal(plan(['qa'], 'desk', list, null, [['desk']]).block, 'empty')
  assert.equal(plan(['*'], 'desk', list, 'dev', [['qa']]).block, 'workspace')
})

test('directory lookup coalesces requests, limits concurrency and never replaces invalid projects with home', async () => {
  const requests = []
  const pool = new DirectoryPool((handle, path, signal) => {
    const deferred = Promise.withResolvers()
    requests.push({ handle, path, signal, ...deferred })
    return deferred.promise
  }, { limit: 1, timeout: 1000 })
  pool.sync(['dev','qa'])
  const a = pool.resolve('dev', '/app')
  const b = pool.resolve('dev', '/app')
  const c = pool.resolve('qa')
  assert.deepEqual(requests.map(r => [r.handle,r.path]), [['dev','/app']])
  requests[0].reject(Error('private path'))
  assert.deepEqual(await Promise.all([a,b]), [{error:'directory'},{error:'directory'}])
  assert.equal(requests[1].handle, 'qa')
  requests[1].resolve('/home/qa')
  assert.deepEqual(await c, {cwd:'/home/qa'})
  assert.equal(requests.length, 2)
  pool.dispose()
})

test('unregister cancels pending lookups and late completions cannot cross a generation', async () => {
  const old = Promise.withResolvers()
  const pool = new DirectoryPool(() => old.promise)
  pool.sync(['dev'])
  const before = pool.generation('dev')
  const query = pool.resolve('dev')
  pool.sync([])
  pool.sync(['dev'])
  old.resolve('/stale')
  assert.notEqual(pool.generation('dev'), before)
  assert.deepEqual(await query, {error:'removed'})
  pool.dispose()
  assert.deepEqual(await pool.resolve('dev'), {error:'removed'})
})

test('timeout frees capacity even if transport ignores abort; explicit retry can succeed', async () => {
  let attempts = 0
  const pool = new DirectoryPool(async () => ++attempts === 1 ? new Promise(() => {}) : '/work', {timeout: 15, limit: 1})
  pool.sync(['dev'])
  assert.deepEqual(await pool.resolve('dev'), {error:'timeout'})
  assert.deepEqual(await pool.resolve('dev'), {cwd:'/work'})
  pool.dispose()
})
