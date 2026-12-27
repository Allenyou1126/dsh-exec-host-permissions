import { scopeOf, Schema } from './src/runtime.js'
import { inject, mount } from './src/host.js'
import { rule } from './src/rules.js'
import { registerRoute } from './src/route.js'

export { inject }
export const name = 'dsh-exec-host-permissions'
export const Config = Schema.object({ defaultHosts: Schema.array(Schema.string().min(1)).min(1).default(undefined) })

export async function apply(ctx, config = {}) {
  if (config.defaultHosts !== undefined) rule(config.defaultHosts)
  if (scopeOf(ctx) !== undefined) {
    if (!config.defaultHosts) throw Error('A preset must specify defaultHosts')
    ctx.inject(['execHostPermissions'], owner => {
      owner.execHostPermissions.preset(owner, config.defaultHosts)
    })
    return
  }
  const service = await mount(ctx, config)
  ctx.inject(['connection'], c => { registerRoute(c.connection, service) })
}
