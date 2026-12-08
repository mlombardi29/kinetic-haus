/*************************************************************************
 * KINETIC HAUS — Google Apps Script backend
 * -----------------------------------------------------------------------
 * One Google Sheet ("Workout App") is the source of truth.
 *
 * TABS (created automatically the first time this script runs):
 *   Logs          one row per set
 *   Days          one row per exercise in a person's own day list
 *   Settings      key/value leftovers (unit, last backup date, …)
 *   People        one row per person (name, PIN, welcome, maxes-from)
 *   Shared        the shared-day pool (structure only, never logs or maxes)
 *   Bests         one row per person per exercise, and per person per day name.
 *                 The stored number is the one that screen shows: iron weight,
 *                 bodyweight reps, timed seconds, and the best-day total in the
 *                 same work unit as the bar. Date and source workout sit beside it.
 *   Recent        last few workouts, in-progress workouts, and which days this
 *                 week already count. Not maxes.
 *   LogsBackup_*  a full copy of Logs, refreshed about once a week
 *
 * After you deploy this file, run backfillBests once from the Apps Script
 * editor (Run → backfillBests). It is safe to run again. It only fills Bests
 * and Recent. It does not delete a workout.
 *
 * Logs columns added at the END (old cells are not shifted):
 *   userId, equipment, revision
 * Days columns added at the END:
 *   userId, equipment, targetReps, repRange, details
 * A day-level how-to is one extra row for that day with a blank exercise
 * name and the text in details. It is not an exercise.
 * A blank userId is Michael. The phone app that is live today does not send
 * a userId; those calls keep reading and writing Michael's rows only.
 * Shared column added at the END:
 *   audience — blank or "everyone" means the whole house (older shares).
 *   A list of user ids means only those people, plus whoever shared it.
 *
 * DEPLOY
 *   After this file is on main, GitHub Actions pushes it and updates the
 *   existing Web App (same /exec address) once the three secrets exist.
 *   Until those secrets exist, the action skips and nothing is deployed.
 *************************************************************************/

const SHEET_LOGS = 'Logs';
const SHEET_DAYS = 'Days';
const SHEET_SETTINGS = 'Settings';
const SHEET_PEOPLE = 'People';
const SHEET_SHARED = 'Shared';
const SHEET_BESTS = 'Bests';
const SHEET_RECENT = 'Recent';

const LOG_HEADERS = ['workoutId','date','workoutName','status','exercise','exerciseOrder',
  'setNumber','weight','reps','unit','completed','exerciseNotes','workoutNotes','updatedAt','collapsed',
  'userId','equipment','revision'];
const DAY_HEADERS = ['dayName','exercise','defaultSets','order','userId','equipment','targetReps','repRange','details'];
const SET_HEADERS = ['key','value'];
const PEOPLE_HEADERS = ['userId','name','pin','welcome','maxesFrom','isOwner','unit','bodyWeight','typePrefs'];
const SHARED_HEADERS = ['shareId','ownerUserId','ownerName','title','exercise','equipment','defaultSets','targetReps','order','sharedAt','repRange','details','audience'];
const BEST_HEADERS = ['userId','kind','key','name','equipment','type','metric','weight','reps','seconds','work','date','workoutId','detail'];
const RECENT_HEADERS = ['userId','recent','inProgress','weekDays','knownIds'];

const STARTER_DAYS = [
  ['Legs & Functional Core', ['Squats:4','Romanian Deadlifts:3','Lunges:3','Leg Raises:3','Leg Presses:4','Mountain Climbers:3','Side Planks:3']],
  ['Upper Body & Toning', ['Push-Ups:3','Incline Dumbbell Flies:3','Chin-Ups:3','Dumbbell Concentration Curls:3','Tricep Kickbacks:3','Arnold Presses:3','Leg Raises:3']],
  ['Chest & Arms', ['Dumbbell Press:4','Incline Dumbbell Press:3','Dumbbell Flies:3','Bicep Curls:3','Incline Tricep Dips:3','Hammer Curls:3','Diamond Push-Ups:3']],
  ['Back, Shoulders & Core', ['Chin-Ups:3','One-Arm Dumbbell Rows:3','Reverse Flies:3','Shoulder Press:4','Lateral Raises:3','Russian Twists:3','Plank with Shoulder Taps:3']]
];

/* ------------------------- HTTP entry points ------------------------- */

function doGet(e){
  const action = e && e.parameter && e.parameter.action;
  if (action) {
    try {
      if (action === 'getData') return json(getData());
      if (action === 'listUsers') return json(listUsers());
      return json({ ok:false, error:'Unknown action: ' + action });
    } catch (err) {
      return json({ ok:false, error:String(err) });
    }
  }
  return movedPage_();
}

function doPost(e){
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    // The weekly Logs copy is its own locked call (runBackup), not part of getData.
    return json(withLock(function(){ return dispatch_(body); }));
  } catch (err){
    return json({ ok:false, error:String(err) });
  }
}

function dispatch_(body){
  const action = body.action;
  if (action === 'listUsers') return listUsers_L();
  if (action === 'setInitialPin') return setInitialPin_L(body);
  let actor = null;
  if (body.userId) {
    const gate = requireUser_L(body);
    if (gate.error) return { ok:false, error:gate.error };
    actor = gate.user;
  }
  switch (action){
    case 'saveWorkout':    return saveWorkout_L(body.workout, actor);
    case 'deleteWorkout':  return deleteWorkout_L(body.workoutId, actor);
    case 'saveDay':        return saveDay_L(body.day, actor, body.oldName||'');
    case 'deleteDay':      return deleteDay_L(body.name, actor);
    case 'saveSettings':   return saveSettings_L(body.settings, actor);
    case 'checkPin':       return actor ? { ok:true, user:userPublic_(actor) } : { ok:false, error:'Sign in required' };
    case 'getSummary':     return actor ? getSummary_L(actor, body.today||'') : getSummary_L(null, body.today||'');
    case 'backfillBests':  return (!actor || isOwner_(actor)) ? backfillBests_L() : { ok:false, error:'Only the owner can rebuild records' };
    case 'runBackup':      return runBackup_L();
    case 'getData':        return getData_L(actor, body.today||'');
    case 'getHouse':       return actor ? getHouse_L(actor, body.today||'') : { ok:false, error:'Sign in required' };
    case 'addUser':        return addUser_L(actor, body);
    case 'resetPin':       return resetPin_L(actor, body);
    case 'changePin':      return changePin_L(actor, body);
    case 'resetMaxes':     return resetMaxes_L(actor, body);
    case 'shareDay':       return shareDay_L(actor, body);
    case 'unshareDay':     return unshareDay_L(actor, body);
    case 'copySharedDay':  return copySharedDay_L(actor, body);
    default:               return { ok:false, error:'Unknown action: ' + action };
  }
}

/* Global wrappers for google.script.run (the Pages app uses doPost).
   Extra args are ignored by the phone app that is live today. */
function getData(userId, pin, today){
  return withLock(function(){
    if (!userId) return getData_L(null);
    const gate = requireUser_L({ userId:userId, pin:pin });
    if (gate.error) return { ok:false, error:gate.error };
    return getData_L(gate.user, today||'');
  });
}
function checkPin(userId, pin){
  return withLock(function(){ return dispatch_({ action:'checkPin', userId:userId, pin:pin }); });
}
function getSummary(userId, pin, today){
  return withLock(function(){ return dispatch_({ action:'getSummary', userId:userId, pin:pin, today:today||'' }); });
}
/* Run once from the Apps Script editor after deploying this file.
   Safe to run again. Fills Bests and Recent from Logs. Does not delete workouts. */
function backfillBests(){
  return withLock(backfillBests_L);
}
function listUsers(){ return withLock(listUsers_L); }
function saveWorkout(w, userId, pin){ return withUser_(userId, pin, function(actor){ return saveWorkout_L(w, actor); }); }
function deleteWorkout(id, userId, pin){ return withUser_(userId, pin, function(actor){ return deleteWorkout_L(id, actor); }); }
function saveDay(day, oldName, userId, pin){ return withUser_(userId, pin, function(actor){ return saveDay_L(day, actor, oldName||''); }); }
function deleteDay(name, userId, pin){ return withUser_(userId, pin, function(actor){ return deleteDay_L(name, actor); }); }
function saveSettings(s, userId, pin){ return withUser_(userId, pin, function(actor){ return saveSettings_L(s, actor); }); }
function withUser_(userId, pin, fn){
  return withLock(function(){
    if (!userId) return fn(null);
    const gate = requireUser_L({ userId:userId, pin:pin });
    if (gate.error) return { ok:false, error:gate.error };
    return fn(gate.user);
  });
}
function shareDay(name, withWhom, userId, pin){
  return withUser_(userId, pin, function(actor){ return shareDay_L(actor, { name:name, with:withWhom }); });
}
function unshareDay(shareId, userId, pin){
  return withUser_(userId, pin, function(actor){ return unshareDay_L(actor, { shareId:shareId }); });
}
function copySharedDay(shareId, userId, pin){
  return withUser_(userId, pin, function(actor){ return copySharedDay_L(actor, { shareId:shareId }); });
}
function addUser(name, newPin, userId, pin){
  return withUser_(userId, pin, function(actor){ return addUser_L(actor, { name:name, newPin:newPin }); });
}
function resetPin(targetUserId, newPin, userId, pin){
  return withUser_(userId, pin, function(actor){ return resetPin_L(actor, { targetUserId:targetUserId, newPin:newPin }); });
}
function resetMaxes(date, userId, pin){
  return withUser_(userId, pin, function(actor){ return resetMaxes_L(actor, { date:date }); });
}
function runBackup(){ return withLock(runBackup_L); }
function getHouse(today, userId, pin){
  return withUser_(userId, pin, function(actor){
    return actor ? getHouse_L(actor, today||'') : { ok:false, error:'Sign in required' };
  });
}

