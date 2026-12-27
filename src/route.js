import { z } from './runtime.js'
import { rule } from './rules.js'

const sessionId = z.string().min(1).max(512)
const input = z.discriminatedUnion('op', [
  z.strictObject({ sessionId, op:z.literal('view') }),
  z.strictObject({ sessionId, op:z.literal('save'), revision:z.string().min(1), hosts:z.array(z.string()).nullable() }),
])
const reply = (value,status = 200) => Response.json(value,{status,headers:{'Cache-Control':'no-store'}})

// Exact /api fetch routes are owner-only in DSH. Never expose this through tools or slash commands.
export function registerRoute(connection, service) {
  connection.fetch.register({
    path:'/api/exec-host-permissions/state', methods:['POST'], requestBody:'buffered',
    async fetch(request) {
      const headers = request.headers
      if (headers.get('x-dsh-host-selection') !== '1' ||
          headers.get('content-type')?.split(';')[0] !== 'application/json' ||
          headers.get('sec-fetch-site') === 'cross-site') return reply({error:'invalid'},400)
      let body
      try {
        body = input.parse(await request.json())
        if (body.hosts) rule(body.hosts)
      } catch { return reply({error:'invalid'},400) }
      try {
        const {sessionId,revision,hosts} = body
        if (body.op === 'view') return reply(await service.view(sessionId))
        return reply(await service.save(sessionId,revision,hosts))
      } catch (err) {
        const code = err?.message
        if (code === 'unknown') return reply({error:code},400)
        if (['busy','stale','empty','workspace','incomplete','lineage','alias'].includes(code)) return reply({error:code},409)
        return reply({error:'unavailable'},503)
      }
    },
  })
}
