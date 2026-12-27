import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Scope identity depends on loading the exact same module as the running Host.
const runtime = process.env.DSH_INSTALL_DIR
  ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  : createRequire(process.argv[1] || import.meta.url)
const load = id => import(pathToFileURL(runtime.resolve(id)))
export const { scopeOf, scopeChainOf } = await load('@deepseek-ai/dsh-scope')
export const { defineDomain, domainTable } = await load('@deepseek-ai/dsh-storage-domain')
export const { ExecHostFiles } = await load('@deepseek-ai/dsh-fs-exec-host')
export const { z } = runtime('zod')
export const Schema = runtime('@deepseek-ai/schemastery')
