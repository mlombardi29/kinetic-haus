import http from 'http';
import fs from 'fs';
import vm from 'vm';
import { spawn } from 'child_process';

const PORT = 8772;
const DELAY = { listUsers: 200, checkPin: 200, getSummary: 1000, getData: 8000 };
const counts = {};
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
backend.post('saveDay', { userId:'michael', pin:'111', day:{
  name:'Push',
  exercises:[{ name:'Bench Press', sets:2, order:0, equipment:'Barbell' }]
}});
backend.post('saveSettings', { userId:'michael', pin:'111', settings:{ bodyWeight:100 } });
backend.post('saveDay', { userId:'michael', pin:'111', day:{
  name:'Core',
  exercises:[{ name:'Push-Ups', sets:1, order:0, equipment:'' }]
}});
backend.post('saveWorkout', { userId:'michael', pin:'111', workout:{
  workoutId:'core1', date:'2026-12-03', name:'Core', status:'completed', updatedAt:6, notes:'',
  exercises:[{ name:'Push-Ups', equipment:'', order:0, notes:'', sets:[
    { setNumber:1, weight:'', reps:8, completed:true, unit:'lbs' }
  ]}]
}});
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
  '--remote-debugging-port=9346','--user-data-dir=/tmp/kh-summary-chrome',
  '--window-size=390,844','about:blank'
], { stdio:'ignore' });
async function waitJson(u){
  const start=Date.now();
  while (Date.now()-start<15000) {
    try { return await (await fetch(u)).json(); } catch(e) { await sleep(200); }
  }
  throw new Error('no debugger');
}
const ver = await waitJson('http://127.0.0.1:9346/json/version');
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0,500));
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
  throw new Error('missing '+needle+' in '+String(await text()).slice(0,400));
}
async function shot(name){
  const r = await send('Page.captureScreenshot', { format:'png' }, S);
  fs.writeFileSync('/opt/cursor/artifacts/'+name, Buffer.from(r.data,'base64'));
}
async function click(label){
  const res = await evalJs(`(() => {
    const want=${JSON.stringify(label)};
    const el=[...document.querySelectorAll('button')].find(b => (b.innerText||'').replace(/\\s+/g,' ').trim()===want);
    if(!el || el.disabled) return el ? 'disabled:'+el.innerText : 'missing';
    el.click(); return 'ok';
  })()`);
  if (res!=='ok') throw new Error('click '+label+' '+res);
}
const notes = [];
try {
  await waitFor("Who's training", 10000);
  const goAt = Date.now();
  await click('1'); await click('1'); await click('1');
  await waitFor('FREE FORM', 5000);
  const homeMs = Date.now()-goAt;
  notes.push(['time to Home ms (before the 1s summary)', homeMs]);
  notes.push(['getData calls at Home', counts.getData||0]);
  const recordsAt = Date.now();
  await waitFor('Push', 8000);
  notes.push(['time until records arrived ms', Date.now()-recordsAt]);
  notes.push(['getData calls after summary', counts.getData||0, 'getSummary calls', counts.getSummary||0]);
  if ((counts.getData||0) !== 0) throw new Error('Home called full history');
  await shot('kh-sum-home.png');

  await evalJs(`document.querySelector('[data-act="startDay"]').click()`);
  await waitFor('FOCUS', 4000);
  await evalJs(`([...document.querySelectorAll('button')].find(b=>(b.innerText||'').includes('GO'))||{}).click()`);
  await evalJs(`toggleCollapse(0)`);
  await waitFor('EVERYDAY BEST', 3000);
  const hint = await evalJs(`(() => {
    const box=document.querySelector('[data-row="0-0"]');
    const inputs=[...box.querySelectorAll('input')];
    return inputs.map(i=>i.placeholder).join(',');
  })()`);
  notes.push(['grey placeholders', hint]);
  if (!String(hint).startsWith('100')) throw new Error('grey number was not the summary best: '+hint);
  async function mark(row, weight, reps){
    const res = await evalJs(`(() => {
      const box=document.querySelector('[data-row=${JSON.stringify(row)}]');
      if(!box) return 'missing';
      const inputs=[...box.querySelectorAll('input')];
      const set=(el,v)=>{ el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); };
      set(inputs[0], ${JSON.stringify(weight)});
      set(inputs[1], ${JSON.stringify(reps)});
      box.querySelector('button').click();
      return 'ok';
    })()`);
    if (res!=='ok') throw new Error('mark '+row+' '+res);
  }
  await mark('0-0','110','8');
  await mark('0-1','110','8');
  await waitFor('NEW EVERYDAY MAX', 4000);
  notes.push(['getData calls after logging a PR', counts.getData||0]);
  if ((counts.getData||0) !== 0) throw new Error('logging a set called full history');
  await shot('kh-sum-log.png');
  await evalJs(`_celebQueue.length=0; closeModal();`);
  await sleep(200);
  await evalJs(`go('history')`);
  await waitFor('Load history', 3000);
  notes.push(['getData calls on History before the button', counts.getData||0]);
  if ((counts.getData||0) !== 0) throw new Error('opening History called full history');
  await shot('kh-sum-history-before.png');
  const loadAt = Date.now();
  await click('Load history');
  const searchStart = Date.now();
  let foundSearch = false;
  while (Date.now()-searchStart < 15000) {
    foundSearch = await evalJs(`!!document.querySelector('input[placeholder="Search workouts or exercises"]')`);
    if (foundSearch) break;
    await sleep(200);
  }
  if (!foundSearch) throw new Error('full history did not open: '+String(await text()).slice(0,300));
  notes.push(['full history load ms (server delay is 8000)', Date.now()-loadAt]);
  notes.push(['getData calls after Load history', counts.getData||0]);
  if ((counts.getData||0) !== 1) throw new Error('expected exactly one full history call, got '+(counts.getData||0));
  await shot('kh-sum-history-after.png');
  const still = await evalJs(`state.user && state.user.name`);
  notes.push(['still signed in as', still]);
  const dataBeforeBar = counts.getData||0;
  await evalJs(`go('home')`);
  await waitFor('Core', 4000);
  await evalJs(`document.querySelector('[data-val="Core"]').click()`);
  await waitFor('FOCUS', 4000);
  await evalJs(`([...document.querySelectorAll('button')].find(b=>(b.innerText||'').includes('GO'))||{}).click()`);
  await evalJs(`toggleCollapse(0)`);
  await evalJs(`(() => {
    const box=document.querySelector('[data-row="0-0"]');
    const input=box.querySelector('input');
    input.value='4';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    box.querySelector('button').click();
  })()`);
  await waitFor('VS BEST DAY', 3000);
  const bar = await evalJs(`(document.getElementById('dayCmp')||{}).innerText||''`);
  notes.push(['best day bar', bar.replace(/\\s+/g,' ')]);
  if (!String(bar).includes('256') || !String(bar).includes('512')) throw new Error('bar was not the bodyweight work: '+bar);
  notes.push(['getData calls while showing the bodyweight bar', counts.getData||0, 'unchanged', (counts.getData||0)===dataBeforeBar]);
  if ((counts.getData||0)!==dataBeforeBar) throw new Error('the best-day bar downloaded history');
  await shot('kh-sum-bestday.png');
} catch (e) {
  notes.push(['ERROR', e.message]);
  try { await shot('kh-sum-fail.png'); } catch (e2) {}
}
fs.writeFileSync('/opt/cursor/artifacts/kh-summary-timings.json', JSON.stringify({ notes, counts, timings, elapsed: Date.now()-t0 }, null, 2));
console.log(notes.map(n => n.join(' ')).join('\n'));
console.log('COUNTS', JSON.stringify(counts));
chrome.kill();
server.close();
process.exit(notes.some(n => n[0]==='ERROR') ? 1 : 0);
