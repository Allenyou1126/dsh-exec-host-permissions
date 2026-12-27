import { randomUUID } from 'node:crypto'

/** Bound remote I/O per Host. Jobs belong to one registration, not just to an alias. */
export class DirectoryPool {
  #entries = new Map()
  #waiting = []
  #running = 0

  constructor(lookup, { limit = 4, timeout = 10000 } = {}) {
    this.lookup = lookup
    this.limit = limit
    this.timeout = timeout
  }

  generation(id) { return this.#entries.get(id)?.key }

  sync(handles) {
    const next = new Set(handles)
    for (const [id, entry] of this.#entries) {
      if (next.has(id)) continue
      this.#entries.delete(id)
      for (const job of entry.jobs.values()) job.cancel()
    }
    for (const id of next) {
      if (!this.#entries.has(id)) this.#entries.set(id, { key: randomUUID(), jobs: new Map() })
    }
    this.#drain()
  }

  dispose() { this.sync([]) }

  resolve(id, path) {
    const entry = this.#entries.get(id)
    if (!entry) return Promise.resolve({ error: 'removed' })
    if (entry.jobs.has(path)) return entry.jobs.get(path).promise
    const { promise, resolve } = Promise.withResolvers()
    const controller = new AbortController()
    const job = { promise, cancel: () => {
      controller.abort()
      resolve({ error: 'removed' })
    } }
    entry.jobs.set(path, job)
    this.#waiting.push({ id, path, entry, controller, resolve })
    this.#drain()
    return promise
  }

  #drain() {
    while (this.#running < this.limit && this.#waiting.length) {
      const job = this.#waiting.shift()
      if (!job.controller.signal.aborted) void this.#run(job)
    }
  }

  async #run({ id, path, entry, controller, resolve }) {
    this.#running++
    const { signal } = controller
    const timer = setTimeout(() => controller.abort(), this.timeout)
    const canceled = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    try {
      const cwd = await Promise.race([this.lookup(id, path, signal), canceled])
      signal.throwIfAborted()
      if (!cwd) throw new Error('Missing directory')
      resolve({ cwd })
    } catch {
      resolve({ error: signal.aborted ? 'timeout' : path === undefined ? 'unavailable' : 'directory' })
    } finally {
      clearTimeout(timer)
      entry.jobs.delete(path)
      this.#running--
      this.#drain()
    }
  }
}
