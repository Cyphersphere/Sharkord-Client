// ═══════════════════════════════════════════════════════════════════════════
//  Sharkord Desktop Client — main process
// ═══════════════════════════════════════════════════════════════════════════
const {
  app, BrowserWindow, ipcMain, shell, desktopCapturer, session,
} = require('electron')
const { spawn }  = require('child_process')
const http       = require('http')
const path       = require('path')
const fs         = require('fs')
const os         = require('os')

// ── Debug logger ─────────────────────────────────────────────────────────
let _logPath = null
function debugLog (...a) {
  const line = new Date().toISOString().slice(11,23) + ' | ' + a.join(' ')
  console.log(line)
  if (_logPath) try { fs.appendFileSync(_logPath, line + '\n') } catch (_) {}
}

// ── Config ────────────────────────────────────────────────────────────────
function loadConfig () {
  for (const p of [
    path.join(process.resourcesPath, 'server.config.json'),
    path.join(__dirname, '..', 'server.config.json'),
  ]) { try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p,'utf8')) } catch {} }
  return {}
}
const config = loadConfig()

const settingsPath     = path.join(app.getPath('userData'), 'ptt-settings.json')
const loadUserSettings = () => { try { return JSON.parse(fs.readFileSync(settingsPath,'utf8')) } catch { return {} } }
const saveUserSettings = s  => { try { fs.writeFileSync(settingsPath, JSON.stringify(s,null,2)) } catch {} }
const effectiveSettings= () => {
  const u = loadUserSettings()
  // Accept both {pttKey} (canonical) and {ptt} (page format) from storage
  return {
    pttKey:    u.pttKey    ?? u.ptt    ?? config.pttKey    ?? ' ',
    muteKey:   u.muteKey   ?? u.mute   ?? config.muteKey   ?? 'm',
    deafenKey: u.deafenKey ?? u.deafen ?? config.deafenKey ?? 'd',
  }
}

// ── Key tables ────────────────────────────────────────────────────────────
const isMouseKey    = k => k && k.startsWith('Mouse')
const mouseButtonOf = k => parseInt(k.replace('Mouse',''), 10)

const KEY_TO_VK = {
  ' ':0x20,
  'a':0x41,'b':0x42,'c':0x43,'d':0x44,'e':0x45,'f':0x46,'g':0x47,'h':0x48,
  'i':0x49,'j':0x4A,'k':0x4B,'l':0x4C,'m':0x4D,'n':0x4E,'o':0x4F,'p':0x50,
  'q':0x51,'r':0x52,'s':0x53,'t':0x54,'u':0x55,'v':0x56,'w':0x57,'x':0x58,
  'y':0x59,'z':0x5A,
  'F1':0x70,'F2':0x71,'F3':0x72,'F4':0x73,'F5':0x74,'F6':0x75,
  'F7':0x76,'F8':0x77,'F9':0x78,'F10':0x79,'F11':0x7A,'F12':0x7B,
  'CapsLock':0x14,'Tab':0x09,'Enter':0x0D,'Backspace':0x08,'Escape':0x1B,
  'ArrowLeft':0x25,'ArrowRight':0x27,'ArrowUp':0x26,'ArrowDown':0x28,
  '0':0x30,'1':0x31,'2':0x32,'3':0x33,'4':0x34,
  '5':0x35,'6':0x36,'7':0x37,'8':0x38,'9':0x39,
  'Mouse1':0x01,'Mouse2':0x02,'Mouse3':0x04,'Mouse4':0x05,'Mouse5':0x06,
}
const getVKCode = k => KEY_TO_VK[k] ?? KEY_TO_VK[(k||'').toLowerCase()]