/* ------------------------------ PEOPLE -------------------------------- */

function listUsers_L(){
  ensureMichael_();
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  return { ok:true, users: people.map(function(p){
    return { userId:String(p.userId||''), name:String(p.name||''), needsPin: String(p.pin||'')==='' };
  }) };
}

function ensureMichael_(){
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  if (people.some(function(p){ return String(p.userId).toLowerCase()==='michael' || String(p.name).toLowerCase()==='michael'; })) return people;
  const map = loadSettingsMap_();
  const sh = getSheet(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  sh.getRange(sh.getLastRow()+1, 1, 1, PEOPLE_HEADERS.length).setValues([[
    'michael','Michael','','','', true, map.unit || 'lbs', map.bodyWeight || '', map.typePrefs || ''
  ]]);
  return sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
}

function requireUser_L(body){
  ensureMichael_();
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, body.userId);
  if (!u) return { error:'Unknown person' };
  if (String(u.pin||'')==='') return { error:'Choose a PIN first' };
  if (String(body.pin) !== String(u.pin)) return { error:'Wrong PIN' };
  return { user:u, people:people };
}

function findPerson_(people, idOrName){
  const q = String(idOrName||'').trim().toLowerCase();
  if (!q) return null;
  for (let i=0;i<people.length;i++){
    if (String(people[i].userId).toLowerCase()===q || String(people[i].name).toLowerCase()===q) return people[i];
  }
  return null;
}

function truthyFlag_(v){
  if (v===true || v===1) return true;
  const s = String(v==null?'':v).trim().toUpperCase();
  return s==='TRUE' || s==='YES' || s==='Y' || s==='1';
}
function isOwner_(u){
  if (!u) return false;
  const keys = Object.keys(u);
  for (let i=0;i<keys.length;i++){
    if (String(keys[i]).trim().toLowerCase()==='isowner' && truthyFlag_(u[keys[i]])) return true;
  }
  return false;
}
function isMichaelId_(id){
  return canonUser_(id)==='michael';
}
function canonUser_(id){
  const s = String(id==null?'':id).trim().toLowerCase();
  if (!s || s==='michael') return 'michael';
  return s;
}
function sameOwner_(rowUser, actor){
  // "Michael" and a blank id are the same person. A capital M used to hide
  // every one of his days from Share, because the check wanted lowercase.
  if (!actor || isMichaelId_(actor.userId)) return isMichaelId_(rowUser);
  return canonUser_(rowUser) === canonUser_(actor.userId);
}
function actorId_(actor){ return actor ? actor.userId : ''; }

function savePeople_(people){
  const body = people.map(function(p){
    return PEOPLE_HEADERS.map(function(h){
      const v = p[h];
      return v==null ? '' : v;
    });
  });
  rewriteBody_(getSheet(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS), PEOPLE_HEADERS, body);
}

function setInitialPin_L(body){
  ensureMichael_();
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, body.userId);
  if (!u) return { ok:false, error:'Unknown person' };
  if (String(u.pin||'')!=='') return { ok:false, error:'PIN already set' };
  if (!/^\d{3}$/.test(String(body.newPin||''))) return { ok:false, error:'PIN must be 3 digits' };
  u.pin = String(body.newPin);
  savePeople_(people);
  return { ok:true };
}

function addUser_L(actor, body){
  if (!isOwner_(actor)) return { ok:false, error:'Only Michael can add people' };
  const name = String(body.name||'').trim();
  if (!name) return { ok:false, error:'Name required' };
  if (!/^\d{3}$/.test(String(body.newPin||''))) return { ok:false, error:'PIN must be 3 digits' };
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  if (findPerson_(people, name)) return { ok:false, error:'That name is already taken' };
  let id = slug_(name);
  if (findPerson_(people, id)) id = id + String(people.length);
  const welcome = String(body.welcome||'').trim() || defaultWelcome_(name);
  people.push({
    userId:id, name:name, pin:String(body.newPin), welcome:welcome, maxesFrom:'',
    isOwner:false, unit:(actor && actor.unit) || 'lbs', bodyWeight:'', typePrefs:''
  });
  savePeople_(people);
  seedStarterDays_(id);
  return { ok:true, user:{ userId:id, name:name, welcome:welcome } };
}

function defaultWelcome_(name){
  if (String(name||'').trim().toLowerCase()==='lorenzo') return 'Welcome Sensei Lorenzo 🙏';
  return '';
}
function slug_(name){
  const s = String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'').slice(0,24);
  return s || ('u'+Date.now().toString(36));
}

function resetPin_L(actor, body){
  if (!isOwner_(actor)) return { ok:false, error:'Only Michael can reset a PIN' };
  if (!/^\d{3}$/.test(String(body.newPin||''))) return { ok:false, error:'PIN must be 3 digits' };
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, body.targetUserId || body.targetName);
  if (!u) return { ok:false, error:'Unknown person' };
  u.pin = String(body.newPin);
  savePeople_(people);
  return { ok:true };
}

function changePin_L(actor, body){
  if (!actor) return { ok:false, error:'Sign in required' };
  if (String(body.oldPin) !== String(actor.pin)) return { ok:false, error:'Wrong PIN' };
  if (!/^\d{3}$/.test(String(body.newPin||''))) return { ok:false, error:'PIN must be 3 digits' };
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, actor.userId);
  if (!u) return { ok:false, error:'Unknown person' };
  u.pin = String(body.newPin);
  savePeople_(people);
  return { ok:true };
}

function resetMaxes_L(actor, body){
  if (!actor) return { ok:false, error:'Sign in required' };
  const raw = String(body.date==null ? '' : body.date);
  if (raw!=='' && raw!=='clear' && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { ok:false, error:'date' };
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, actor.userId);
  if (!u) return { ok:false, error:'Unknown person' };
  u.maxesFrom = (raw==='' || raw==='clear') ? '' : raw;
  savePeople_(people);
  rebuildUser_(actor);
  bumpSummary_();
  return { ok:true, maxesFrom:u.maxesFrom };
}

/* ------------------------------ READ -------------------------------- */

