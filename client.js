window.__ModuleLoader__.load({
  id: 'dsh-exec-host-permissions',
  factory(require) {
    const React = require('react')
    const { createElement: h, useState, useRef, useEffect, useId } = React
    const ns = 'execHostPermissions'
    const zh = {
      title:'可用主机', default:'跟随默认', manual:'手动', preset:'预设', global:'全局', native:'工作区', inherited:'继承',
      fixed:'固定名单', all:'全部 · 动态', future:'包含本机和未来注册的主机', local:'本机', only:'仅本机', unit:' 台',
      scope:'选择允许使用的主机，不会改变工具的默认执行位置。', home:'缺少目录时将连接远端获取用户主目录，可写范围可能大于单个项目。',
      save:'保存', saving:'保存中…', cancel:'取消', refresh:'重新加载', loading:'读取中…', confirm:'请先完成主机选择',
      busy:'会话有活动，空闲后可修改。', empty:'没有可用目标，请至少选择一台就绪主机。',
      workspace:'必须包含远程工作区原主机，且其项目目录可用。', stale:'设置已改变。请重新加载再选择。',
      unavailable:'暂时无法获取主机信息。', unknown:'会话或主机已失效，请刷新。', invalid:'无效的主机选择。',
      incomplete:'授权未确认，请检查并重新保存。', lineage:'无法确认继承来源，请明确选择。', alias:'主机别名冲突。',
      directory:'目录不可用', timeout:'连接超时', removed:'未注册', reselect:'请重新确认', retry:'重试',
      ready:'已就绪', pending:'待处理', none:'无', changed:'本次修改不永久更改其他会话的授权。',
      uncertain:'未能确认保存结果。请重新加载后核对。',
    }
    const en = {
      title:'Available hosts', default:'Use default', manual:'Manual', preset:'Preset', global:'Global', native:'Workspace', inherited:'Inherited',
      fixed:'Fixed list', all:'All · dynamic', future:'Includes this machine and future registrations', local:'Local', only:'Local only', unit:' hosts',
      scope:'Choose permitted machines without changing the default tool destination.', home:'Without a directory, we connect to get the remote home. This may allow writes outside one project.',
      save:'Save', saving:'Saving…', cancel:'Cancel', refresh:'Reload', loading:'Loading…', confirm:'Finish choosing hosts first',
      busy:'This session is active. Edit when idle.', empty:'No target available. Choose a ready host.',
      workspace:'Include the remote workspace host with its project directory available.', stale:'Settings changed. Reload before choosing again.',
      unavailable:'Host details unavailable.', unknown:'Session or host no longer available. Reload.', invalid:'Invalid host selection.',
      incomplete:'Unconfirmed permissions. Review and save again.', lineage:'Inheritance unknown. Choose explicitly.', alias:'Host alias conflict.',
      directory:'Directory unavailable', timeout:'Timed out', removed:'Not registered', reselect:'Confirm again', retry:'Retry',
      ready:'Ready', pending:'Pending', none:'None', changed:'Changes do not permanently modify other sessions.',
      uncertain:'Save status unknown. Reload to check the current permissions.',
    }
    const css = `
      .ehp-trigger,.ehp-dialog button{font:inherit;cursor:pointer;background:transparent;color:inherit;border:0;border-radius:var(--dsw-radius-md,8px);padding:5px 8px}
      .ehp-trigger{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;font-size:13px;color:var(--dsw-alias-label-secondary);line-height:1.4}
      .ehp-trigger span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.ehp-trigger svg{flex:none}
      .ehp-trigger:hover,.ehp-dialog label:hover,.ehp-dialog button:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ehp-dialog{margin:auto;padding:0;width:min(400px,calc(100vw - 24px));max-height:calc(100dvh - 32px);overflow:auto;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l3);border-radius:16px;box-shadow:0 14px 60px var(--dsw-alias-bg-mask-2);font:inherit;font-size:14px;line-height:1.5;text-align:start;white-space:normal;overflow-wrap:anywhere}
      .ehp-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}.ehp-dialog form{display:block;padding:20px}.ehp-dialog h2{font-size:17px;font-weight:600;margin:0 0 5px}
      .ehp-dialog p{font-size:13px;margin:6px 0 12px;color:var(--dsw-alias-label-secondary)}.ehp-dialog label{cursor:pointer;display:flex;align-items:center;gap:10px;padding:9px 6px;border-radius:8px}
      .ehp-dialog input{width:16px;height:16px;flex:none;accent-color:var(--dsw-alias-state-business-primary)}.ehp-dialog small{font-size:12px;display:block;color:var(--dsw-alias-label-secondary)}
      .ehp-dialog fieldset{border:0;margin:0;padding:0;min-width:0}.ehp-dialog .ehp-list{border-block:1px solid var(--dsw-alias-border-l3);max-height:28dvh;overflow:auto;margin:6px 0 12px;padding:6px 0}
      .ehp-dialog footer{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}.ehp-dialog footer button{padding:7px 14px;font-weight:500}.ehp-dialog button[type=submit]{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color)}
      .ehp-dialog button:disabled{opacity:.5;cursor:not-allowed}.ehp-dialog [role=alert],.ehp-trigger[data-error=true]{color:var(--dsw-alias-state-error-primary)}
      .ehp-dialog :focus-visible,.ehp-trigger:focus-visible{outline:2px solid var(--dsw-focus-ring-color,Highlight);outline-offset:2px}
    `
    async function request(sessionId, input) {
      const controller = new window.AbortController()
      let timer
      const deadline = new Promise((_,reject) => {
        timer = window.setTimeout(() => {
          reject(Error(input.op === 'save' ? 'uncertain' : 'timeout'))
          controller.abort()
        },input.op === 'save' ? 30000 : 8000)
      })
      try { return await Promise.race([send(sessionId,input,controller.signal),deadline]) }
      finally { window.clearTimeout(timer) }
    }
    async function send(sessionId,input,signal) {
      const response = await window.fetch('api/exec-host-permissions/state', {
        method:'POST',credentials:'same-origin',signal,
        headers:{'Content-Type':'application/json','X-DSH-Host-Selection':'1'},
        body:JSON.stringify({sessionId,...input}),
      })
      if (response.status === 403) throw Error('forbidden')
      const json = await response.json()
      if (!response.ok) throw Error(json.error || 'unavailable')
      return json
    }

    function Picker({sessionId, t, hold, changed, subscribe}) {
      const [state,setState] = useState(null)
      const [draft,setDraft] = useState(null)
      const [saving,setSaving] = useState(false)
      const [error,setError] = useState('')
      const dialog = useRef(null)
      const seq = useRef(0)
      const opening = useRef(false)
      const uid = useId()
      const report = err => setError(err.message === 'forbidden' || Object.hasOwn(en,err.message) ? err.message : 'unavailable')
      function begin(data) {
        const mode = !data.manual ? 'default' : data.manual[0] === '*' ? 'all' : 'fixed'
        const choices = data.selected[0] === '*' ? [data.local,...data.hosts.map(h => h.handle)] : data.selected
        setDraft({mode,choices,revision:data.revision})
      }
      async function load(open = false) {
        if (opening.current) return
        opening.current = open
        const n = ++seq.current
        try {
          const data = await request(sessionId,{op:'view'})
          if (seq.current !== n) return
          if (!open && draft && draft.revision !== data.revision) {
            setError('stale')
            return
          }
          setError(''); setState(data)
          if (open) begin(data)
        } catch (err) { if (seq.current === n) report(err) }
        finally { opening.current = false }
      }
      const forbidden = error === 'forbidden'
      const watchBusy = !!draft && !saving && !['stale','uncertain'].includes(error) && (state.busy || error === 'busy')
      useEffect(() => {
        if (forbidden) return
        if (dialog.current && !dialog.current.open) dialog.current.showModal()
        // Only recheck a read-only dialog. An editable draft must not be replaced by polling.
        if (draft && !watchBusy) return
        const sync = () => { if (!document.hidden) return load() }
        if (!draft) void load()
        const stop = subscribe(sessionId,sync)
        const timer = window.setInterval(sync,5000)
        return () => { stop(); window.clearInterval(timer); ++seq.current }
      },[sessionId,!!draft,watchBusy,forbidden])
      const conflict = state?.block
      useEffect(() => {
        if (error !== 'forbidden' && (draft || saving || conflict || error)) return hold(sessionId,t(conflict || error || 'confirm'))
      },[sessionId,!!draft,saving,conflict,error])
      async function save(event) {
        event.preventDefault()
        if (saving || state.busy || opening.current || ['stale','uncertain'].includes(error)) return
        setSaving(true)
        const hosts = draft.mode === 'all' ? ['*'] : draft.mode === 'default' ? null : draft.choices
        try {
          const data = await request(sessionId,{op:'save',revision:draft.revision,hosts})
          setState(data); setError(''); setDraft(null); changed(sessionId)
        } catch (err) { report(Object.hasOwn(en,err.message) || err.message==='forbidden' ? err : Error('uncertain')) }
        finally { setSaving(false) }
      }
      if (error === 'forbidden') return null
      const describe = names => names[0] === '*' ? t('all') : names.length === 1 && names[0] === state.local
        ? t('only') : names.length + t('unit')
      const count = state?.selected[0]==='*' ? state.hosts.length+1 : state?.selected.length
      const partial = state && (state.errors.length || state.missing.length)
      const summary = error || conflict ? t(error || conflict) : !state ? t('loading') :
        t(state.from)+' · '+(partial ? `${t('ready')} ${state.ready.length}/${count}` : describe(state.selected))
      const label = t('title')+' · '+summary
      const trigger = h('button',{type:'button',className:'ehp-trigger',title:label,
        'aria-label':label,'aria-haspopup':'dialog','data-error':!!(error||conflict),onClick:()=>load(true)},
        h('svg',{width:16,height:16,viewBox:'0 0 20 20',fill:'none',stroke:'currentColor',strokeWidth:1.5,'aria-hidden':true},
          h('rect',{x:2,y:3,width:16,height:10,rx:2}),h('path',{d:'M10 13v4m-5 0h10M5 8h2m2 0h6'})),
        h('span',{},label))
      if (!draft) return h(React.Fragment,null,h('style',{},css),trigger)
      const update = patch => setDraft({...draft,...patch})
      const mode = (value,hint) => h('label',{key:value},h('input',{type:'radio',name:uid,value,
        checked:draft.mode === value,onChange:()=>update({mode:value})}),h('span',{},t(value),hint && h('small',{},hint)))
      const choices = [{handle:state.local, displayName:t('local')},...state.hosts]
      for (const handle of draft.choices) if (!choices.some(c=>c.handle===handle)) choices.push({handle,displayName:t('removed')})
      const selected = draft.mode === 'default' ? state.defaults.hosts : draft.mode === 'all' ? ['*'] : draft.choices
      const problem = !selected.length ? 'empty' : state.workspace && !selected.includes('*') && !selected.includes(state.workspace) ? 'workspace' : null
      const cancel = () => { if (!saving) {++seq.current; setDraft(null)} }
      const notices = [...state.errors, ...state.missing.filter(id=>!state.errors.some(e=>e.id===id)).map(id=>({id,error:'removed'}))]
      return h(React.Fragment,null,h('style',{},css),trigger,
        h('dialog',{className:'ehp-dialog',ref:dialog,'aria-labelledby':uid,onCancel:e=>{e.preventDefault();cancel()}},
          h('form',{onSubmit:save},
            h('h2',{id:uid},t('title')), h('p',{},t('scope')),
            h('fieldset',{disabled:saving||state.busy},
              mode('default',t(state.defaults.from)+' · '+(state.defaults.hosts[0]==='*'?t('future'):state.defaults.hosts.join(', '))),
              mode('all',t('future')), mode('fixed'),
              h('div',{className:'ehp-list'},choices.map(({handle,displayName})=>
                h('label',{key:handle},h('input',{type:'checkbox',value:handle,disabled:draft.mode!=='fixed',
                  checked:selected.includes('*') || selected.includes(handle),
                  onChange:e=>update({choices:e.target.checked ? [...draft.choices,handle] : draft.choices.filter(id=>id!==handle)})}),
                h('span',{},displayName,displayName!==handle && h('small',{},handle))))),
            ),
            h('small',{},t('ready')+' · '+(state.ready.join(', ')||t('none'))),
            notices.map(({id,error})=>h('small',{key:id},id+' · '+t(error))),
            h('p',{},t('home')+' '+t('changed')),
            (error||problem||state.busy||conflict) && h('div',{role:'alert'},t(error||problem||(state.busy?'busy':conflict))),
            h('footer',{},h('button',{type:'button',disabled:saving,onClick:()=>load(true)},t('refresh')),
              h('button',{type:'button',disabled:saving,onClick:cancel},t('cancel')),
              h('button',{type:'submit',disabled:saving||!!problem||state.busy||['stale','uncertain'].includes(error)},t(saving?'saving':'save'))))))
    }

    return {
      inject:['slots','locale','conversation'],
      apply(ctx) {
        ctx.effect(()=>ctx.locale.register(ns,{zh,en}))
        const listeners = new Map(), locks = new Map()
        const blocks = ctx.conversation.blocks
        const actions = {
          changed(id) { for (const cb of listeners.get(id) ?? []) cb() },
          subscribe(id,cb) {
            const set = listeners.get(id) ?? new Set()
            listeners.set(id,set); set.add(cb)
            return () => { set.delete(cb); if (!set.size) listeners.delete(id) }
          },
          hold(id,reason) {
            const lock = locks.get(id) ?? {block:{reason},count:0}
            locks.set(id,lock); ++lock.count
            if (!blocks.storeFor(id).getSnapshot()) blocks.set(id,lock.block)
            return () => {
              if (--lock.count) return
              locks.delete(id)
              if (blocks.storeFor(id).getSnapshot()===lock.block) blocks.set(id,undefined)
            }
          },
        }
        for (const [name,order] of [['conversation.hero.options',5],['conversation.session.panel.environment.row',15]]) {
          ctx.slots.inject(name,()=>ctx.slots.register({name,id:'exec-host-permissions',locale:ns,order,inject:()=>actions},
            props=>h(Picker,{...props,key:props.sessionId})))
        }
      },
    }
  },
})