const KEY_TO_SCAN = {
  ' ':57,'a':30,'b':48,'c':46,'d':32,'e':18,'f':33,'g':34,'h':35,
  'i':23,'j':36,'k':37,'l':38,'m':50,'n':49,'o':24,'p':25,'q':16,
  'r':19,'s':31,'t':20,'u':22,'v':47,'w':17,'x':45,'y':21,'z':44,
  'F1':59,'F2':60,'F3':61,'F4':62,'F5':63,'F6':64,
  'F7':65,'F8':66,'F9':67,'F10':68,'F11':87,'F12':88,
  'CapsLock':58,'Tab':15,'Enter':28,'Backspace':14,'Escape':1,
  'ArrowLeft':75,'ArrowRight':77,'ArrowUp':72,'ArrowDown':80,
  '1':2,'2':3,'3':4,'4':5,'5':6,'6':7,'7':8,'8':9,'9':10,'0':11,
}

// ── SSE server ────────────────────────────────────────────────────────────
let _pttPort    = 38482
let _sseClients = []

function startSSEServer (port) {
  port = port || 38482
  const srv = http.createServer((req, res) => {
    if (req.url !== '/ptt') { res.writeHead(404).end(); return }
    res.writeHead(200, {
      'Content-Type':'text/event-stream', 'Cache-Control':'no-cache',
      'Connection':'keep-alive', 'Access-Control-Allow-Origin':'*',
    })
    res.write('retry: 500\n\n')
    _sseClients.push(res)
    debugLog('SSE client connected — total:', _sseClients.length)
    req.on('close', () => {
      _sseClients = _sseClients.filter(c => c !== res)
      debugLog('SSE client disconnected — total:', _sseClients.length)
    })
  })
  srv.on('error', e => { if (e.code === 'EADDRINUSE') startSSEServer(port + 1) })
  srv.listen(port, '127.0.0.1', () => { _pttPort = port; debugLog('SSE listening on port', port) })
}

function sseBroadcast (dir) {
  debugLog('SSE broadcast:', dir, '→', _sseClients.length, 'client(s)')
  _sseClients.forEach(r => { try { r.write('data: ' + dir + '\n\n') } catch (_) {} })
}

// ── PTT send (repeat while held) ─────────────────────────────────────────
let _pttRepeatTimer = null
let _pttKeyDown     = false

function _deliver (isDown) {
  const dir = isDown ? 'down' : 'up'
  sseBroadcast(dir)
  if (!win || win.isDestroyed()) return
  win.webContents.send(isDown ? 'ptt-down' : 'ptt-up')
  win.webContents.executeJavaScript(
    isDown
      ? 'if(window.__sharkordPTT){window.__sharkordPTT.pttStart();1}'
      : 'if(window.__sharkordPTT){window.__sharkordPTT.pttStop();1}'
  ).then(r => debugLog('execJS result:', r, '('+dir+')')).catch(() => {})
}

function sendPTT (dir) {
  debugLog('sendPTT:', dir, '| SSE clients:', _sseClients.length)
  if (dir === 'down') {
    if (_pttKeyDown) return
    _pttKeyDown = true
    _deliver(true)
    try { win && win.flashFrame(true) } catch (_) {}
    _pttRepeatTimer = setInterval(() => _deliver(true), 50)
  } else {
    _pttKeyDown = false
    if (_pttRepeatTimer) { clearInterval(_pttRepeatTimer); _pttRepeatTimer = null }
    _deliver(false)
    try { win && win.flashFrame(false) } catch (_) {}
  }
}

// ── PowerShell PTT monitor ────────────────────────────────────────────────
//   Reads ptt-monitor.ps1 from the app bundle — no embedded strings,
//   no escaping issues. Substitutes __VK__ with the actual virtual-key code.
let _psProc      = null
let _psTmpScript = path.join(os.tmpdir(), 'sharkord-ptt.ps1')
let _currentPTTKey = effectiveSettings().pttKey