function getData_L(actor, today){
  const ss = getSS();
  const people = ensureMichael_() || sheetRows(ss, SHEET_PEOPLE, PEOPLE_HEADERS);
  const logs = sheetRows(ss, SHEET_LOGS, LOG_HEADERS);
  const mine = logs.filter(function(r){ return sameOwner_(r.userId, actor); });
  const days = readDayMap_(sheetRows(ss, SHEET_DAYS, DAY_HEADERS).filter(function(r){ return sameOwner_(r.userId, actor); }));
  const map = loadSettingsMap_();
  const settings = settingsFor_(actor, people, map);
  const workouts = workoutsFromRows_(mine);
  const out = { ok:true, workouts:workouts, days:days, settings:settings };
  if (backupDue_(map)) out.backupDue = true;
  if (actor) {
    out.user = userPublic_(findPerson_(people, actor.userId) || actor);
    out.shared = visibleShared_(actor);
    if (today && /^\d{4}-\d{2}-\d{2}$/.test(String(today))) {
      const house = houseFromLogs_(actor, today, logs, people);
      out.house = house.others || [];
      out.youWeek = house.you ? house.you.weekCount : 0;
    }
  }
  return out;
}
function backupDue_(map){
  const today = ymdToday_();
  return !(map && map.lastBackup && daysBetween_(map.lastBackup, today) < 7);
}
function runBackup_L(){
  maybeBackupLogs_();
  return { ok:true };
}
function cacheGet_(key){
  try {
    if (typeof CacheService === 'undefined') return null;
    return CacheService.getScriptCache().get(key);
  } catch (e) { return null; }
}
function cachePut_(key, value){
  try {
    if (typeof CacheService === 'undefined') return;
    if (value && value.length > 90000) return;
    CacheService.getScriptCache().put(key, value, 21600);
  } catch (e) {}
}
function bumpSummary_(){
  try {
    if (typeof CacheService === 'undefined') return;
    CacheService.getScriptCache().put('khsum_ver', String(Date.now()), 21600);
  } catch (e) {}
}
function equipKey_(v){
  const s = String(v||'').trim().toLowerCase();
  if (!s) return 'unspecified';
  if (s.indexOf('dumbbell')===0) return 'dumbbells';
  if (s.indexOf('barbell')===0) return 'barbell';
  if (s.indexOf('machine')===0) return 'machine';
  if (s.indexOf('cable')===0) return 'cable';
  if (s.indexOf('body')===0) return 'bodyweight';
  return s;
}
function resolvedEquip_(name, equipment){
  if (equipment && String(equipment).trim()) return String(equipment).trim();
  const n = String(name||'').toLowerCase();
  if (n.indexOf('dumbbell')>=0) return 'Dumbbells';
  if (n.indexOf('barbell')>=0) return 'Barbell';
  if (/\bmachine\b/.test(n)) return 'Machine';
  return '';
}
function e1rm_(w, r){
  w = Number(w)||0; r = Number(r)||0;
  if (w<=0) return r;
  return w*(1 + r/30);
}
function better_(a, b){
  if (!a) return b;
  if (!b) return a;
  const ea = e1rm_(a.weight, a.reps), eb = e1rm_(b.weight, b.reps);
  if (eb !== ea) return eb>ea ? b : a;
  if ((Number(b.weight)||0) !== (Number(a.weight)||0)) return (Number(b.weight)||0)>(Number(a.weight)||0) ? b : a;
  return (Number(b.reps)||0) >= (Number(a.reps)||0) ? b : a;
}
function setLite_(s, date){
  return { weight:s.weight, reps:s.reps, date:date||'' };
}
var KH_BEST_WRITES = null;
function noteBestWrite_(){
  if (typeof KH_BEST_WRITES !== 'undefined' && KH_BEST_WRITES != null && KH_BEST_WRITES.push) KH_BEST_WRITES.push(1);
}
function num_(v){ const n = parseFloat(v); return isNaN(n) ? 0 : n; }
function completed_(s){ return !!(s && (s.completed===true || String(s.completed).toUpperCase()==='TRUE')); }
function parseJson_(v){ try { return JSON.parse(v||''); } catch (e) { return null; } }
function recordsActor_(actor){
  if (!actor || isMichaelId_(actor.userId)) return { userId:'michael', name: (actor && actor.name) || 'Michael', maxesFrom: actor ? actor.maxesFrom : '' };
  return actor;
}
const BW_DEFAULT_ = 180;
const SEC_PER_REP_ = 4;
const BW_FACTORS_ = [
  [/muscle-?up/, 1.15],
  [/weighted (pull|chin)/, 1.00],
  [/pull-?up|chin-?up/, 1.00],
  [/\bdips?\b|dragon flag/, 1.00],
  [/pistol|sissy squat|nordic/, 0.85],
  [/knee push-?up|incline push-?up/, 0.50],
  [/diamond push-?up|decline push-?up|plyometric push-?up|wide push-?up/, 0.70],
  [/push-?up/, 0.64],
  [/burpee|devil press|man maker/, 0.75],
  [/inverted row|bear crawl/, 0.60],
  [/lunge|step-?up|split squat|box step/, 0.65],
  [/squat|wall sit|good morning/, 0.65],
  [/box jump|jump squat|skater|jumping jack|high knee|mountain climb|jump rope|ab wheel/, 0.45],
  [/glute bridge|hip thrust|back extension|superman/, 0.45],
  [/leg raise|knee raise|v-?up|toe touch|flutter|hanging/, 0.40],
  [/sit-?up|crunch|russian twist|bicycle|hollow|sit-up throw/, 0.35],
  [/plank|dead bug|bird dog|side plank/, 0.30],
  [/stretch|pose|foam roll|cat-cow|downward dog|thread the needle/, 0.10]
];
function bwFactor_(name){
  const n = String(name||'').toLowerCase();
  for (let i=0;i<BW_FACTORS_.length;i++){ if (BW_FACTORS_[i][0].test(n)) return BW_FACTORS_[i][1]; }
  return 0.50;
}
function exerciseType_(name){
  const n = String(name||'').toLowerCase();
  if (/\b(barbell|dumbbell|cable|machine|smith|ez-?bar|kettlebell|trap bar|goblet|plate|weighted|landmine)\b/.test(n)) return 'weighted';
  if (/(plank|wall sit|hollow|dead hang|\bhang\b|mountain climb|high knee|battle rope|jump rope|bear crawl|farmer|superman|jumping jack|wall ball|sprint|running|\brun\b|jog|cycl|\bbike\b|erg|elliptical|stair|swim|incline walk|skater|flutter)/.test(n)) return 'timed';
  if (/(push-?up|pull-?up|chin-?up|\bdips?\b|sit-?up|crunch|leg raise|russian twist|lunge|burpee|v-?up|toe touch|bird dog|dead bug|glute bridge|pistol|sissy|air squat|step-?up|knee raise)/.test(n)) return 'bodyweight';
  return 'weighted';
}
function prefsOf_(raw){
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  return parseJson_(raw) || {};
}
function effectiveType_(e, prefs){
  if (!e) return 'weighted';
  if (e.type) return e.type;
  const pref = prefs && prefs[String(e.name||'').toLowerCase()];
  return pref || exerciseType_(e.name);
}
function bodyWeightOf_(actor, people, map){
  const settings = settingsFor_(actor, people, map);
  const n = num_(settings && settings.bodyWeight);
  return n>0 ? n : BW_DEFAULT_;
}
function setWork_(name, type, s, bw){
  const wt = num_(s.weight), rp = num_(s.reps);
  if (type==='weighted') return wt*rp;
  const base = (bw>0?bw:BW_DEFAULT_)*bwFactor_(name);
  if (type==='timed') return base*rp/SEC_PER_REP_;
  return (base+wt)*rp;
}
function dayScore_(w, bw, prefs){
  let work=0, reps=0, hold=0, sets=0, volume=0;
  (w.exercises||[]).forEach(function(e){
    const t = effectiveType_(e, prefs);
    (e.sets||[]).forEach(function(s){
      if (!completed_(s)) return;
      sets++;
      volume += num_(s.weight)*num_(s.reps);
      work += setWork_(e.name, t, s, bw);
      if (t==='timed') hold += num_(s.reps);
      else reps += num_(s.reps);
    });
  });
  return { work:work, reps:reps, hold:hold, sets:sets, volume:volume };
}
function blankEx_(){
  return {
    kind:'exercise', key:'', name:'', equipment:'', type:'weighted',
    metric:0, weight:0, reps:0, seconds:0, work:0, date:'', workoutId:'',
    everyday:null, allOut:null, bestW:null, atWeight:{}, hasMulti:false, fromSingles:false,
    sessionReps:0, sessionWork:0, hold:0, sessions:0, totalWork:0
  };
}
function blankDay_(){
  return {
    kind:'day', key:'', name:'', equipment:'', type:'day',
    metric:0, weight:0, reps:0, seconds:0, work:0, date:'', workoutId:'',
    dayReps:0, dayHold:0, daySets:0, dayVolume:0, dayCount:0, lastWork:0, lastDate:''
  };
}
function applyExercise_(st, e, date, workoutId, bw, prefs){
  const type = effectiveType_(e, prefs);
  const done = (e.sets||[]).filter(function(s){
    return completed_(s) && (num_(s.reps)>0 || num_(s.weight)>0);
  });
  if (!done.length) return;
  st.type = type;
  st.name = e.name||'';
  st.equipment = e.equipment||'';
  const marks = done.map(function(s){
    return { weight:num_(s.weight), reps:num_(s.reps), date:date||'', workoutId:workoutId||'' };
  });
  st.sessions = (st.sessions||0)+1;
  let sr=0, sw=0;
  marks.forEach(function(s){
    const piece = setWork_(e.name, type, s, bw);
    sw += piece;
    st.totalWork = (st.totalWork||0)+piece;
    if (type==='timed'){ if (s.reps>st.hold) st.hold=s.reps; }
    else { sr += s.reps; if (s.reps>st.hold) st.hold=s.reps; }
    if (!st.bestW || s.weight>num_(st.bestW.weight) || (s.weight===num_(st.bestW.weight) && s.reps>num_(st.bestW.reps))) st.bestW = s;
    const wk = String(s.weight);
    if (!st.atWeight[wk] || s.reps>num_(st.atWeight[wk].reps)) st.atWeight[wk] = s;
  });
  if (sr>st.sessionReps) st.sessionReps = sr;
  if (sw>st.sessionWork) st.sessionWork = sw;
  if (marks.length>=2){
    if (!st.hasMulti) st.everyday = null;
    st.hasMulti = true;
    marks.forEach(function(s){ st.everyday = better_(st.everyday, s); });
  } else {
    marks.forEach(function(s){ st.allOut = better_(st.allOut, s); });
    if (!st.hasMulti) marks.forEach(function(s){ st.everyday = better_(st.everyday, s); });
  }
  st.fromSingles = !st.hasMulti && !!st.everyday;
  if (type==='timed'){
    st.seconds = st.hold; st.metric = st.seconds; st.reps = st.seconds; st.weight = 0;
  } else if (type==='bodyweight'){
    st.reps = st.everyday ? num_(st.everyday.reps) : 0;
    st.metric = st.reps;
    st.weight = st.everyday ? num_(st.everyday.weight) : 0;
    st.seconds = 0;
  } else {
    st.weight = st.everyday ? num_(st.everyday.weight) : 0;
    st.reps = st.everyday ? num_(st.everyday.reps) : 0;
    st.metric = st.weight;
    st.seconds = 0;
  }
  if (st.everyday){ st.date = st.everyday.date||''; st.workoutId = st.everyday.workoutId||''; }
}
function applyDay_(st, w, bw, prefs){
  const sc = dayScore_(w, bw, prefs);
  st.name = w.name||'';
  st.dayCount = (st.dayCount||0)+1;
  if (sc.work>st.work){ st.work=sc.work; st.metric=sc.work; st.date=w.date||''; st.workoutId=w.workoutId||''; }
  if (sc.reps>st.dayReps) st.dayReps = sc.reps;
  if (sc.hold>st.dayHold) st.dayHold = sc.hold;
  if (sc.sets>st.daySets) st.daySets = sc.sets;
  if (sc.volume>st.dayVolume) st.dayVolume = sc.volume;
  if (!st.lastDate || String(w.date||'')>=String(st.lastDate)){ st.lastWork=sc.work; st.lastDate=w.date||''; }
}
function exKey_(e){
  return String(e.name||'').toLowerCase()+'|'+equipKey_(resolvedEquip_(e.name, e.equipment));
}
function scoreUser_(workouts, bw, prefs, maxesFrom){
  const exercises = {}, days = {}, knownIds = [], week = {};
  const list = (workouts||[]).slice().sort(function(a,b){
    return String(a.date||'').localeCompare(String(b.date||'')) || (a.updatedAt||0)-(b.updatedAt||0);
  });
  list.forEach(function(w){
    if (!w) return;
    const any = (w.exercises||[]).some(function(e){ return (e.sets||[]).some(completed_); });
    if (any && w.date){
      if (!week[w.date]) week[w.date] = [];
      if (week[w.date].indexOf(w.workoutId)<0) week[w.date].push(w.workoutId);
    }
    if (w.status!=='completed') return;
    knownIds.push(w.workoutId);
    if (maxesFrom && w.date && w.date<maxesFrom) return;
    const dk = String(w.name||'').trim().toLowerCase();
    if (dk){
      if (!days[dk]){ days[dk] = blankDay_(); days[dk].key = dk; }
      applyDay_(days[dk], w, bw, prefs);
    }
    (w.exercises||[]).forEach(function(e){
      const key = exKey_(e);
      if (!exercises[key]){ exercises[key] = blankEx_(); exercises[key].key = key; }
      applyExercise_(exercises[key], e, w.date, w.workoutId, bw, prefs);
    });
  });
  return { exercises:exercises, days:days, knownIds:knownIds, week:week };
}
function exSig_(st){
  return JSON.stringify({
    everyday:st.everyday, allOut:st.allOut, bestW:st.bestW, atWeight:st.atWeight,
    hasMulti:!!st.hasMulti, fromSingles:!!st.fromSingles,
    sessionReps:st.sessionReps, sessionWork:st.sessionWork, hold:st.hold,
    metric:st.metric, weight:st.weight, reps:st.reps, seconds:st.seconds,
    date:st.date, workoutId:st.workoutId
  });
}
function daySig_(st){
  return JSON.stringify({
    work:st.work, reps:st.dayReps, hold:st.dayHold, sets:st.daySets, volume:st.dayVolume,
    date:st.date, workoutId:st.workoutId
  });
}
function cites_(st, id){
  if (!st || !id) return false;
  if (st.workoutId===id) return true;
  if (st.everyday && st.everyday.workoutId===id) return true;
  if (st.allOut && st.allOut.workoutId===id) return true;
  if (st.bestW && st.bestW.workoutId===id) return true;
  const at = st.atWeight||{};
  const keys = Object.keys(at);
  for (let i=0;i<keys.length;i++){ if (at[keys[i]] && at[keys[i]].workoutId===id) return true; }
  return false;
}
function stateToRow_(uid, st){
  const detail = st.kind==='day' ? {
    reps:st.dayReps||0, hold:st.dayHold||0, sets:st.daySets||0, volume:st.dayVolume||0,
    count:st.dayCount||0, lastWork:st.lastWork||0, lastDate:st.lastDate||''
  } : st.kind==='meta' ? { ready:true } : {
    everyday:st.everyday||null, allOut:st.allOut||null, bestW:st.bestW||null, atWeight:st.atWeight||{},
    hasMulti:!!st.hasMulti, fromSingles:!!st.fromSingles,
    sessionReps:st.sessionReps||0, sessionWork:st.sessionWork||0, hold:st.hold||0,
    sessions:st.sessions||0, totalWork:st.totalWork||0
  };
  return [uid, st.kind, st.key, st.name||'', st.equipment||'', st.type||'',
    st.metric||0, st.weight||0, st.reps||0, st.seconds||0, st.work||0,
    st.date||'', st.workoutId||'', JSON.stringify(detail)];
}
function rowToState_(r){
  const d = parseJson_(r.detail) || {};
  if (r.kind==='day'){
    return {
      kind:'day', key:r.key, name:r.name||'', equipment:'', type:'day',
      metric:num_(r.metric), weight:0, reps:0, seconds:0, work:num_(r.work),
      date:r.date||'', workoutId:r.workoutId||'',
      dayReps:num_(d.reps), dayHold:num_(d.hold), daySets:num_(d.sets), dayVolume:num_(d.volume),
      dayCount:num_(d.count), lastWork:num_(d.lastWork), lastDate:d.lastDate||''
    };
  }
  if (r.kind==='meta') return { kind:'meta', key:'ready', name:'', ready:true };
  return {
    kind:'exercise', key:r.key, name:r.name||'', equipment:r.equipment||'', type:r.type||'',
    metric:num_(r.metric), weight:num_(r.weight), reps:num_(r.reps), seconds:num_(r.seconds),
    work:num_(r.work), date:r.date||'', workoutId:r.workoutId||'',
    everyday:d.everyday||null, allOut:d.allOut||null, bestW:d.bestW||null, atWeight:d.atWeight||{},
    hasMulti:!!d.hasMulti, fromSingles:!!d.fromSingles,
    sessionReps:num_(d.sessionReps), sessionWork:num_(d.sessionWork), hold:num_(d.hold),
    sessions:num_(d.sessions), totalWork:num_(d.totalWork)
  };
}
function readBests_(){ return sheetRows(getSS(), SHEET_BESTS, BEST_HEADERS); }
function readRecent_(){ return sheetRows(getSS(), SHEET_RECENT, RECENT_HEADERS); }
function writeUserBests_(uid, states){
  const all = readBests_();
  const kept = all.filter(function(r){ return canonUser_(r.userId)!==uid; }).map(function(r){
    return stateToRow_(canonUser_(r.userId), rowToState_(r));
  });
  const mine = states.map(function(st){ return stateToRow_(uid, st); });
  rewriteBody_(getSheet(getSS(), SHEET_BESTS, BEST_HEADERS), BEST_HEADERS, kept.concat(mine));
  noteBestWrite_();
}
function writeRecentRow_(uid, rec){
  const all = readRecent_();
  const kept = all.filter(function(r){ return canonUser_(r.userId)!==uid; }).map(function(r){
    return [canonUser_(r.userId), r.recent||'[]', r.inProgress||'[]', r.weekDays||'{}', r.knownIds||'[]'];
  });
  kept.push([uid, JSON.stringify(rec.recent||[]), JSON.stringify(rec.inProgress||[]), JSON.stringify(rec.week||{}), JSON.stringify(rec.knownIds||[])]);
  rewriteBody_(getSheet(getSS(), SHEET_RECENT, RECENT_HEADERS), RECENT_HEADERS, kept);
}
function userContext_(actor){
  const who = recordsActor_(actor);
  const people = ensureMichael_() || sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const person = findPerson_(people, who.userId) || who;
  const map = loadSettingsMap_();
  const settings = settingsFor_(person, people, map);
  return {
    who: person,
    people: people,
    map: map,
    bw: bodyWeightOf_(person, people, map),
    prefs: prefsOf_(settings.typePrefs),
    maxesFrom: String(person.maxesFrom||'')
  };
}
function userWorkouts_(actor){
  const logs = sheetRows(getSS(), SHEET_LOGS, LOG_HEADERS).filter(function(r){ return sameOwner_(r.userId, actor); });
  return workoutsFromRows_(logs);
}
function publicWorkout_(w){
  return {
    workoutId:w.workoutId, date:w.date||'', name:w.name||'', status:w.status||'',
    notes:w.notes||'', updatedAt:w.updatedAt||0,
    exercises:(w.exercises||[]).map(function(e){
      return {
        name:e.name||'', order:e.order||0, notes:e.notes||'', equipment:e.equipment||'',
        type:e.type||'', collapsed:!!e.collapsed,
        sets:(e.sets||[]).map(function(s){
          return { setNumber:s.setNumber, weight:s.weight, reps:s.reps, unit:s.unit||'lbs', completed:!!completed_(s) };
        })
      };
    })
  };
}
function statesFromScore_(scored){
  const states = [{ kind:'meta', key:'ready', name:'', type:'', metric:0, weight:0, reps:0, seconds:0, work:0, date:'', workoutId:'' }];
  Object.keys(scored.exercises).forEach(function(k){ states.push(scored.exercises[k]); });
  Object.keys(scored.days).forEach(function(k){ states.push(scored.days[k]); });
  return states;
}
function recentFromWorkouts_(workouts, scored){
  const completed = (workouts||[]).filter(function(w){ return w.status==='completed'; })
    .sort(function(a,b){ return String(b.date||'').localeCompare(String(a.date||'')) || (b.updatedAt||0)-(a.updatedAt||0); });
  const ip = (workouts||[]).filter(function(w){ return w.status==='in_progress'; });
  return {
    recent: completed.slice(0,3).map(publicWorkout_),
    inProgress: ip.map(publicWorkout_),
    week: scored.week,
    knownIds: scored.knownIds
  };
}
function rebuildUser_(actor){
  const ctx = userContext_(actor);
  const uid = canonUser_(ctx.who.userId);
  const workouts = userWorkouts_(ctx.who);
  const scored = scoreUser_(workouts, ctx.bw, ctx.prefs, ctx.maxesFrom);
  writeUserBests_(uid, statesFromScore_(scored));
  writeRecentRow_(uid, recentFromWorkouts_(workouts, scored));
  return scored;
}
function userHasMeta_(uid){
  return readBests_().some(function(r){ return canonUser_(r.userId)===uid && r.kind==='meta'; });
}
function syncRecords_(actor, workout){
  const ctx = userContext_(actor);
  const uid = canonUser_(ctx.who.userId);
  if (!workout) return;
  if (!userHasMeta_(uid)){ rebuildUser_(ctx.who); return; }
  const mine = readBests_().filter(function(r){ return canonUser_(r.userId)===uid; }).map(rowToState_);
  const cited = mine.some(function(st){ return st.kind!=='meta' && cites_(st, workout.workoutId); });
  const priorIds = (readRecent_().filter(function(r){ return canonUser_(r.userId)===uid; })[0]);
  const known = priorIds ? (parseJson_(priorIds.knownIds)||[]) : [];
  const seen = known.indexOf(workout.workoutId)>=0;
  if (cited || (seen && workout.status==='completed')){ rebuildUser_(ctx.who); return; }
  let dirty = false;
  if (workout.status==='completed' && !(ctx.maxesFrom && workout.date && workout.date<ctx.maxesFrom)){
    const dk = String(workout.name||'').trim().toLowerCase();
    if (dk){
      let day = null;
      mine.forEach(function(st){ if (st.kind==='day' && st.key===dk) day = st; });
      if (!day){ day = blankDay_(); day.key = dk; mine.push(day); }
      const before = daySig_(day);
      applyDay_(day, workout, ctx.bw, ctx.prefs);
      if (daySig_(day)!==before) dirty = true;
    }
    (workout.exercises||[]).forEach(function(e){
      const key = exKey_(e);
      let ex = null;
      mine.forEach(function(st){ if (st.kind==='exercise' && st.key===key) ex = st; });
      if (!ex){ ex = blankEx_(); ex.key = key; mine.push(ex); }
      const before = exSig_(ex);
      applyExercise_(ex, e, workout.date, workout.workoutId, ctx.bw, ctx.prefs);
      if (exSig_(ex)!==before) dirty = true;
    });
  }
  if (dirty) writeUserBests_(uid, mine);
  updateRecentIncremental_(uid, workout, ctx.maxesFrom);
}
function updateRecentIncremental_(uid, workout, maxesFrom){
  const cur = readRecent_().filter(function(r){ return canonUser_(r.userId)===uid; })[0] || {};
  const recent = (parseJson_(cur.recent)||[]).filter(function(w){ return w.workoutId!==workout.workoutId; });
  const ip = (parseJson_(cur.inProgress)||[]).filter(function(w){ return w.workoutId!==workout.workoutId; });
  const week = parseJson_(cur.weekDays)||{};
  const known = (parseJson_(cur.knownIds)||[]).filter(function(id){ return id!==workout.workoutId; });
  Object.keys(week).forEach(function(d){
    week[d] = (week[d]||[]).filter(function(id){ return id!==workout.workoutId; });
    if (!week[d].length) delete week[d];
  });
  const any = (workout.exercises||[]).some(function(e){ return (e.sets||[]).some(completed_); });
  if (any && workout.date){
    if (!week[workout.date]) week[workout.date] = [];
    week[workout.date].push(workout.workoutId);
  }
  const pub = publicWorkout_(workout);
  if (workout.status==='in_progress') ip.push(pub);
  else if (workout.status==='completed'){
    if (!(maxesFrom && workout.date && workout.date<maxesFrom)) known.push(workout.workoutId);
    else known.push(workout.workoutId);
    recent.push(pub);
    recent.sort(function(a,b){ return String(b.date||'').localeCompare(String(a.date||'')) || (b.updatedAt||0)-(a.updatedAt||0); });
  }
  writeRecentRow_(uid, { recent:recent.slice(0,3), inProgress:ip, week:week, knownIds:known });
}
function backfillBests_L(){
  const people = ensureMichael_() || sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const logs = sheetRows(getSS(), SHEET_LOGS, LOG_HEADERS);
  const map = loadSettingsMap_();
  const groups = {};
  logs.forEach(function(r){
    const id = canonUser_(r.userId);
    (groups[id] = groups[id] || []).push(r);
  });
  const ids = {};
  people.forEach(function(p){ ids[canonUser_(p.userId)] = p; });
  ids.michael = ids.michael || { userId:'michael', name:'Michael' };
  Object.keys(groups).forEach(function(id){ if (!ids[id]) ids[id] = { userId:id, name:id }; });
  const bestRows = [], recentRows = [];
  Object.keys(ids).forEach(function(id){
    const person = ids[id];
    const settings = settingsFor_(person, people, map);
    const workouts = workoutsFromRows_(groups[id]||[]);
    const scored = scoreUser_(workouts, bodyWeightOf_(person, people, map), prefsOf_(settings.typePrefs), String(person.maxesFrom||''));
    statesFromScore_(scored).forEach(function(st){ bestRows.push(stateToRow_(id, st)); });
    const rec = recentFromWorkouts_(workouts, scored);
    recentRows.push([id, JSON.stringify(rec.recent), JSON.stringify(rec.inProgress), JSON.stringify(rec.week), JSON.stringify(rec.knownIds)]);
  });
  rewriteBody_(getSheet(getSS(), SHEET_BESTS, BEST_HEADERS), BEST_HEADERS, bestRows);
  rewriteBody_(getSheet(getSS(), SHEET_RECENT, RECENT_HEADERS), RECENT_HEADERS, recentRows);
  noteBestWrite_();
  return { ok:true, users:Object.keys(ids).length, rows:bestRows.length };
}
function summaryFromStores_(actor, today){
  const ctx = userContext_(actor);
  const uid = canonUser_(ctx.who.userId);
  if (!userHasMeta_(uid)) rebuildUser_(ctx.who);
  const bests = readBests_().filter(function(r){ return canonUser_(r.userId)===uid; });
  const recentRows = readRecent_();
  const mineRec = recentRows.filter(function(r){ return canonUser_(r.userId)===uid; })[0] || {};
  const exercises = {}, dayMap = {};
  bests.forEach(function(r){
    const st = rowToState_(r);
    if (st.kind==='exercise'){
      exercises[st.key] = {
        name:st.name, equipment:st.equipment, type:st.type,
        metric:st.metric, weight:st.weight, reps:st.reps, seconds:st.seconds,
        everyday:st.everyday, allOut:st.allOut, bestW:st.bestW, atWeight:st.atWeight,
        hasMulti:st.hasMulti, fromSingles:st.fromSingles,
        sessions:st.sessions, sessionReps:st.sessionReps, sessionWork:st.sessionWork,
        work:st.totalWork, hold:st.hold, last:null
      };
    } else if (st.kind==='day'){
      dayMap[st.key] = {
        work:st.work, reps:st.dayReps, hold:st.dayHold, sets:st.daySets, volume:st.dayVolume,
        date:st.date, count:st.dayCount, lastWork:st.lastWork, lastDate:st.lastDate, workoutId:st.workoutId
      };
    }
  });
  const recent = parseJson_(mineRec.recent)||[];
  const inProgress = parseJson_(mineRec.inProgress)||[];
  recent.forEach(function(w){
    (w.exercises||[]).forEach(function(e){
      const key = exKey_(e);
      const bucket = exercises[key];
      if (!bucket) return;
      let best=null;
      (e.sets||[]).forEach(function(s){
        if (!completed_(s)) return;
        if (!best || num_(s.weight)>num_(best.weight)) best = { weight:s.weight, reps:s.reps, date:w.date };
      });
      if (best && (!bucket.last || String(w.date||'')>=String(bucket.last.date||''))) bucket.last = best;
    });
  });
  const days = readDayMap_(sheetRows(getSS(), SHEET_DAYS, DAY_HEADERS).filter(function(r){ return sameOwner_(r.userId, ctx.who); }));
  let house = [], youWeek = 0;
  if (today && /^\d{4}-\d{2}-\d{2}$/.test(String(today))){
    const h = houseFromRecent_(ctx.who, today, ctx.people, recentRows);
    house = h.others||[];
    youWeek = h.you ? h.you.weekCount : 0;
  }
  return {
    ok:true,
    user: userPublic_(ctx.who),
    days:days, settings:settingsFor_(ctx.who, ctx.people, ctx.map),
    house:house, youWeek:youWeek,
    shared: visibleShared_(ctx.who),
    backupDue: backupDue_(ctx.map),
    summary: { exercises:exercises, days:dayMap, knownIds: parseJson_(mineRec.knownIds)||[] },
    recent:recent, inProgress:inProgress
  };
}
function houseFromRecent_(actor, today, people, recentRows){
  const start = weekStartYmd_(today);
  const end = addDaysYmd_(start, 6);
  const tally = {};
  (recentRows||[]).forEach(function(r){
    const uid = canonUser_(r.userId);
    const days = parseJson_(r.weekDays)||{};
    const seen = {};
    Object.keys(days).forEach(function(date){
      if (date<start || date>end) return;
      (days[date]||[]).forEach(function(id){
        if (seen[id]) return;
        seen[id] = 1;
        if (!tally[uid]) tally[uid] = { week:0, today:false };
        tally[uid].week++;
        if (date===today) tally[uid].today = true;
      });
    });
  });
  const me = canonUser_(actor.userId);
  const myName = String(actor.name||'').trim().toLowerCase();
  const others = [];
  people.forEach(function(p){
    const id = canonUser_(p.userId);
    const name = String(p.name||'').trim().toLowerCase();
    if (id===me) return;
    if (myName && name===myName) return;
    const t = tally[id] || { week:0, today:false };
    others.push({ name:String(p.name||''), userId:id, trainedToday:!!t.today, weekCount:t.week });
  });
  others.sort(function(a,b){ return a.name.localeCompare(b.name); });
  const mine = tally[me] || { week:0, today:false };
  return { ok:true, others:others, you:{ weekCount:mine.week } };
}
function buildSummary_(actor, today){
  return summaryFromStores_(actor, today);
}
function getSummary_L(actor, today){
  const ver = cacheGet_('khsum_ver') || '0';
  const who = actor ? canonUser_(actor.userId) : 'michael';
  const key = 'khsum_'+who+'_'+(today||'')+'_'+ver;
  const hit = cacheGet_(key);
  if (hit){
    try { const parsed = JSON.parse(hit); if (parsed && parsed.ok) return parsed; } catch (e) {}
  }
  const built = buildSummary_(actor, today);
  cachePut_(key, JSON.stringify(built));
  return built;
}

