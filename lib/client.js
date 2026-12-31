// dsh-elysia-tts · 网页半边
// 右下角一个 🐳 小圆钮，点开是控制卡片：自动朗读开关、停止、换参考音 / 换版本 / 调语速、试听。
// 不依赖设置面板（这个 profile 里官方设置壳是关着的），直接往页面里挂 DOM，最稳。
window.__ModuleLoader__.load({
  id: 'dsh-elysia-tts',
  factory: () => {
    var module = { exports: {} }
    var exports = module.exports

    const B = '/elysia-tts'
    const get = (p) =>
      fetch(B + p, { cache: 'no-store' })
        .then((r) => r.json())
        .catch(() => null)
    const post = (p, body) =>
      fetch(B + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {})
      })
        .then((r) => r.json())
        .catch(() => null)

    const CSS = `
      .dsh-elysia-fab{position:fixed;right:22px;bottom:96px;z-index:2147483000;width:46px;height:46px;border-radius:50%;
        border:none;cursor:pointer;font-size:22px;line-height:1;background:rgba(255,236,244,.95);
        box-shadow:0 4px 18px rgba(0,0,0,.18);transition:transform .15s ease, box-shadow .15s ease}
      .dsh-elysia-fab:hover{transform:translateY(-2px);box-shadow:0 8px 22px rgba(0,0,0,.22)}
      .dsh-elysia-fab[data-playing=true]{animation:dsh-elysia-pulse 1.4s ease-in-out infinite}
      @keyframes dsh-elysia-pulse{0%,100%{box-shadow:0 4px 18px rgba(0,0,0,.18)}50%{box-shadow:0 0 0 8px rgba(255,150,190,.25),0 4px 18px rgba(0,0,0,.18)}}
      .dsh-elysia-panel{position:fixed;right:22px;bottom:152px;z-index:2147483000;width:308px;padding:14px;
        border-radius:14px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);
        box-shadow:0 10px 40px rgba(0,0,0,.22);font-size:13px;line-height:1.6;
        border:1px solid rgba(127,127,127,.18)}
      .dsh-elysia-panel h4{margin:0 0 8px;font-size:14px;font-weight:600;display:flex;justify-content:space-between;align-items:center}
      .dsh-elysia-row{display:flex;justify-content:space-between;gap:8px;margin:6px 0;align-items:center}
      .dsh-elysia-row span:first-child{opacity:.7;white-space:nowrap}
      .dsh-elysia-btn{border:1px solid rgba(127,127,127,.25);background:transparent;color:inherit;border-radius:8px;
        padding:4px 10px;font-size:12px;cursor:pointer}
      .dsh-elysia-btn:hover{background:rgba(127,127,127,.1)}
      .dsh-elysia-btn[data-on=true]{background:rgba(255,150,190,.22);border-color:rgba(255,120,170,.5)}
      .dsh-elysia-panel select{max-width:168px;font-size:12px;padding:3px 6px;border-radius:7px;border:1px solid rgba(127,127,127,.25);
        background:transparent;color:inherit}
      .dsh-elysia-hint{opacity:.55;font-size:11.5px;margin-top:8px}
      .dsh-elysia-err{color:#d4380d;font-size:11.5px;margin-top:6px;word-break:break-all}
      .dsh-elysia-menu{position:fixed;z-index:2147483002;min-width:186px;padding:5px;border-radius:10px;
        background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);
        box-shadow:0 10px 32px rgba(0,0,0,.24);border:1px solid rgba(127,127,127,.18);font-size:13px;line-height:1.5}
      .dsh-elysia-menu button{display:block;width:100%;text-align:left;padding:6px 10px;border:0;border-radius:7px;
        background:transparent;color:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
      .dsh-elysia-menu button:hover{background:rgba(127,127,127,.14)}
      .dsh-elysia-toast{position:fixed;left:50%;bottom:36px;transform:translateX(-50%);z-index:2147483003;
        padding:7px 14px;border-radius:999px;background:rgba(31,35,41,.88);color:#fff;font-size:12.5px;
        box-shadow:0 6px 20px rgba(0,0,0,.2);pointer-events:none;opacity:0;transition:opacity .18s ease}
      .dsh-elysia-toast[data-show=true]{opacity:1}
    `

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-elysia-tts'
        style.textContent = CSS
        document.head.appendChild(style)

        const fab = document.createElement('button')
        fab.className = 'dsh-elysia-fab'
        fab.title = '爱莉希雅朗读'
        fab.textContent = '🐳'
        document.body.appendChild(fab)

        const panel = document.createElement('div')
        panel.className = 'dsh-elysia-panel'
        panel.hidden = true
        panel.innerHTML = [
          '<h4><span>🐳 爱莉希雅朗读</span><button class="dsh-elysia-btn" data-act="close">收起</button></h4>',
          '<div class="dsh-elysia-row"><span>自动朗读</span><button class="dsh-elysia-btn" data-act="auto">开</button></div>',
          '<div class="dsh-elysia-row"><span>引擎</span><span data-k="engine">…</span></div>',
          '<div class="dsh-elysia-row"><span>现在</span><span data-k="now">待命</span></div>',
          '<div class="dsh-elysia-row"><span>参考音</span><select data-k="ref"></select></div>',
          '<div class="dsh-elysia-row"><span>语气</span><select data-k="style"></select></div>',
          '<div class="dsh-elysia-row"><span>音色档</span><select data-k="model"></select></div>',
          '<div class="dsh-elysia-row"><span>语速</span><select data-k="speed">',
          '<option value="0.9">0.9 慢一点</option><option value="1">1.0 正常</option>',
          '<option value="1.1">1.1 快一点</option><option value="1.2">1.2 很快</option></select></div>',
          '<div class="dsh-elysia-row"><span>每轮念</span><select data-k="maxChars">',
          '<option value="80">80 字</option><option value="150">150 字</option>',
          '<option value="260">260 字</option><option value="500">500 字</option></select></div>',
          '<div class="dsh-elysia-row"><span>音量</span><select data-k="volume">',
          '<option value="40">40</option><option value="60">60</option>',
          '<option value="80">80</option><option value="100">100</option></select></div>',
          '<div class="dsh-elysia-row"><span>读文件</span><span>',
          '<button class="dsh-elysia-btn" data-act="file">选择文件…</button>',
          '<input type="file" data-k="file" hidden accept=".txt,.md,.markdown,.json,.csv,.log,.srt,.vtt,.yaml,.yml,.html,.htm,.xml,text/*" /></span></div>',
          '<div class="dsh-elysia-row" style="justify-content:flex-end;gap:8px">',
          '<button class="dsh-elysia-btn" data-act="test">试听</button>',
          '<button class="dsh-elysia-btn" data-act="stop">停止</button></div>',
          '<div class="dsh-elysia-err" data-k="err" hidden></div>',
          '<div class="dsh-elysia-hint">选中文字右键即可朗读；Ctrl+Shift+R 读选中内容，没有选中时表示停止。支持 txt / md / json / csv 等纯文本，Word / PDF 请先另存为文本。</div>'
        ].join('')
        document.body.appendChild(panel)

        // ---- 选中文字 → 右键朗读 ----
        const menu = document.createElement('div')
        menu.className = 'dsh-elysia-menu'
        menu.hidden = true
        document.body.appendChild(menu)

        const toast = document.createElement('div')
        toast.className = 'dsh-elysia-toast'
        document.body.appendChild(toast)
        let toastTimer = null
        const showToast = (text) => {
          toast.textContent = text
          toast.dataset.show = 'true'
          clearTimeout(toastTimer)
          toastTimer = setTimeout(() => (toast.dataset.show = 'false'), 1800)
        }

        let menuText = ''
        const hideMenu = () => {
          menu.hidden = true
        }
        const onContextMenu = (event) => {
          const sel = window.getSelection()
          const text = sel ? String(sel).trim() : ''
          // 没选中文字就交回浏览器原生菜单
          if (!text) {
            hideMenu()
            return
          }
          const target = event.target
          if (target instanceof Element) {
            // 输入框里右键通常是复制/粘贴，别抢
            if (target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) {
              hideMenu()
              return
            }
            if (target.closest('.dsh-elysia-panel, .dsh-elysia-fab, .dsh-elysia-menu')) {
              hideMenu()
              return
            }
          }
          event.preventDefault()
          menuText = text.slice(0, 2000)
          const count = menuText.length
          menu.replaceChildren()
          const item = (label, act) => {
            const b = document.createElement('button')
            b.dataset.act = act
            b.textContent = label
            menu.appendChild(b)
          }
          item(`🐳 朗读选中（${count} 字${text.length > count ? '，只念前 2000' : ''}）`, 'say')
          item('⏹ 停止朗读', 'stop')
          item('📋 复制选中', 'copy')

          menu.hidden = false
          const rect = menu.getBoundingClientRect()
          menu.style.left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8)) + 'px'
          menu.style.top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8)) + 'px'
        }

        const onMenuClick = async (event) => {
          const btn = event.target instanceof Element ? event.target.closest('button[data-act]') : null
          if (!btn) return
          const act = btn.dataset.act
          const text = menuText
          hideMenu()
          if (act === 'say') {
            if (!text) return
            const r = await post('/say', { text, full: true })
            showToast(r && r.ok ? `已送去朗读（${text.length} 字）` : '朗读失败：' + ((r && r.error) || '服务没响应'))
          } else if (act === 'stop') {
            await post('/stop')
            showToast('已停止')
          } else if (act === 'copy') {
            try {
              await navigator.clipboard.writeText(text)
              showToast('已复制')
            } catch {
              showToast('复制失败，试试 Ctrl+C')
            }
          }
        }

        const onDocPointerDown = (event) => {
          if (menu.hidden) return
          if (event.target instanceof Element && event.target.closest('.dsh-elysia-menu')) return
          hideMenu()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            hideMenu()
            return
          }
          // Ctrl+Shift+R：有选中就读选中，没选中就当"停止"
          if (event.ctrlKey && event.shiftKey && (event.key === 'R' || event.key === 'r')) {
            event.preventDefault()
            const text = String(window.getSelection() || '').trim()
            if (text) {
              void post('/say', { text, full: true }).then((r) =>
                showToast(r && r.ok ? `已送去朗读（${text.length} 字）` : '朗读失败：' + ((r && r.error) || '服务没响应'))
              )
            } else {
              void post('/stop').then(() => showToast('已停止'))
            }
          }
        }
        const onScroll = () => hideMenu()

        document.addEventListener('contextmenu', onContextMenu, true)
        document.addEventListener('pointerdown', onDocPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('scroll', onScroll, true)
        window.addEventListener('blur', hideMenu)
        menu.addEventListener('click', onMenuClick)

        const q = (sel) => panel.querySelector(sel)
        const setText = (k, v) => {
          const el = q(`[data-k="${k}"]`)
          if (el) el.textContent = v
        }
        let presets = null
        let presetSig = ''
        let state = null

        const fillPresets = (p) => {
          presets = p
          const refSel = q('[data-k="ref"]')
          const modelSel = q('[data-k="model"]')
          const styleSel = q('[data-k="style"]')
          // 轮询每 2 秒来一次，预设没变就别重建 DOM，
          // 否则用户正在挑参考音时下拉框会被清空、选中项会跳回去。
          const sig = JSON.stringify([p.refs || [], p.models || [], p.styles || [], p.style, p.refAudio, p.promptText])
          if (sig === presetSig) return
          if (document.activeElement === refSel || document.activeElement === modelSel || document.activeElement === styleSel) return
          presetSig = sig
          refSel.innerHTML = ''
          // 按情绪分组：<optgroup label="开心">…
          const groups = new Map()
          for (const r of p.refs || []) {
            const key = r.emotion || '其他'
            if (!groups.has(key)) groups.set(key, [])
            groups.get(key).push(r)
          }
          for (const [emotion, list] of groups) {
            const group = document.createElement('optgroup')
            group.label = emotion
            for (const r of list) {
              const o = document.createElement('option')
              o.value = r.id
              const dur = Number(r.dur) > 0 ? `（${Number(r.dur).toFixed(1)}s）` : ''
              o.textContent = String(r.text || r.id).slice(0, 22) + dur
              if (r.current) o.selected = true
              group.appendChild(o)
            }
            refSel.appendChild(group)
          }
          modelSel.innerHTML = ''
          for (const m of p.models || []) {
            const o = document.createElement('option')
            o.value = m.id
            o.textContent = m.label
            if (m.current) o.selected = true
            modelSel.appendChild(o)
          }

          // 语气档由服务端给全量列表（撒娇 / 撩拨 / 调皮 / 温柔…会顺带切参考音）
          styleSel.innerHTML = ''
          const styles =
            p.styles && p.styles.length
              ? p.styles
              : [
                  { id: 'stable', label: '稳定' },
                  { id: 'lively', label: '生动' }
                ]
          for (const s of styles) {
            const o = document.createElement('option')
            o.value = s.id
            o.textContent = s.label
            if (s.current) o.selected = true
            styleSel.appendChild(o)
          }
          const custom = document.createElement('option')
          custom.value = 'custom'
          custom.textContent = '自定义'
          if (p.style === 'custom') custom.selected = true
          styleSel.appendChild(custom)
        }

        const render = () => {
          if (!state) return
          const autoBtn = q('[data-act="auto"]')
          autoBtn.textContent = state.auto ? '开' : '关'
          autoBtn.dataset.on = state.auto ? 'true' : 'false'
          fab.dataset.playing = state.playing ? 'true' : 'false'
          setText('engine', state.apiReady ? (state.weightsOk ? '就绪（爱莉希雅）' : '在起…') : '没启动')
          const read = state.read
          const readText = read ? `读文件 ${read.done}/${read.total}` : ''
          setText(
            'now',
            state.playing
              ? read && !read.finished
                ? readText
                : '正在出声'
              : state.queue > 0
                ? read && !read.finished
                  ? `${readText}（排队 ${state.queue}）`
                  : `排队 ${state.queue}`
                : read && read.finished
                  ? `读完「${read.name}」`
                  : `待命（已念 ${state.spoken} 段）`
          )
          const err = q('[data-k="err"]')
          if (state.lastError) {
            err.hidden = false
            err.textContent = state.lastError
          } else err.hidden = true
          // 配置值不在预设选项里时动态补一个选项，避免下拉框显示空白
          const syncSel = (sel, value, label) => {
            if (!sel || value === undefined || value === null || value === '') return
            const v = String(value)
            if (!Array.from(sel.options).some((o) => o.value === v)) {
              const o = document.createElement('option')
              o.value = v
              o.textContent = label(v)
              sel.appendChild(o)
            }
            if (document.activeElement !== sel) sel.value = v
          }
          syncSel(q('[data-k="speed"]'), state.speed, (v) => v + ' 倍速')
          syncSel(q('[data-k="maxChars"]'), state.maxChars, (v) => v + ' 字')
          syncSel(q('[data-k="volume"]'), state.volume, (v) => v)
          syncSel(q('[data-k="style"]'), state.style, (v) => v)
          // 参考音/音色档按 /presets 的 current 标记同步（切语气档会自动换参考音）
          const curRef = ((presets && presets.refs) || []).find((r) => r.current)
          if (curRef) syncSel(q('[data-k="ref"]'), curRef.id, (v) => v)
          const curModel = ((presets && presets.models) || []).find((m) => m.current)
          if (curModel) syncSel(q('[data-k="model"]'), curModel.id, (v) => v)
          // 浏览器播放时音量实时生效（GainNode），无需重启播放器
          if (gainNode && state.volume !== undefined) {
            const vol = Math.max(0, Math.min(100, Number(state.volume)))
            if (Number.isFinite(vol)) gainNode.gain.value = vol / 100
          }
        }

        // ---- 浏览器 Web Audio 播放 + SSE 状态推送（没就绪时自动回退宿主 ffplay） ----
        let audioCtx = null
        let gainNode = null
        let audioReady = false
        let es = null
        let 轮询定时器 = null
        const 活动源 = new Set()
        let 当前播放 = null
        let 结束定时器 = null

        const 立即停止音频 = () => {
          if (结束定时器) {
            clearTimeout(结束定时器)
            结束定时器 = null
          }
          for (const src of 活动源) {
            try {
              src.stop()
            } catch {}
          }
          活动源.clear()
          当前播放 = null
        }

        const 同步音量 = () => {
          if (!gainNode || !state || state.volume === undefined) return
          const v = Math.max(0, Math.min(100, Number(state.volume)))
          if (Number.isFinite(v)) gainNode.gain.value = v / 100
        }

        const 解码并排程 = (b64) => {
          if (!audioCtx || !gainNode || !当前播放) return
          const bin = atob(String(b64 || ''))
          const 采样数 = bin.length >> 1
          if (!采样数) return
          const buf = audioCtx.createBuffer(1, 采样数, 当前播放.sr)
          const ch = buf.getChannelData(0)
          for (let i = 0; i < 采样数; i++) {
            let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)
            if (v & 0x8000) v -= 0x10000
            ch[i] = v / 32768
          }
          const src = audioCtx.createBufferSource()
          src.buffer = buf
          src.connect(gainNode)
          const when = Math.max(audioCtx.currentTime + 0.03, 当前播放.下一时刻)
          src.start(when)
          当前播放.下一时刻 = when + buf.duration
          当前播放.结束时刻 = 当前播放.下一时刻
          活动源.add(src)
          src.onended = () => 活动源.delete(src)
        }

        const 处理播放帧 = (info) => {
          立即停止音频()
          if (!audioCtx) return
          const 起点 = audioCtx.currentTime + 0.08
          当前播放 = { id: Number(info && info.id), sr: Number(info && info.sr) || 32000, 下一时刻: 起点, 结束时刻: 起点 }
        }

        const 处理结束帧 = () => {
          if (!audioCtx || !当前播放) return
          const 当前 = 当前播放
          const 剩余毫秒 = Math.max(0, (当前.结束时刻 - audioCtx.currentTime) * 1000) + 200
          if (结束定时器) clearTimeout(结束定时器)
          结束定时器 = setTimeout(() => {
            结束定时器 = null
            if (当前播放 && 当前播放.id === 当前.id) {
              当前播放 = null
              void post('/played', { id: 当前.id })
            }
          }, 剩余毫秒)
        }

        const 解析事件数据 = (ev) => {
          try {
            return JSON.parse(ev.data)
          } catch {
            return null
          }
        }

        function 打开SSE() {
          if (typeof EventSource === 'undefined') return false
          try {
            if (es) {
              es.close()
              es = null
            }
            立即停止音频()
            es = new EventSource(B + '/events' + (audioReady ? '?player=1' : ''))
            es.addEventListener('state', (ev) => {
              const snap = 解析事件数据(ev)
              if (!snap) return
              if (snap.status) state = snap.status
              if (snap.presets) fillPresets(snap.presets)
              render()
            })
            es.addEventListener('play', (ev) => {
              const info = 解析事件数据(ev)
              if (info) 处理播放帧(info)
            })
            es.addEventListener('chunk', (ev) => {
              try {
                解码并排程(ev.data)
              } catch {}
            })
            es.addEventListener('end', () => 处理结束帧())
            es.addEventListener('stop', () => 立即停止音频())
            es.onerror = () => 立即停止音频()
            return true
          } catch {
            es = null
            return false
          }
        }

        const 确保音频 = async () => {
          const Ctx = window.AudioContext || window.webkitAudioContext
          if (!Ctx) return false
          try {
            if (!audioCtx) {
              audioCtx = new Ctx()
              gainNode = audioCtx.createGain()
              gainNode.connect(audioCtx.destination)
              同步音量()
            }
            if (audioCtx.state !== 'running') {
              // 自动播放策略可能让 resume() 一直 pending（直到用户手势），不能无限等：最多等 200ms 再继续建 SSE
              await Promise.race([audioCtx.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 200))])
            }
            const ok = audioCtx.state === 'running'
            if (ok !== audioReady) {
              audioReady = ok
              if (ok && typeof EventSource !== 'undefined') 打开SSE()
            }
            return ok
          } catch {
            return false
          }
        }

        // 自动播放策略把 AudioContext 挂起时，首次用户手势再解锁并切到浏览器播放
        const 手势解锁 = () => {
          if (audioReady) return
          void 确保音频().then((ok) => {
            if (ok) showToast('已启用浏览器播放')
          })
        }

        /** 选一个纯文本文件，交给宿主切块朗读。 */
        const 读文件 = async (file) => {
          if (!file) return
          if (file.size > 4 * 1024 * 1024) {
            showToast('文件太大（上限 4MB），建议先另存为纯文本')
            return
          }
          let content
          try {
            content = await file.text()
          } catch {
            showToast('读不出这个文件，试试纯文本（txt/md）')
            return
          }
          if (!content.trim()) {
            showToast('文件是空的')
            return
          }
          const r = await post('/read', { name: file.name, text: content })
          if (!r || !r.ok) {
            showToast('朗读失败：' + ((r && r.error) || '服务没响应'))
            return
          }
          const mins = Math.max(1, Math.round((r.estSeconds || 0) / 60))
          showToast(`开始读「${r.name}」：${r.total} 块，预计合成约 ${mins} 分钟（边合成边播）${r.truncated ? '（超出上限已截断）' : ''}`)
        }

        const refresh = async () => {
          // 每次都重新拉 /presets：切语气档会自动换参考音、换音色档也会变 current，
          // 只拉一次的话面板下拉框永远停在旧状态。
          const [s, p] = await Promise.all([get('/status'), get('/presets')])
          if (s && s.ok) state = s
          if (p && p.ok) fillPresets(p)
          render()
        }

        fab.addEventListener('click', () => {
          panel.hidden = !panel.hidden
          if (!panel.hidden) void refresh()
        })

        panel.addEventListener('click', async (event) => {
          const btn = event.target.closest('button[data-act]')
          if (!btn) return
          const act = btn.dataset.act
          if (act === 'close') {
            panel.hidden = true
            return
          }
          if (act === 'auto') {
            const next = !(state && state.auto)
            await post('/auto', { auto: next })
            await refresh()
            return
          }
          if (act === 'stop') {
            await post('/stop')
            await refresh()
            return
          }
          if (act === 'test') {
            btn.disabled = true
            await post('/say', { text: '你好呀，我是爱莉希雅。听见我的声音了吗？' })
            setTimeout(() => (btn.disabled = false), 1500)
            await refresh()
            return
          }
          if (act === 'file') {
            const input = q('[data-k="file"]')
            if (input) input.click()
          }
        })

        panel.addEventListener('change', async (event) => {
          const fileInput = event.target.closest('input[type="file"]')
          if (fileInput) {
            const file = fileInput.files && fileInput.files[0]
            fileInput.value = ''
            await 读文件(file)
            await refresh()
            return
          }
          const sel = event.target.closest('select[data-k]')
          if (!sel) return
          const k = sel.dataset.k
          if (k === 'ref') await post('/preset', { ref: sel.value })
          else if (k === 'model') await post('/preset', { model: sel.value })
          else if (k === 'style') await post('/preset', { style: sel.value })
          else if (k === 'speed') await post('/preset', { speed: Number(sel.value) })
          else if (k === 'maxChars') await post('/preset', { maxChars: Number(sel.value) })
          else if (k === 'volume') await post('/preset', { volume: Number(sel.value) })
          await refresh()
        })

        document.addEventListener('pointerdown', 手势解锁, true)
        document.addEventListener('keydown', 手势解锁, true)
        void 确保音频().then(() => {
          const ok = typeof EventSource !== 'undefined' && 打开SSE()
          // 浏览器不支持 SSE 或建连失败时退回 2 秒轮询；正常时靠推送更新，不再定时拉接口
          if (!ok) {
            轮询定时器 = setInterval(() => {
              if (!panel.hidden) void refresh()
            }, 2000)
          }
        })
        void refresh()

        return () => {
          if (轮询定时器) clearInterval(轮询定时器)
          clearTimeout(toastTimer)
          clearTimeout(结束定时器)
          document.removeEventListener('pointerdown', 手势解锁, true)
          document.removeEventListener('keydown', 手势解锁, true)
          document.removeEventListener('contextmenu', onContextMenu, true)
          document.removeEventListener('pointerdown', onDocPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('blur', hideMenu)
          if (es) {
            es.close()
            es = null
          }
          立即停止音频()
          try {
            if (audioCtx) audioCtx.close()
          } catch {}
          fab.remove()
          panel.remove()
          menu.remove()
          toast.remove()
          style.remove()
        }
      })
    }

    exports.apply = apply
    exports.inject = []
    return module.exports
  }
})
