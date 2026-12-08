import http from 'http';
import fs from 'fs';
import vm from 'vm';
import { spawn } from 'child_process';

const PORT = 8771;
const DELAY = { listUsers: 3000, getData: 8000, checkPin: 200 };
const counts = { listUsers: 0, getData: 0, checkPin: 0 };
let failListLeft = 1;
const timings = [];

function makeSheet(){
  const rows = [];
  function lastRow(){
    for (let i = rows.length - 1; i >= 0; i--){
      if ((rows[i] || []).some(c => c !== '' && c != null)) return i + 1;
    }
    return 0;
  }
  return {
    getLastRow: lastRow,
    getLastColumn(){ return rows.reduce((m, r) => Math.max(m, (r || []).length), 0); },
    getRange(r, c, numRows, numCols){
      const nR = numRows == null ? 1 : numRows;
      const nC = numCols == null ? 1 : numCols;
      return {
        setValues(vals){
          for (let i = 0; i < vals.length; i++){
            const rr = r - 1 + i;
            while (rows.length <= rr) rows.push([]);
            for (let j = 0; j < vals[i].length; j++) rows[rr][c - 1 + j] = vals[i][j];
          }
        },
        getValues(){
          const out = [];
          for (let i = 0; i < nR; i++){
            const src = rows[r - 1 + i] || [];
            const line = [];
            for (let j = 0; j < nC; j++){
              const v = src[c - 1 + j];
              line.push(v === undefined ? '' : v);
            }
            out.push(line);
          }
          return out;
        },
        clearContent(){
          for (let i = 0; i < nR; i++){
            const rr = rows[r - 1 + i];
            if (!rr) continue;
            for (let j = 0; j < nC; j++) rr[c - 1 + j] = '';
          }
        }
      };
    },
    setFrozenRows(){},
    clear(){ rows.length = 0; },
    _rows: rows
  };
}
function loadBackend(){
  const code = fs.readFileSync('/workspace/Code.gs', 'utf8');
  const context = {
    console,
    KH_SS: null,
    KH_TEST_FAIL_DROP: false,
    SpreadsheetApp: { getActiveSpreadsheet(){ return context.KH_SS; } },
    LockService: { getScriptLock(){ return { waitLock(){}, releaseLock(){} }; } },
    Utilities: { formatDate(date){ const z=n=>String(n).padStart(2,'0'); return date.getFullYear()+'-'+z(date.getMonth()+1)+'-'+z(date.getDate()); } },
    Session: { getScriptTimeZone(){ return 'America/New_York'; } },
    ContentService: { MimeType:{ JSON:'JSON' }, createTextOutput(s){ return { body:s, setMimeType(){ return this; } }; } },
    HtmlService: { XFrameOptionsMode:{ ALLOWALL:'ALLOWALL' }, createHtmlOutput(html){ const o={ _html:html }; o.setTitle=()=>o; o.addMetaTag=()=>o; o.setXFrameOptionsMode=()=>o; return o; } }
  };
  context.KH_SS = { _sheets:{}, getSheetByName(n){ return this._sheets[n]||null; }, insertSheet(n){ this._sheets[n]=makeSheet(); return this._sheets[n]; }, names(){ return Object.keys(this._sheets); } };
  vm.createContext(context);
  vm.runInContext(code, context);
  context.post = (action, extra) => JSON.parse(context.doPost({ postData:{ contents: JSON.stringify(Object.assign({ action }, extra||{})) } }).body);
  return context;
}
const backend = loadBackend();
backend.post('setInitialPin', { userId:'michael', newPin:'111' });
backend.post('saveWorkout', { userId:'michael', pin:'111', workout:{
  workoutId:'bench1', date:'2026-12-01', name:'Bench Press', status:'completed', updatedAt:5, notes:'',
  exercises:[{ name:'Bench Press', equipment:'Barbell', order:0, notes:'', sets:[
    { setNumber:1, weight:100, reps:8, completed:true, unit:'lbs' },
    { setNumber:2, weight:100, reps:8, completed:true, unit:'lbs' }
  ]}]
}});
const page = fs.readFileSync('/workspace/index.html','utf8')
  .replace(/const DEFAULT_API_URL = '[^']+';/, `const DEFAULT_API_URL = 'http://127.0.0.1:${PORT}/exec';`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/exec') { res.setHeader('content-type','text/html'); res.end(page); return; }
  const finish = (body, action) => {
    const started = Date.now();
    const delay = DELAY[action] || 0;
    setTimeout(() => {
      timings.push({ action, delay, servedMs: Date.now()-started });
      res.setHeader('content-type','application/json');
      res.end(body);
    }, delay);
  };
  if (req.method === 'GET') {
    const action = url.searchParams.get('action') || '';
    counts[action] = (counts[action]||0)+1;
    if (action === 'listUsers' && failListLeft > 0) {
      failListLeft--;
      finish(JSON.stringify({ ok:false, error:'temporary' }), 'listUsers');
      return;
    }
    const out = backend.doGet({ parameter:{ action } });
    finish(out.body || '{}', action);
    return;
  }
  let raw='';
  req.on('data', c => raw += c);
  req.on('end', () => {
    let action='';
    try { action = JSON.parse(raw||'{}').action || ''; } catch(e) {}
    counts[action] = (counts[action]||0)+1;
    const out = backend.doPost({ postData:{ contents: raw } });
    finish(out.body || '{}', action);
  });
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));
const t0 = Date.now();
const chrome = spawn('google-chrome', [
  '--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars',
  '--remote-debugging-port=9344','--user-data-dir=/tmp/kh-signin-chrome',
  '--window-size=390,844','about:blank'
], { stdio:'ignore' });
async function waitJson(u){
  const start=Date.now();
  while (Date.now()-start<15000) {
    try { return await (await fetch(u)).json(); } catch(e) { await sleep(200); }
  }
  throw new Error('no debugger');
}
const ver = await waitJson('http://127.0.0.1:9344/json/version');
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let seq=0; const pending=new Map();
ws.addEventListener('message', ev => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id); pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
  }
});
function send(method, params={}, sessionId){
  const id=++seq; const msg={id, method, params}; if(sessionId) msg.sessionId=sessionId;
  return new Promise((resolve,reject)=>{ pending.set(id,{resolve,reject}); ws.send(JSON.stringify(msg)); });
}
const { targetId } = await send('Target.createTarget', { url:`http://127.0.0.1:${PORT}/` });
const { sessionId:S } = await send('Target.attachToTarget', { targetId, flatten:true });
await send('Page.enable', {}, S);
await send('Runtime.enable', {}, S);
await send('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true }, S);
async function evalJs(expression){
  const r = await send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true }, S);
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0,400));
  return r.result && r.result.value;
}
async function text(){
  const r = await send('Runtime.evaluate', { expression:'document.body ? document.body.innerText : ""', returnByValue:true }, S);
  return (r.result && r.result.value) || '';
}
async function waitFor(needle, ms=20000){
  const start=Date.now();
  while (Date.now()-start<ms) {
    const t = await text();
    if (t && t.includes(needle)) return t;
    await sleep(100);
  }
  throw new Error('missing '+needle+' in '+String(await text()).slice(0,300));
}
async function shot(name){
  const r = await send('Page.captureScreenshot', { format:'png' }, S);
  fs.writeFileSync('/opt/cursor/artifacts/'+name, Buffer.from(r.data,'base64'));
}
async function click(label){
  const res = await evalJs(`(() => {
    const want=${JSON.stringify(label)};
    const el=[...document.querySelectorAll('button')].find(b => (b.innerText||'').trim()===want);
    if(!el || el.disabled) return el ? 'disabled' : 'missing';
    el.click(); return 'ok';
  })()`);
  if (res!=='ok') throw new Error('click '+label+' '+res);
}
const notes = [];
try {
  const namesAt = Date.now();
  const loginText = await waitFor("Who's training", 20000);
  const namesMs = Date.now()-namesAt;
  notes.push(['names screen ms (fail-first 3s + success 3s)', namesMs]);
  if (loginText.includes('Can\'t reach') || loginText.includes('signal')) throw new Error('showed old error copy');
  await evalJs(`document.getElementById('pinDot0').__stay=1`);
  await click('1');
  await click('1');
  const stayed = await evalJs(`document.getElementById('pinDot0').__stay===1 && document.getElementById('pinDot0').textContent==='•' && document.getElementById('pinDot1').textContent==='•' && document.getElementById('pinDot2').textContent===''`);
  notes.push(['pin dots survived without full redraw', stayed]);
  await shot('kh-pin-dots.png');
  const goAt = Date.now();
  await click('1');
  const second = await evalJs(`(() => { const b=document.getElementById('loginGo'); if(!b) return 'gone'; b.click(); return (b.disabled ? 'disabled' : 'live') + ':' + b.textContent; })()`);
  notes.push(['second GO while in flight', second]);
  await shot('kh-signing-in.png');
  await waitFor('FREE FORM', 5000);
  const homeMs = Date.now()-goAt;
  notes.push(['time to Home ms (checkPin is 200ms, getData is 8000ms)', homeMs]);
  await shot('kh-home-fast.png');
  const stillIn = await evalJs(`(() => { invalidateLoginAttempts(); return failLoginAttempt(1, {ok:false, error:'Wrong PIN'}); })()`);
  const name = await evalJs(`state.user && state.user.name`);
  notes.push(['late failure result', stillIn, 'still signed in as', name]);
  await waitFor('Bench Press', 15000);
  const historyMs = Date.now()-goAt;
  notes.push(['time until history arrived ms', historyMs]);
  await shot('kh-home-loaded.png');
  notes.push(['checkPin calls', counts.checkPin, 'getData calls', counts.getData, 'listUsers calls', counts.listUsers]);
} catch (e) {
  notes.push(['ERROR', e.message]);
  try { await shot('kh-signin-fail.png'); } catch (e2) {}
}
fs.writeFileSync('/opt/cursor/artifacts/kh-signin-timings.json', JSON.stringify({ notes, counts, timings, elapsed: Date.now()-t0 }, null, 2));
console.log(notes.map(n => n.join(' ')).join('\n'));
chrome.kill();
server.close();
process.exit(notes.some(n => n[0]==='ERROR' || n[1]===false) ? 1 : 0);