function userPublic_(u){
  u = u || {};
  return {
    userId:String(u.userId||''), name:String(u.name||''), welcome:String(u.welcome||''),
    isOwner:isOwner_(u), maxesFrom:String(u.maxesFrom||'')
  };
}
function publicUser_(userId){
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  return userPublic_(findPerson_(people, userId) || { userId:userId });
}

function settingsFor_(actor, people, map){
  const settingsMap = map || loadSettingsMap_();
  map = settingsMap;
  if (!actor) {
    if (!map.unit) map.unit = 'lbs';
    return map;
  }
  const list = people || sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(list, actor.userId) || actor;
  const mine = isMichaelId_(u.userId);
  return {
    unit: u.unit || (mine ? (map.unit||'lbs') : 'lbs'),
    bodyWeight: (u.bodyWeight!=='' && u.bodyWeight!=null) ? u.bodyWeight : (mine ? (map.bodyWeight||'') : ''),
    typePrefs: u.typePrefs || (mine ? (map.typePrefs||'') : ''),
    maxesFrom: u.maxesFrom || ''
  };
}

function workoutsFromRows_(logs){
  const byId = {};
  logs.forEach(function(r){
    if (!r.workoutId) return;
    (byId[r.workoutId] = byId[r.workoutId] || []).push(r);
  });
  return Object.keys(byId).map(function(id){
    const rows = pickRevision_(byId[id]);
    const head = rows[0];
    const w = {
      workoutId:id, date:ymd(head.date), name:String(head.workoutName||''), status:head.status||'completed',
      notes:String(head.workoutNotes||''), updatedAt:0, exercises:[], _exidx:{}
    };
    rows.forEach(function(r){
      if (r.workoutNotes) w.notes = String(r.workoutNotes);
      if (Number(r.updatedAt) > w.updatedAt) w.updatedAt = Number(r.updatedAt);
      const exKey = r.exercise + '|' + r.exerciseOrder;
      if (w._exidx[exKey] === undefined){
        w._exidx[exKey] = w.exercises.length;
        w.exercises.push({
          name:r.exercise, order:Number(r.exerciseOrder)||0, notes:r.exerciseNotes||'',
          equipment:String(r.equipment||''),
          collapsed: (r.collapsed===true || String(r.collapsed).toUpperCase()==='TRUE'),
          sets:[]
        });
      }
      const ex = w.exercises[w._exidx[exKey]];
      if (r.exerciseNotes) ex.notes = r.exerciseNotes;
      if (r.equipment) ex.equipment = String(r.equipment);
      ex.sets.push({
        setNumber:Number(r.setNumber)||ex.sets.length+1,
        weight: r.weight===''?'':String(r.weight),
        reps: r.reps===''?'':String(r.reps),
        unit: r.unit || 'lbs',
        completed: r.completed===true || String(r.completed).toUpperCase()==='TRUE',
        _updatedAt: stamp_(r.updatedAt),
        _revision: String(r.revision||'')
      });
    });
    delete w._exidx;
    w.exercises.sort(function(a,b){ return a.order-b.order; });
    w.exercises.forEach(function(ex){ ex.sets = dedupeSets_(ex.sets); });
    return w;
  }).sort(function(a,b){ return String(b.date||'').localeCompare(String(a.date||'')) || (b.updatedAt||0)-(a.updatedAt||0); });
}