function startPSMonitor (key) {
  if (_psProc) { try { _psProc.kill('SIGKILL') } catch (_) {} ; _psProc = null }

  const vk = getVKCode(key)
  if (!vk) { debugLog('[PS] No VK code for key:', JSON.stringify(key)); return }

  // Read the standalone PS template and inject the VK code
  const tmplPath = path.join(__dirname, 'ptt-monitor.ps1')
  let psScript
  try {
    psScript = fs.readFileSync(tmplPath, 'utf8').replace('__VK__', String(vk))
    debugLog('[PS] template loaded from', tmplPath)
  } catch (e) {
    debugLog('[PS] ERROR reading ptt-monitor.ps1:', e.message)
    return
  }

  try { fs.writeFileSync(_psTmpScript, psScript, 'utf8') }
  catch (e) { debugLog('[PS] ERROR writing tmp script:', e.message); return }

  _psProc = spawn('powershell', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', _psTmpScript,
    '-ParentPid', String(process.pid),   // PS uses this to detect Electron exit
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  // stdin is 'ignore' — the previous 'pipe' caused Console.In.Peek() to
  // block forever (open pipe with no data ≠ EOF in .NET).

  let buf = ''
  _psProc.stdout.on('data', chunk => {
    buf += chunk.toString()
    const lines = buf.split(/\r?\n/)
    buf = lines.pop()
    lines.forEach(line => {
      const ev = line.trim()
      if (!ev) return
      debugLog('[PS-OUT]', ev)
      if (ev === 'READY') {
        debugLog('[PS] Ready — monitoring VK 0x' + vk.toString(16), JSON.stringify(key))
      } else if (ev.startsWith('COREAUDIO:') || ev.startsWith('MIC:')) {
        // Forward status to the page debug panel
        if (win && !win.isDestroyed()) {
          win.webContents.executeJavaScript(
            'window._srdSetStatus&&window._srdSetStatus(' + JSON.stringify(ev) + ')'
          ).catch(() => {})
        }
      } else if (ev === 'd') {
        sendPTT('down')
      } else if (ev === 'u') {
        sendPTT('up')
      }
    })
  })

  _psProc.stderr.on('data', chunk => {
    chunk.toString().split(/\r?\n/).forEach(l => { if (l.trim()) debugLog('[PS-ERR]', l.trim()) })
  })

  _psProc.on('exit', code => { _psProc = null; debugLog('[PS] process exited:', code) })
  debugLog('[PS] spawned — VK 0x' + vk.toString(16), '(' + JSON.stringify(key) + ')')
}

// ── uiohook (backup / Linux) ──────────────────────────────────────────────
let uIOhook = null
function startUiohook () {
  try {
    uIOhook = require('uiohook-napi').uIOhook
    uIOhook.on('keydown', e => {
      if (isMouseKey(_currentPTTKey)) return
      const code = KEY_TO_SCAN[_currentPTTKey] ?? KEY_TO_SCAN[(_currentPTTKey||'').toLowerCase()]
      if (code && e.keycode === code) sendPTT('down')
    })
    uIOhook.on('keyup', e => {
      if (isMouseKey(_currentPTTKey)) return
      const code = KEY_TO_SCAN[_currentPTTKey] ?? KEY_TO_SCAN[(_currentPTTKey||'').toLowerCase()]
      if (code && e.keycode === code) sendPTT('up')
    })
    uIOhook.on('mousedown', e => { if (isMouseKey(_currentPTTKey) && e.button === mouseButtonOf(_currentPTTKey)) sendPTT('down') })
    uIOhook.on('mouseup',   e => { if (isMouseKey(_currentPTTKey) && e.button === mouseButtonOf(_currentPTTKey)) sendPTT('up')   })
    uIOhook.start()
    debugLog('[uiohook] started')
  } catch (e) { debugLog('[uiohook] unavailable:', e.message) }
}

function updatePTTKey (k) {
  _currentPTTKey = k
  debugLog('PTT key changed →', JSON.stringify(k))
  if (process.platform === 'win32') startPSMonitor(k)
}

// ── Chromium flags ────────────────────────────────────────────────────────
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('ignore-certificate-errors')
app.on('certificate-error', (ev,_wc,_url,_err,_cert,cb) => { ev.preventDefault(); cb(true) })

// ── Page script ───────────────────────────────────────────────────────────
function buildPageScript (s, ssePort) {
  const ptt    = JSON.stringify(s.pttKey)
  const mute   = JSON.stringify(s.muteKey.toLowerCase())
  const deafen = JSON.stringify(s.deafenKey.toLowerCase())

  // NOTE: All $ in PowerShell/template contexts are handled externally.
  // This function only produces vanilla JS injected into the Sharkord page.
  return `
(function(){
  if(window.__srdLoaded){window.__sharkordPTT&&window.__sharkordPTT.refreshKeys();return}
  window.__srdLoaded=true

  var _tracks=[],_ptt=false,_muted=false,_deafened=false
  var _keys={ptt:${ptt},mute:${mute},deafen:${deafen}}
  try{var sk=JSON.parse(localStorage.getItem('__srd_keys')||'null');if(sk){
    _keys=sk
    // Sync localStorage keys back to main process so the PS monitor uses the
    // correct VK code (fixes key desync between page and main process).
    if(window.electronAPI&&window.electronAPI.saveSettings){
      window.electronAPI.saveSettings(sk)
    }
  }}catch(_){}

  function applyMic(){_tracks.forEach(function(t){try{t.enabled=_ptt&&!_muted}catch(_){}})}
  function applyDeafen(){document.querySelectorAll('audio,video').forEach(function(el){el.muted=_deafened})}

  /* Hook getUserMedia */
  try{
    var _gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia=async function(c){
      var stream=await _gum(c)
      if(c&&c.audio)stream.getAudioTracks().forEach(function(t){
        if(!_tracks.includes(t)){_tracks.push(t);t.enabled=_ptt&&!_muted}
      })
      return stream
    }
  }catch(e){console.warn('[PTT] gUM hook:',e.message)}

  /* Hook RTCPeerConnection.addTrack */
  try{
    var _origAdd=RTCPeerConnection.prototype.addTrack
    RTCPeerConnection.prototype.addTrack=function(track){
      if(track.kind==='audio'&&!_tracks.includes(track)){_tracks.push(track);track.enabled=_ptt&&!_muted}
      return _origAdd.apply(this,arguments)
    }
  }catch(e){console.warn('[PTT] RTC hook:',e.message)}

  /* 80 ms enforcement — prevents Sharkord VAD from overriding our state */
  setInterval(function(){_tracks.forEach(function(t){try{t.enabled=_ptt&&!_muted}catch(_){}})},80)

  /* Public API */
  window.__sharkordPTT={
    pttStart(){_ptt=true;applyMic()},
    pttStop (){_ptt=false;applyMic()},
    toggleMute  (){_muted=!_muted;applyMic()},
    toggleDeafen(){_deafened=!_deafened;applyDeafen()},
    refreshKeys (){try{var s=JSON.parse(localStorage.getItem('__srd_keys')||'null');if(s)_keys=s}catch(_){}},
    getStatus   (){return{ptt:_ptt,muted:_muted,deafened:_deafened,tracks:_tracks.length}},
  }

  /* ── Debug helpers (called from main process via executeJavaScript) ── */
  var _caStatus='waiting…', _micStatus='?', _lastEvt='none', _sseOk=false
  window._srdDebug=function(){
    return JSON.stringify({
      ts:new Date().toISOString().slice(11,23),
      ptt:_ptt, muted:_muted,
      trackCount:_tracks.length,
      trackEnabled:_tracks.map(function(t,i){return i+':'+t.enabled}),
      sseOk:_sseOk,
      lastEvt:_lastEvt,
      caStatus:_caStatus,
      micStatus:_micStatus,
    })
  }
  window._srdSetStatus=function(s){
    if(s.startsWith('COREAUDIO:')) _caStatus=s.replace('COREAUDIO:','')
    if(s.startsWith('MIC:'))       _micStatus=s.replace('MIC:','')
    var dca=document.getElementById('d-ca')
    var dmic=document.getElementById('d-mic')
    if(dca){dca.textContent=_caStatus.substring(0,55);dca.style.color=_caStatus.startsWith('OK')?'#00e57d':'#ff4059'}
    if(dmic){dmic.textContent=_micStatus}
  }

  /* SSE — receives pttStart/pttStop from main process */
  ;(function connectSSE(){
    try{
      var es=new EventSource('http://127.0.0.1:${ssePort}/ptt')
      es.onopen=function(){_sseOk=true}
      es.onmessage=function(e){
        _lastEvt=e.data+'@'+new Date().toLocaleTimeString()
        if(e.data==='down'){window.__sharkordPTT.pttStart()}
        if(e.data==='up')  {window.__sharkordPTT.pttStop() }
      }
      es.onerror=function(){_sseOk=false;es.close();setTimeout(connectSSE,2000)}
    }catch(e){_sseOk=false}
  })()

  /* IPC backup */
  document.addEventListener('__srd_ptt_down',function(){window.__sharkordPTT.pttStart()})
  document.addEventListener('__srd_ptt_up',  function(){window.__sharkordPTT.pttStop() })

  /* In-window keyboard / mouse listeners (when window IS focused) */
  var BM={0:1,1:3,2:2,3:4,4:5}
  document.addEventListener('keydown',function(e){
    if(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA')return
    if(e.key===_keys.ptt&&!e.repeat){if(e.key===' ')e.preventDefault();window.__sharkordPTT.pttStart()}
    if(e.key.toLowerCase()===_keys.mute&&!e.repeat)  window.__sharkordPTT.toggleMute()
    if(e.key.toLowerCase()===_keys.deafen&&!e.repeat) window.__sharkordPTT.toggleDeafen()
  },true)
  document.addEventListener('keyup',function(e){if(e.key===_keys.ptt)window.__sharkordPTT.pttStop()},true)
  document.addEventListener('mousedown',function(e){var b=BM[e.button]!==undefined?BM[e.button]:e.button+1;if('Mouse'+b===_keys.ptt)window.__sharkordPTT.pttStart()},true)
  document.addEventListener('mouseup',  function(e){var b=BM[e.button]!==undefined?BM[e.button]:e.button+1;if('Mouse'+b===_keys.ptt)window.__sharkordPTT.pttStop() },true)

  /* ── Floating overlay ─────────────────────────────────────────────── */
  var host=document.createElement('div')
  host.id='__srd_host'
  Object.assign(host.style,{position:'fixed',bottom:'12px',right:'12px',zIndex:'2147483647'})
  document.body.appendChild(host)
  var shadow=host.attachShadow({mode:'open'})

  shadow.innerHTML='<style>'+
    '*{box-sizing:border-box;margin:0;padding:0;font-family:monospace;}'+
    '#btn{width:38px;height:38px;border-radius:50%;cursor:pointer;background:#0d1420;border:1.5px solid rgba(0,210,255,.35);color:#00d2ff;font-size:16px;display:flex;align-items:center;justify-content:center;transition:all .15s;}'+
    '#btn:hover{background:rgba(0,210,255,.12);}'+
    '#btn.tx{border-color:#00e57d;color:#00e57d;box-shadow:0 0 10px rgba(0,229,125,.4);}'+
    '#btn.mut{border-color:#ff4059;color:#ff4059;}'+
    '#panel{position:absolute;bottom:46px;right:0;width:230px;background:#0d1420;border:1px solid rgba(0,210,255,.2);border-radius:8px;padding:14px;box-shadow:0 8px 32px rgba(0,0,0,.7);}'+
    'h3{font-size:10px;letter-spacing:.1em;color:#4a6b7a;text-transform:uppercase;margin-bottom:10px;}'+
    '.row{display:flex;align-items:center;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(0,210,255,.07);}'+
    '.row:last-of-type{border:none;}'+
    '.lbl{font-size:11px;color:#8aabb5;}'+
    '.key{padding:3px 8px;border-radius:4px;font-size:11px;font-weight:700;cursor:pointer;min-width:60px;text-align:center;background:rgba(0,0,0,.4);border:1px solid rgba(0,210,255,.25);color:#dceef5;transition:all .1s;}'+
    '.key:hover{border-color:rgba(0,210,255,.6);}'+
    '.key.on{border-color:#00d2ff;color:#00d2ff;animation:bl .6s step-start infinite;}'+
    '@keyframes bl{50%{opacity:0}}'+
    '.dbg{margin-top:10px;padding-top:8px;border-top:1px solid rgba(0,210,255,.1);}'+
    '.dbg h3{color:#856c00;}'+
    '.drow{display:flex;justify-content:space-between;padding:2px 0;font-size:10px;}'+
    '.dk{color:#5a7a8a;}.dv{color:#aaa;text-align:right;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'+
    '.ok{color:#00e57d;}.err{color:#ff4059;}'+
    '.btns{display:flex;gap:4px;margin-top:8px;}'+
    '.btn{flex:1;padding:3px;border-radius:4px;cursor:pointer;border:1px solid rgba(0,210,255,.3);background:rgba(0,210,255,.08);color:#00d2ff;font-family:monospace;font-size:10px;}'+
    '.tip{font-size:9px;color:#3a5a6a;margin-top:8px;line-height:1.5;}'+
    '</style>'+
    '<div id="btn" title="PTT / Debug">&#127897;</div>'+
    '<div id="panel" hidden>'+
      '<h3>PTT Settings</h3>'+
      '<div class="row"><span class="lbl">Push to Talk</span><button class="key" id="kp"></button></div>'+
      '<div class="row"><span class="lbl">Mute</span><button class="key" id="km"></button></div>'+
      '<div class="row"><span class="lbl">Deafen</span><button class="key" id="kd"></button></div>'+
      '<div class="dbg">'+
        '<h3>Diagnostics</h3>'+
        '<div class="drow"><span class="dk">Core Audio</span><span class="dv" id="d-ca">waiting…</span></div>'+
        '<div class="drow"><span class="dk">Mic state</span><span class="dv" id="d-mic">?</span></div>'+
        '<div class="drow"><span class="dk">SSE</span><span class="dv" id="d-sse">…</span></div>'+
        '<div class="drow"><span class="dk">Tracks</span><span class="dv" id="d-tr">0</span></div>'+
        '<div class="drow"><span class="dk">PTT</span><span class="dv" id="d-ptt">off</span></div>'+
        '<div class="drow"><span class="dk">Last event</span><span class="dv" id="d-ev">none</span></div>'+
        '<div class="btns">'+
          '<button class="btn" id="d-on">&#9654; PTT On</button>'+
          '<button class="btn" id="d-off">&#9632; PTT Off</button>'+
        '</div>'+
      '</div>'+
      '<p class="tip">Click a key button then press any key or mouse button.</p>'+
    '</div>'

  var btn=shadow.getElementById('btn'),panel=shadow.getElementById('panel')
  var kp=shadow.getElementById('kp'),km=shadow.getElementById('km'),kd=shadow.getElementById('kd')
  var ML={1:'M-Left',2:'M-Right',3:'M-Mid',4:'M-Back',5:'M-Fwd'}
  function lbl(k){if(!k)return'?';if(k.startsWith('Mouse'))return ML[parseInt(k.replace('Mouse',''))]||k;if(k===' ')return'SPACE';return k.length===1?k.toUpperCase():k}
  function refresh(){kp.textContent=lbl(_keys.ptt);km.textContent=lbl(_keys.mute);kd.textContent=lbl(_keys.deafen)}
  refresh()
  btn.addEventListener('click',function(){panel.hidden=!panel.hidden})
  shadow.getElementById('d-on').addEventListener('click',function(){window.__sharkordPTT.pttStart()})
  shadow.getElementById('d-off').addEventListener('click',function(){window.__sharkordPTT.pttStop()})

  var _listen=null
  function listenFor(field,el){
    if(_listen)return;_listen=field;el.classList.add('on');el.textContent='…'
    function done(key){
      if(['Control','Shift','Alt','Meta'].includes(key)){cancel();return}
      _keys[field]=key;localStorage.setItem('__srd_keys',JSON.stringify(_keys))
      if(window.electronAPI&&window.electronAPI.saveSettings)window.electronAPI.saveSettings({..._keys})
      el.classList.remove('on');_listen=null;refresh()
      window.removeEventListener('keydown',kh,{capture:true})
      window.removeEventListener('mousedown',mh,{capture:true})
    }
    function cancel(){el.classList.remove('on');el.textContent=lbl(_keys[field]);_listen=null;window.removeEventListener('keydown',kh,{capture:true});window.removeEventListener('mousedown',mh,{capture:true})}
    var kh=function(e){e.preventDefault();e.stopPropagation();if(e.key==='Escape'){cancel();return}done(e.key)}
    var mh=function(e){e.preventDefault();e.stopPropagation();var u=BM[e.button]!==undefined?BM[e.button]:e.button+1;done('Mouse'+u)}
    window.addEventListener('keydown',kh,{capture:true})
    window.addEventListener('mousedown',mh,{capture:true})
  }
  kp.addEventListener('click',function(){listenFor('ptt',kp)})
  km.addEventListener('click',function(){listenFor('mute',km)})
  kd.addEventListener('click',function(){listenFor('deafen',kd)})

  /* Update panel every 500 ms */
  setInterval(function(){
    var s=window.__sharkordPTT&&window.__sharkordPTT.getStatus();if(!s)return
    btn.classList.toggle('tx',s.ptt);btn.classList.toggle('mut',s.muted&&!s.ptt)
    btn.textContent=s.ptt?'\\u{1F4E1}':s.muted?'\\u{1F507}':'\\u{1F3A7}'
    shadow.getElementById('d-sse').textContent=_sseOk?'Connected':'NOT connected'
    shadow.getElementById('d-sse').className='dv '+(  _sseOk?'ok':'err')
    shadow.getElementById('d-tr').textContent=_tracks.length+' ('+_tracks.map(function(t){return t.enabled?'on':'off'}).join(',')+')'
    shadow.getElementById('d-ptt').textContent=s.ptt?'ON':'off'
    shadow.getElementById('d-ev').textContent=_lastEvt
  },500)

  console.info('[Sharkord] PTT ready, SSE port ${ssePort}')
})()
`
}

// ── Screen picker ─────────────────────────────────────────────────────────
let _pickerWin = null, _displayCallback = null, _pickerSources = []

ipcMain.on('picker-selected', (_e, id) => {
  const cb = _displayCallback; _displayCallback = null
  const src = _pickerSources.find(s => s.id === id)
  if (cb) cb(src ? { video: src } : {})
  if (_pickerWin && !_pickerWin.isDestroyed()) _pickerWin.close()
})
ipcMain.on('picker-cancelled', () => {
  const cb = _displayCallback; _displayCallback = null
  if (cb) cb({})
  if (_pickerWin && !_pickerWin.isDestroyed()) _pickerWin.close()
})

// ── Main window ───────────────────────────────────────────────────────────
let win

function createWindow () {
  const iconPath = path.join(__dirname,'..','build', process.platform==='win32'?'icon.ico':'icon.png')
  win = new BrowserWindow({
    width:1280, height:800, minWidth:880, minHeight:600,
    title: config.serverName || 'Sharkord',
    backgroundColor:'#07090d', autoHideMenuBar:true,
    webPreferences:{
      preload: path.join(__dirname,'preload.js'),
      contextIsolation:true, nodeIntegration:false,
      backgroundThrottling:false,
    },
    ...(fs.existsSync(iconPath) ? { icon:iconPath } : {}),
    show:false,
  })

  win.loadURL(config.serverUrl || 'about:blank').catch(() => {
    win.loadURL(
      'data:text/html,<body style="margin:0;background:%2307090d;color:%23ddd;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><div><h2 style="color:%23ff4059">Server unreachable</h2><p style="opacity:.6">' +
      (config.serverUrl||'no URL set') + '</p></div></body>'
    )
  })

  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      win.webContents.executeJavaScript(buildPageScript(effectiveSettings(), _pttPort)).catch(() => {})
    }, 1200)
  })

  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action:'deny' } })
  win.webContents.on('before-input-event', (_e, inp) => {
    if (inp.control && inp.shift && inp.key.toLowerCase()==='i') {
      win.webContents.isDevToolsOpened() ? win.webContents.closeDevTools() : win.webContents.openDevTools()
    }
  })
  win.once('ready-to-show', () => win.show())
}