/* Newest revision wins the whole workout. A save that died after the append
   and before the drop leaves both copies; readers ignore the older one.
   Rows with no revision are the legacy copy and win only when nothing newer exists. */
function pickRevision_(rows){
  let best = '';
  rows.forEach(function(r){ const rev = String(r.revision||''); if (rev && rev > best) best = rev; });
  if (!best) return rows;
  return rows.filter(function(r){ return String(r.revision||'') === best; });
}

function dedupeSets_(sets){
  const best = {};
  (sets||[]).forEach(function(s){
    const prev = best[s.setNumber];
    if (!prev || (s._updatedAt||0) >= (prev._updatedAt||0)) best[s.setNumber] = s;
  });
  return Object.keys(best).map(function(k){
    const s = best[k];
    return { setNumber:s.setNumber, weight:s.weight, reps:s.reps, unit:s.unit, completed:s.completed };
  }).sort(function(a,b){ return a.setNumber-b.setNumber; });
}

/* Timestamp plus a counter so two saves in the same millisecond still order
   newest-last. String compare is the reader, so the counter is zero-padded. */
function newRevision_(){
  if (typeof KH_REV_N === 'undefined' || KH_REV_N == null) KH_REV_N = 0;
  KH_REV_N++;
  const n = String(KH_REV_N);
  const pad = n.length < 6 ? '000000'.slice(n.length) + n : n;
  return Date.now() + '_' + pad;
}

function stamp_(v){
  if (v instanceof Date) return isNaN(v.getTime()) ? 0 : v.getTime();
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

/* ------------------------------ WRITE ------------------------------- */

function saveWorkout_L(w, actor){
  if (!w || !w.workoutId) return { ok:false, error:'Missing workout' };
  const sh = getSheet(getSS(), SHEET_LOGS, LOG_HEADERS);
  const existing = rowsForWorkout_(sh, w.workoutId);
  if (existing.length && !sameOwner_(existing[0].userId, actor)) return { ok:false, error:'That workout belongs to someone else' };
  const latest = pickRevision_(existing);
  if (w.baseUpdatedAt!=null && String(w.baseUpdatedAt)!=='' && latest.length){
    const serverUpdated = latest.reduce(function(m,r){ return Math.max(m, stamp_(r.updatedAt)); }, 0);
    const serverDone = latest.filter(isCompletedRow_).length;
    const incomingDone = countCompleted_(w);
    if (Number(w.baseUpdatedAt) < serverUpdated && incomingDone < serverDone){
      const built = workoutsFromRows_(latest);
      return { ok:false, error:'stale', code:'thinner', workout: built[0] || null };
    }
  }
  const revision = newRevision_();
  const uid = actorId_(actor);
  const now = Date.now();
  const rows = [];
  (w.exercises||[]).forEach(function(ex, ei){
    const sets = ex.sets||[];
    const push = function(s, si){
      rows.push([
        w.workoutId, w.date||'', w.name||'', w.status||'in_progress',
        ex.name||'', (ex.order!=null?ex.order:ei),
        (s && s.setNumber!=null ? s.setNumber : si+1),
        !s || s.weight==='' ? '' : Number(s.weight),
        !s || s.reps==='' ? '' : Number(s.reps),
        (s && s.unit) || 'lbs', !!(s && s.completed===true),
        ex.notes||'', w.notes||'', w.updatedAt||now, ex.collapsed===true,
        uid, ex.equipment||'', revision
      ]);
    };
    if (sets.length) sets.forEach(push);
    else push(null, 0);
  });
  if (!rows.length){
    rows.push([w.workoutId, w.date||'', w.name||'', w.status||'in_progress', '', 0, 1, '', '', 'lbs', false, '', w.notes||'', w.updatedAt||now, false, uid, '', revision]);
  }
  // Append first. If the drop below dies, the new copy is already on the Sheet
  // and readers prefer it over the older revision.
  sh.getRange(sh.getLastRow()+1, 1, rows.length, LOG_HEADERS.length).setValues(rows);
  if (typeof KH_TEST_FAIL_DROP !== 'undefined' && KH_TEST_FAIL_DROP){
    KH_TEST_FAIL_DROP = false;
    throw new Error('drop failed');
  }
  dropOldRevisions_(sh, w.workoutId, revision);
  syncRecords_(actor, w);
  bumpSummary_();
  return { ok:true, updatedAt:w.updatedAt||now, revision:revision };
}

function isCompletedRow_(r){
  return r.completed===true || String(r.completed).toUpperCase()==='TRUE';
}
function countCompleted_(w){
  let n = 0;
  (w.exercises||[]).forEach(function(ex){
    (ex.sets||[]).forEach(function(s){ if (s && s.completed===true) n++; });
  });
  return n;
}

function rowsForWorkout_(sh, workoutId){
  return sheetRows(getSS(), SHEET_LOGS, LOG_HEADERS).filter(function(r){ return String(r.workoutId)===String(workoutId); });
}

function dropOldRevisions_(sh, workoutId, revision){
  const all = readBody_(sh, LOG_HEADERS);
  const kept = all.filter(function(r){
    if (String(r[0]) !== String(workoutId)) return true;
    return String(r[17]||'') === String(revision);
  });
  rewriteBody_(sh, LOG_HEADERS, kept);
}

function deleteWorkout_L(workoutId, actor){
  if (!workoutId) return { ok:false, error:'Missing workoutId' };
  const sh = getSheet(getSS(), SHEET_LOGS, LOG_HEADERS);
  const existing = rowsForWorkout_(sh, workoutId);
  if (existing.length && !sameOwner_(existing[0].userId, actor)) return { ok:false, error:'That workout belongs to someone else' };
  const all = readBody_(sh, LOG_HEADERS);
  const kept = all.filter(function(r){ return String(r[0]) !== String(workoutId); });
  rewriteBody_(sh, LOG_HEADERS, kept);
  rebuildUser_(recordsActor_(actor));
  bumpSummary_();
  return { ok:true };
}

/* ------------------------------ DAYS -------------------------------- */

function readDayMap_(rows){
  const dmap = {};
  rows.forEach(function(r){
    if (!r.dayName) return;
    if (!dmap[r.dayName]) dmap[r.dayName] = { name:r.dayName, details:'', exercises:[] };
    // A blank exercise name is the day's own how-to, not a movement.
    if (!String(r.exercise||'').trim()){
      if (String(r.details||'').trim()) dmap[r.dayName].details = String(r.details);
      return;
    }
    dmap[r.dayName].exercises.push({
      name:r.exercise, sets:Number(r.defaultSets)||1, order:Number(r.order)||0,
      equipment:String(r.equipment||''),
      targetReps: r.targetReps==='' || r.targetReps==null ? '' : (Number(r.targetReps)||0),
      repRange: String(r.repRange||''),
      details: String(r.details||'')
    });
  });
  Object.keys(dmap).forEach(function(n){ dmap[n].exercises.sort(function(a,b){ return a.order-b.order; }); });
  return dmap;
}

function saveDay_L(day, actor, oldName){
  if (!day || !day.name) return { ok:false, error:'Missing day' };
  const sh = getSheet(getSS(), SHEET_DAYS, DAY_HEADERS);
  const uid = actorId_(actor);
  const all = readBody_(sh, DAY_HEADERS);
  const dropName = {};
  dropName[String(day.name)] = true;
  if (oldName) dropName[String(oldName)] = true;
  const kept = all.filter(function(r){
    if (!dropName[String(r[0])]) return true;
    return !sameOwner_(r[4], actor);
  });
  const added = (day.exercises||[]).map(function(e,i){
    return [day.name, e.name||'', Number(e.sets)||1, (e.order!=null?e.order:i), uid, e.equipment||'',
      e.targetReps===''||e.targetReps==null ? '' : Number(e.targetReps),
      String(e.repRange||''), String(e.details||'')];
  });
  if (String(day.details||'').trim()){
    added.push([day.name, '', '', '', uid, '', '', '', String(day.details)]);
  }
  rewriteBody_(sh, DAY_HEADERS, kept.concat(added));
  bumpSummary_();
  return { ok:true };
}

function deleteDay_L(name, actor){
  if (!name) return { ok:false, error:'Missing name' };
  const sh = getSheet(getSS(), SHEET_DAYS, DAY_HEADERS);
  const kept = readBody_(sh, DAY_HEADERS).filter(function(r){
    if (String(r[0]) !== String(name)) return true;
    return !sameOwner_(r[4], actor);
  });
  rewriteBody_(sh, DAY_HEADERS, kept);
  bumpSummary_();
  return { ok:true };
}

function seedStarterDays_(userId){
  const actor = { userId:userId };
  STARTER_DAYS.forEach(function(pair){
    const exercises = pair[1].map(function(s,i){
      const bits = String(s).split(':');
      return { name:bits[0], sets:Number(bits[1])||3, order:i, equipment:'', targetReps:'' };
    });
    saveDay_L({ name:pair[0], exercises:exercises }, actor, '');
  });
}

/* ------------------------------ SHARED -------------------------------- */

function audienceValue_(body){
  const w = body && body.with;
  if (w == null || w === '' || w === 'everyone') return 'everyone';
  const list = Array.isArray(w) ? w : String(w).split(',');
  const ids = [];
  list.forEach(function(x){
    const id = canonUser_(x);
    if (!id || id === 'everyone' || ids.indexOf(id) >= 0) return;
    ids.push(id);
  });
  return ids.length ? ids.join(',') : 'everyone';
}
function canSeeShare_(share, actor){
  if (!share) return false;
  if (!actor) return true;
  if (canonUser_(share.ownerUserId) === canonUser_(actor.userId)) return true;
  const aud = String(share.audience||'').trim().toLowerCase();
  if (!aud || aud === 'everyone') return true;
  const me = canonUser_(actor.userId);
  return aud.split(',').some(function(id){ return canonUser_(id) === me; });
}
function visibleShared_(actor){
  return readSharedList_().filter(function(s){ return canSeeShare_(s, actor); });
}
function readSharedList_(){
  const rows = sheetRows(getSS(), SHEET_SHARED, SHARED_HEADERS);
  const map = {};
  const order = [];
  rows.forEach(function(r){
    if (!r.shareId) return;
    if (!map[r.shareId]){
      map[r.shareId] = {
        shareId:String(r.shareId), ownerUserId:String(r.ownerUserId||''), ownerName:String(r.ownerName||''),
        title:String(r.title||''), sharedAt:String(r.sharedAt||''),
        audience:String(r.audience||''), details:'', exercises:[]
      };
      order.push(r.shareId);
    } else if (!map[r.shareId].audience && r.audience) {
      map[r.shareId].audience = String(r.audience);
    }
    if (!String(r.exercise||'').trim()){
      if (String(r.details||'').trim()) map[r.shareId].details = String(r.details);
      return;
    }
    map[r.shareId].exercises.push({
      name:r.exercise, sets:Number(r.defaultSets)||1, order:Number(r.order)||0,
      equipment:String(r.equipment||''),
      targetReps: r.targetReps===''||r.targetReps==null ? '' : (Number(r.targetReps)||0),
      repRange: String(r.repRange||''),
      details: String(r.details||'')
    });
  });
  return order.map(function(id){
    map[id].exercises.sort(function(a,b){ return a.order-b.order; });
    return map[id];
  });
}

function shareDay_L(actor, body){
  if (!actor) return { ok:false, error:'Sign in required' };
  const dayName = String(body.name||'').trim();
  const days = readDayMap_(sheetRows(getSS(), SHEET_DAYS, DAY_HEADERS).filter(function(r){ return sameOwner_(r.userId, actor); }));
  const day = days[dayName];
  if (!day) return { ok:false, error:'Day not found' };
  const shareId = 's_'+canonUser_(actor.userId)+'_'+slug_(dayName);
  const audience = audienceValue_(body);
  const sh = getSheet(getSS(), SHEET_SHARED, SHARED_HEADERS);
  const kept = readBody_(sh, SHARED_HEADERS).filter(function(r){ return String(r[0]) !== shareId; });
  const now = Date.now();
  const added = day.exercises.map(function(e,i){
    return [shareId, actor.userId, actor.name||'', dayName, e.name||'', e.equipment||'', Number(e.sets)||1,
      e.targetReps===''||e.targetReps==null?'':Number(e.targetReps), (e.order!=null?e.order:i), now,
      String(e.repRange||''), String(e.details||''), audience];
  });
  if (String(day.details||'').trim()){
    added.push([shareId, actor.userId, actor.name||'', dayName, '', '', '', '', '', now, '', String(day.details), audience]);
  }
  if (!added.length){
    added.push([shareId, actor.userId, actor.name||'', dayName, '', '', '', '', '', now, '', '', audience]);
  }
  rewriteBody_(sh, SHARED_HEADERS, kept.concat(added));
  bumpSummary_();
  return { ok:true, shareId:shareId, shared: visibleShared_(actor) };
}

function unshareDay_L(actor, body){
  if (!actor) return { ok:false, error:'Sign in required' };
  const shareId = String(body.shareId||'');
  const list = readSharedList_();
  const hit = nullFind_(list, function(s){ return s.shareId===shareId; });
  if (!hit) return { ok:false, error:'Not in the pool' };
  if (canonUser_(hit.ownerUserId) !== canonUser_(actor.userId)) return { ok:false, error:'You can only unshare a day you shared' };
  const sh = getSheet(getSS(), SHEET_SHARED, SHARED_HEADERS);
  const kept = readBody_(sh, SHARED_HEADERS).filter(function(r){ return String(r[0]) !== shareId; });
  rewriteBody_(sh, SHARED_HEADERS, kept);
  bumpSummary_();
  return { ok:true };
}

function copySharedDay_L(actor, body){
  if (!actor) return { ok:false, error:'Sign in required' };
  const list = readSharedList_();
  const hit = nullFind_(list, function(s){ return s.shareId===String(body.shareId||''); });
  if (!hit) return { ok:false, error:'Not in the pool' };
  const mine = readDayMap_(sheetRows(getSS(), SHEET_DAYS, DAY_HEADERS).filter(function(r){ return sameOwner_(r.userId, actor); }));
  let name = hit.title;
  let n = 2;
  while (mine[name]) { name = hit.title+' '+n; n++; }
  saveDay_L({ name:name, details: hit.details||'', exercises: hit.exercises.map(function(e,i){
    return { name:e.name, sets:e.sets, order:i, equipment:e.equipment, targetReps:e.targetReps, repRange:e.repRange||'', details:e.details||'' };
  }) }, actor, '');
  return { ok:true, name:name };
}

function nullFind_(arr, fn){ for (let i=0;i<arr.length;i++){ if (fn(arr[i])) return arr[i]; } return null; }

/* ------------------------------ HOUSE -------------------------------- */

function getHouse_L(actor, today){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today||''))) return { ok:false, error:'date' };
  return houseFromLogs_(actor, today, sheetRows(getSS(), SHEET_LOGS, LOG_HEADERS), sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS));
}
function houseFromLogs_(actor, today, logs, people){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today||''))) return { ok:false, error:'date' };
  const start = weekStartYmd_(today);
  const end = addDaysYmd_(start, 6);
  const chosen = {};
  logs.forEach(function(r){
    if (!r.workoutId || !r.date) return;
    const date = ymd(r.date);
    if (date < start || date > end) return;
    const uid = canonUser_(r.userId);
    const key = uid+'|'+r.workoutId;
    if (!chosen[key]) chosen[key] = { uid:uid, date:date, done:false };
    if (isCompletedRow_(r)) chosen[key].done = true;
  });
  const tally = {};
  Object.keys(chosen).forEach(function(k){
    const c = chosen[k];
    if (!c.done) return;
    if (!tally[c.uid]) tally[c.uid] = { week:0, today:false };
    tally[c.uid].week++;
    if (c.date === today) tally[c.uid].today = true;
  });
  const me = canonUser_(actor.userId);
  const myName = String(actor.name||'').trim().toLowerCase();
  const others = [];
  people.forEach(function(p){
    const id = canonUser_(p.userId);
    const name = String(p.name||'').trim().toLowerCase();
    if (id === me) return;
    if (myName && name === myName) return;
    const t = tally[id] || { week:0, today:false };
    others.push({ name:String(p.name||''), userId:id, trainedToday:!!t.today, weekCount:t.week });
  });
  others.sort(function(a,b){ return a.name.localeCompare(b.name); });
  const mine = tally[me] || { week:0, today:false };
  return { ok:true, others:others, you:{ weekCount:mine.week } };
}