// ── App startup ───────────────────────────────────────────────────────────
app.whenReady().then(() => {
  _logPath = path.join(app.getPath('userData'), 'ptt-debug.log')
  fs.writeFileSync(_logPath, '=== Sharkord PTT Debug Log ===\n' + new Date() + '\n\n')
  debugLog('App ready | platform:', process.platform)
  debugLog('PTT key:', JSON.stringify(effectiveSettings().pttKey))
  debugLog('Log file:', _logPath)

  startSSEServer()

  // Strip CSP so the page can connect to our localhost SSE server
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const h = { ...details.responseHeaders }
    delete h['content-security-policy']
    delete h['content-security-policy-report-only']
    cb({ responseHeaders: h })
  })

  // Screen share picker
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types:['screen','window'], thumbnailSize:{width:320,height:200},
      })
      _displayCallback = callback
      _pickerSources   = sources
      _pickerWin = new BrowserWindow({
        width:660, height:480, parent:win, modal:false,
        title:'Share Screen', backgroundColor:'#07090d', resizable:false,
        webPreferences:{ preload:path.join(__dirname,'picker-preload.js'), contextIsolation:true, nodeIntegration:false },
      })
      _pickerWin.setMenuBarVisibility(false)
      _pickerWin.loadFile(path.join(__dirname,'picker.html'))
      _pickerWin.webContents.on('did-finish-load', () => {
        _pickerWin.webContents.send('sources', sources.map(s=>({id:s.id,name:s.name,thumbnail:s.thumbnail.toDataURL()})))
      })
      _pickerWin.on('closed', () => {
        const cb = _displayCallback; _displayCallback = null
        if (cb) cb({})
        _pickerWin = null
      })
    } catch (e) { debugLog('[screen-share] error:', e.message); callback({}) }
  })

  createWindow()
  startUiohook()

  if (process.platform === 'win32') {
    startPSMonitor(effectiveSettings().pttKey)
  }



  // Poll page status every 3 s → debug log
  setInterval(() => {
    if (!win || win.isDestroyed()) return
    win.webContents.executeJavaScript(
      'window._srdDebug?window._srdDebug():JSON.stringify({error:"not_injected"})'
    ).then(r => debugLog('[PAGE]', r)).catch(() => {})
  }, 3000)
})