function weekStartYmd_(iso){
  const p = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(p[0], p[1]-1, p[2]));
  const off = (dt.getUTCDay()+6)%7;
  dt.setUTCDate(dt.getUTCDate()-off);
  return ymdUtc_(dt);
}
function addDaysYmd_(iso, n){
  const p = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(p[0], p[1]-1, p[2]));
  dt.setUTCDate(dt.getUTCDate()+n);
  return ymdUtc_(dt);
}
function ymdUtc_(dt){
  const z = function(n){ return (n<10?'0':'')+n; };
  return dt.getUTCFullYear()+'-'+z(dt.getUTCMonth()+1)+'-'+z(dt.getUTCDate());
}

/* ------------------------------ SETTINGS -------------------------------- */

function saveSettings_L(settings, actor){
  settings = settings || {};
  if (!actor) return saveSettingsMapMerge_(settings);
  const people = sheetRows(getSS(), SHEET_PEOPLE, PEOPLE_HEADERS);
  const u = findPerson_(people, actor.userId);
  if (!u) return { ok:false, error:'Unknown person' };
  if (settings.unit) u.unit = settings.unit;
  if (Object.prototype.hasOwnProperty.call(settings, 'bodyWeight')) u.bodyWeight = settings.bodyWeight;
  if (Object.prototype.hasOwnProperty.call(settings, 'typePrefs')) u.typePrefs = settings.typePrefs;
  savePeople_(people);
  if (isMichaelId_(u.userId)){
    const map = loadSettingsMap_();
    if (settings.unit) map.unit = settings.unit;
    if (Object.prototype.hasOwnProperty.call(settings, 'bodyWeight')) map.bodyWeight = settings.bodyWeight;
    if (Object.prototype.hasOwnProperty.call(settings, 'typePrefs')) map.typePrefs = settings.typePrefs;
    saveSettingsMap_(map);
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'bodyWeight') || Object.prototype.hasOwnProperty.call(settings, 'typePrefs')){
    rebuildUser_(actor);
  }
  bumpSummary_();
  return { ok:true };
}

function saveSettingsMapMerge_(settings){
  const map = loadSettingsMap_();
  Object.keys(settings||{}).forEach(function(k){ map[k] = settings[k]; });
  saveSettingsMap_(map);
  return { ok:true };
}
function loadSettingsMap_(){
  const map = {};
  sheetRows(getSS(), SHEET_SETTINGS, SET_HEADERS).forEach(function(r){ if (r.key) map[r.key] = r.value; });
  return map;
}
function saveSettingsMap_(map){
  const sh = getSheet(getSS(), SHEET_SETTINGS, SET_HEADERS);
  const rows = Object.keys(map).map(function(k){ return [k, map[k]]; });
  rewriteBody_(sh, SET_HEADERS, rows);
}

/* ----------------------------- helpers ------------------------------ */

function getSS(){
  if (typeof KH_SS !== 'undefined' && KH_SS) return KH_SS;
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet(ss, name, headers){
  let sh = ss.getSheetByName(name);
  if (!sh){
    sh = ss.insertSheet(name);
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else if (sh.getLastRow() === 0){
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < headers.length){
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function putCell_(o, key, value){
  const k = String(key==null?'':key).trim();
  if (!k) return;
  if (k.toLowerCase()==='isowner'){
    // A checked box wins over an empty cell that happens to share the name.
    if (truthyFlag_(value) || !truthyFlag_(o.isOwner)) o.isOwner = value;
    return;
  }
  o[k] = value;
}
var KH_READS = null;
function noteSheetRead_(name){
  if (KH_READS && KH_READS.push) KH_READS.push(name);
}
function sheetRows(ss, name, headers){
  noteSheetRead_(name);
  const sh = getSheet(ss, name, headers);
  const last = sh.getLastRow();
  if (last < 2) return [];
  // Read by the names on row 1, not only by the order this file expects.
  // The owner checkbox still counts if it sits past the original columns.
  const width = Math.max(sh.getLastColumn(), headers.length);
  const head = sh.getRange(1,1,1,width).getValues()[0];
  const values = sh.getRange(2,1,last-1,width).getValues();
  return values.map(function(row){
    const o = {};
    headers.forEach(function(h,i){ putCell_(o, h, row[i]); });
    for (let i=0;i<head.length;i++) putCell_(o, head[i], row[i]);
    return o;
  }).filter(function(o){ return String(o[headers[0]]==null?'':o[headers[0]]).length > 0; });
}

function readBody_(sh, headers){
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2,1,last-1,headers.length).getValues().filter(function(r){
    return String(r[0]==null?'':r[0]).length > 0;
  });
}

function rewriteBody_(sh, headers, body){
  const width = headers.length;
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last-1, width).clearContent();
  const clean = (body||[]).map(function(r){
    const copy = r.slice(0, width);
    while (copy.length < width) copy.push('');
    return copy;
  });
  if (clean.length) sh.getRange(2, 1, clean.length, width).setValues(clean);
}

/* One lock for the whole request. If we cannot get it, do not read or write.
   Writing without the lock is what created the July duplicate rows. */
function withLock(fn){
  const lock = LockService.getScriptLock();
  try { lock.waitLock(25000); }
  catch (e) { return { ok:false, error:'busy' }; }
  try { return fn(); }
  finally { try { lock.releaseLock(); } catch (e2) {} }
}

function ymd(v){
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}
function ymdToday_(){
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}
function daysBetween_(a, b){
  const pa = String(a).split('-').map(Number), pb = String(b).split('-').map(Number);
  const da = Date.UTC(pa[0], pa[1]-1, pa[2]);
  const db = Date.UTC(pb[0], pb[1]-1, pb[2]);
  return Math.round((db-da)/86400000);
}

/* About once a week, copy Logs onto its own tab. A bad save can then be
   put back from that tab. The copy runs on the next open after 7 days,
   inside the same lock as the read, and a failure here never fails the read. */
function maybeBackupLogs_(){
  try {
    const map = loadSettingsMap_();
    const today = ymdToday_();
    if (map.lastBackup && daysBetween_(map.lastBackup, today) < 7) return;
    const ss = getSS();
    const src = getSheet(ss, SHEET_LOGS, LOG_HEADERS);
    if (src.getLastRow() < 2){
      map.lastBackup = today;
      saveSettingsMap_(map);
      return;
    }
    const name = 'LogsBackup_'+today.replace(/-/g,'');
    let dest = ss.getSheetByName(name);
    if (!dest) dest = ss.insertSheet(name);
    else dest.clear();
    const last = src.getLastRow();
    const cols = Math.max(src.getLastColumn(), LOG_HEADERS.length);
    const values = src.getRange(1, 1, last, cols).getValues();
    if (values.length) dest.getRange(1, 1, values.length, values[0].length).setValues(values);
    map.lastBackup = today;
    saveSettingsMap_(map);
  } catch (e) {}
}

function json(obj){
  const out = ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
  out.data = obj;
  return out;
}

function movedPage_(){
  const html = '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Kinetic Haus</title></head>'
    + '<body style="margin:0;background:#0a0a0b;color:#f4f4f6;font-family:sans-serif">'
    + '<div style="max-width:28rem;margin:0 auto;padding:48px 24px">'
    + '<p style="letter-spacing:.16em;font-size:12px;color:#8b8b96">KINETIC HAUS</p>'
    + '<h1 style="font-size:32px;margin:12px 0">This app has moved</h1>'
    + '<p style="line-height:1.45;color:#c8c8d0">The workout tracker now lives on its own page. This address is only the data connection.</p>'
    + '<p style="margin-top:28px"><a href="https://mlombardi29.github.io/kinetic-haus/" style="display:inline-block;background:#fff;color:#0a0a0b;text-decoration:none;font-weight:700;padding:14px 18px;border-radius:12px">Open Kinetic Haus</a></p>'
    + '</div></body></html>';
  return HtmlService.createHtmlOutput(html)
    .setTitle('Kinetic Haus')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ============================ DATA REPAIR ============================
 * ONE-TIME cleanup for the July 2026 duplicate-row glitch.
 * Already run. Safe to run twice. Pads rows out to the current header width.
 * ==================================================================== */
function runCleanupJuly2026(){
  return withLock(function(){
    const sh = getSheet(getSS(), SHEET_LOGS, LOG_HEADERS);
    const last = sh.getLastRow();
    if (last < 2) return 'Logs sheet is empty — nothing to clean.';
    const data = sh.getRange(2,1,last-1,LOG_HEADERS.length).getValues();
    const map = {}, order = [];
    data.forEach(function(r){
      if (!String(r[0])) return;
      const key = [r[0], r[4], r[5], r[6]].join('|');
      if (!(key in map)) order.push(key);
      map[key] = r.slice();
    });
    let rows = order.map(function(k){ return map[k]; });
    rows.forEach(function(r){ if (r[0] === 'w_mr6dju07le4ci') r[3] = 'completed'; });
    const JUL22 = 'w_mrwg9fm1opdg0';
    const ts = rows.filter(function(r){ return r[0] === JUL22; })
      .reduce(function(m,r){ return Math.max(m, Number(r[13])||0); }, Date.now());
    rows = rows.filter(function(r){ return r[0] !== JUL22; });
    const EX = [
      ['Chin-Ups', 0, 6, '', 'Wide grip'],
      ['One-Arm Dumbbell Rows', 1, 12, 55, ''],
      ['Reverse Flies', 2, 12, 70, ''],
      ['Shoulder Press', 3, 12, 140, ''],
      ['Lateral Raises', 4, 10, 40, ''],
      ['Russian Twists', 5, 25, '', ''],
      ['Plank with Shoulder Taps', 6, 60, '', ''],
      ['Abdominal crunch', 7, 14, 200, '']
    ];
    EX.forEach(function(e){ for (let s = 1; s <= 3; s++){
      rows.push([JUL22, '2026-07-22', 'Back, Shoulders & Core', 'completed',
        e[0], e[1], s, e[3]===''?'':e[3], e[2], 'lbs', true, e[4], '', ts, true]);
    }});
    rows = rows.map(function(r){
      const copy = r.slice(0, LOG_HEADERS.length);
      while (copy.length < LOG_HEADERS.length) copy.push('');
      return copy;
    });
    rewriteBody_(sh, LOG_HEADERS, rows);
    return 'Cleanup done. Logs now has ' + rows.length + ' rows.';
  });
}

function setup(){
  const ss = getSS();
  getSheet(ss, SHEET_LOGS, LOG_HEADERS);
  getSheet(ss, SHEET_DAYS, DAY_HEADERS);
  getSheet(ss, SHEET_SETTINGS, SET_HEADERS);
  getSheet(ss, SHEET_PEOPLE, PEOPLE_HEADERS);
  getSheet(ss, SHEET_SHARED, SHARED_HEADERS);
  saveSettingsMapMerge_({ unit:'lbs' });
  ensureMichael_();
}