// ── IPC ───────────────────────────────────────────────────────────────────
ipcMain.handle('get-config',    () => config)
ipcMain.handle('load-settings', () => loadUserSettings())
ipcMain.handle('save-settings', (_e, s) => {
  // Page sends {ptt, mute, deafen}; storage uses {pttKey, muteKey, deafenKey}.
  // Normalise so both sides agree and saves are readable on next load.
  const norm = {
    pttKey:    s.pttKey    ?? s.ptt,
    muteKey:   s.muteKey   ?? s.mute,
    deafenKey: s.deafenKey ?? s.deafen,
  }
  Object.keys(norm).forEach(k => norm[k] === undefined && delete norm[k])
  saveUserSettings({ ...loadUserSettings(), ...norm })
  if (norm.pttKey !== undefined) {
    debugLog('PTT key updated via IPC →', JSON.stringify(norm.pttKey))
    updatePTTKey(norm.pttKey)
  }
})

// ── Lifecycle ─────────────────────────────────────────────────────────────
app.on('window-all-closed', () => {
  if (_pttRepeatTimer) { clearInterval(_pttRepeatTimer); _pttRepeatTimer = null }
  // PS script detects parent exit via Get-Process and unmutes the mic automatically.
  // Force-kill it after 1.5 s if it hasn't exited on its own.
  if (_psProc) {
    setTimeout(() => { try { _psProc.kill('SIGKILL') } catch (_) {} }, 1500)
  }
  if (uIOhook) { try { uIOhook.stop() } catch (_) {} }
  if (process.platform !== 'darwin') app.quit()
})
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
