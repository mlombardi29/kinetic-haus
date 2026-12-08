const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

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

function load(){
  const code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  const state = { failLock: false };
  const context = {
    console,
    KH_SS: null,
    KH_TEST_FAIL_DROP: false,
    SpreadsheetApp: { getActiveSpreadsheet(){ return context.KH_SS; } },
    LockService: {
      getScriptLock(){
        return {
          waitLock(){
            if (state.failLock) throw new Error('lock timeout');
            if (state.held) throw new Error('reentered');
            state.held = true;
          },
          releaseLock(){ state.held = false; }
        };
      }
    },
    Utilities: {
      formatDate(date, tz, fmt){
        const z = n => String(n).padStart(2, '0');
        const y = date.getFullYear(), m = z(date.getMonth() + 1), d = z(date.getDate());
        if (String(fmt).indexOf('MM') === -1 && String(fmt).indexOf('-') === -1) return '' + y + m + d;
        return y + '-' + m + '-' + d;
      }
    },
    Session: { getScriptTimeZone(){ return 'America/New_York'; } },
    ContentService: {
      MimeType: { JSON: 'JSON' },
      createTextOutput(s){ return { body: s, setMimeType(){ return this; } }; }
    },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
      createHtmlOutput(html){
        const o = { _html: html };
        o.setTitle = () => o;
        o.addMetaTag = () => o;
        o.setXFrameOptionsMode = () => o;
        return o;
      }
    }
  };
  context.state = state;
  context.KH_SS = {
    _sheets: {},
    getSheetByName(n){ return this._sheets[n] || null; },
    insertSheet(n){ this._sheets[n] = makeSheet(); return this._sheets[n]; },
    names(){ return Object.keys(this._sheets); }
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  context.post = (action, extra) => JSON.parse(context.doPost({
    postData: { contents: JSON.stringify(Object.assign({ action }, extra || {})) }
  }).body);
  return context;
}

function wo(id, name, sets, extra){
  return Object.assign({
    workoutId: id,
    date: '2026-12-06',
    name: 'Day',
    status: 'completed',
    updatedAt: 1000,
    notes: '',
    exercises: [{
      name, order: 0, notes: '', equipment: 'Dumbbells', collapsed: false,
      sets: sets.map((s, i) => Object.assign({ setNumber: i + 1, unit: 'lbs', weight: 50, reps: 8, completed: true }, s))
    }]
  }, extra || {});
}

test('a browser visit with no action is the moved page, not the old app', () => {
  const g = load();
  const page = g.doGet({});
  assert.match(page._html, /mlombardi29\.github\.io\/kinetic-haus/);
  assert.equal(page._html.includes('Index'), false);
});

test('dates stored as Date objects become YYYY-MM-DD and weeks start Monday', () => {
  const g = load();
  assert.equal(vm.runInContext('ymd(new Date(2026, 6, 4))', g), '2026-07-04');
  assert.equal(g.weekStartYmd_('2026-12-06'), '2026-11-30');
  assert.equal(g.weekStartYmd_('2026-12-07'), '2026-12-07');
  assert.equal(g.weekStartYmd_('2026-12-09'), '2026-12-07');
});

test('the current phone app still reads and writes only Michael, and cannot see Lorenzo', () => {
  const g = load();
  const roster = g.post('listUsers');
  assert.equal(roster.users[0].needsPin, true);
  assert.equal(Object.prototype.hasOwnProperty.call(roster.users[0], 'pin'), false);
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  const legacy = g.post('saveWorkout', { workout: wo('wM', 'Bench Press', [{ weight: 100, reps: 5 }]) });
  assert.equal(legacy.ok, true);
  const added = g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  assert.equal(added.user.welcome, 'Welcome Sensei Lorenzo 🙏');
  assert.equal(added.user.userId, 'lorenzo');
  g.post('saveWorkout', {
    userId: 'lorenzo', pin: '222',
    workout: wo('wL', 'Secret Lift', [{ weight: 9, reps: 9 }], { date: '2026-12-03' })
  });
  const open = JSON.parse(g.doGet({ parameter: { action: 'getData' } }).body);
  assert.equal(open.ok, true);
  assert.equal(open.workouts.length, 1);
  assert.equal(open.workouts[0].exercises[0].name, 'Bench Press');
  assert.equal(JSON.stringify(open).includes('Secret Lift'), false);
  const lz = g.post('getData', { userId: 'lorenzo', pin: '222', today: '2026-12-06' });
  assert.equal(lz.workouts.length, 1);
  assert.equal(lz.workouts[0].exercises[0].name, 'Secret Lift');
  assert.equal(JSON.stringify(lz.workouts).includes('Bench Press'), false);
  assert.equal(g.post('getData', { userId: 'lorenzo', pin: '999' }).error, 'Wrong PIN');
  const days = Object.keys(lz.days).sort();
  assert.deepEqual(days, ['Back, Shoulders & Core', 'Chest & Arms', 'Legs & Functional Core', 'Upper Body & Toning']);
});

test('a busy lock refuses the write and leaves the sheet untouched', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.state.failLock = true;
  const res = g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('w1', 'Curl', [{ reps: 8 }]) });
  assert.equal(res.error, 'busy');
  const logs = g.KH_SS.getSheetByName('Logs');
  const body = logs ? logs._rows.slice(1).filter(r => String(r[0] || '').length) : [];
  assert.equal(body.length, 0);
});

test('append survives a failed drop, and a stale thinner save is rejected', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('w1', 'Curl', [
    { weight: 50, reps: 8 }, { weight: 50, reps: 8 }, { weight: 50, reps: 6 }
  ], { updatedAt: 100 }) });
  g.KH_TEST_FAIL_DROP = true;
  const crashed = g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('w1', 'Curl', [
    { weight: 55, reps: 8 }, { weight: 55, reps: 7 }
  ], { updatedAt: 200, baseUpdatedAt: 100 }) });
  assert.equal(crashed.ok, false);
  const after = g.post('getData', { userId: 'michael', pin: '111' });
  const sets = after.workouts[0].exercises[0].sets;
  assert.equal(sets.length, 2);
  assert.equal(Number(sets[0].weight), 55);

  const thin = g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('w1', 'Curl', [
    { weight: 10, reps: 1 }
  ], { updatedAt: 50, baseUpdatedAt: 100 }) });
  assert.equal(thin.code, 'thinner');
  const still = g.post('getData', { userId: 'michael', pin: '111' });
  assert.equal(still.workouts[0].exercises[0].sets.length, 2);

  const allowed = g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('w1', 'Curl', [
    { weight: 40, reps: 12 }
  ], { updatedAt: 300, baseUpdatedAt: 200 }) });
  assert.equal(allowed.ok, true);
  const gone = g.post('getData', { userId: 'michael', pin: '111' });
  assert.equal(gone.workouts[0].exercises[0].sets.length, 1);
  assert.equal(Number(gone.workouts[0].exercises[0].sets[0].weight), 40);
});

test('one person cannot delete another person\'s workout', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('wM', 'Bench Press', [{ weight: 100, reps: 5 }]) });
  const denied = g.post('deleteWorkout', { userId: 'lorenzo', pin: '222', workoutId: 'wM' });
  assert.equal(denied.ok, false);
  const still = g.post('getData', { userId: 'michael', pin: '111' });
  assert.equal(still.workouts.length, 1);
});

test('the house card is counts only, Monday week, and a checked set counts', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('a', 'Bench Press', [{ completed: true }], { date: '2026-12-06' }) });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('old', 'Squat', [{ completed: true }], { date: '2026-11-29' }) });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('c', 'Secret Lift', [{ completed: true }], { date: '2026-12-03' }) });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('d', 'Secret Lift', [{ completed: false }], { date: '2026-12-05', status: 'in_progress' }) });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('e', 'Secret Lift', [{ completed: true }], { date: '2026-12-06', status: 'in_progress' }) });
  const house = g.post('getHouse', { userId: 'lorenzo', pin: '222', today: '2026-12-06' });
  assert.equal(house.ok, true);
  assert.equal(house.others.length, 1);
  assert.equal(house.others[0].name, 'Michael');
  assert.equal(house.others[0].trainedToday, true);
  assert.equal(house.others[0].weekCount, 1);
  assert.equal(house.you.weekCount, 2);
  assert.equal(JSON.stringify(house).includes('Secret'), false);
  assert.equal(JSON.stringify(house).includes('Bench'), false);
  const nope = g.post('addUser', { userId: 'lorenzo', pin: '222', name: 'Sam', newPin: '333' });
  assert.match(nope.error, /Only Michael/);
});

test('the signed-in person is never the other person, and blank ids still count as Michael', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  const people = g.KH_SS.getSheetByName('People');
  people._rows[1][0] = 'Michael';
  g.post('saveWorkout', { workout: wo('blank', 'Squat', [{ completed: true }], { date: '2026-12-06' }) });
  g.post('saveWorkout', { workout: wo('blank2', 'Bench Press', [{ completed: true }], { date: '2026-12-04' }) });
  g.post('saveWorkout', { workout: wo('blank3', 'Row', [{ completed: true }], { date: '2026-12-02' }) });
  const alone = g.post('getHouse', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(alone.others.length, 0);
  assert.equal(alone.you.weekCount, 3);
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('lz', 'Curl', [{ completed: true }], { date: '2026-12-06' }) });
  const mine = g.post('getHouse', { userId: 'Michael', pin: '111', today: '2026-12-06' });
  assert.equal(mine.others.length, 1);
  assert.equal(mine.others[0].name, 'Lorenzo');
  assert.equal(mine.others[0].weekCount, 1);
  assert.equal(mine.you.weekCount, 3);
  assert.equal(JSON.stringify(mine.others).toLowerCase().includes('michael'), false);
});

test('a shared day is a copy: edits and unshare do not cross', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('saveDay', { userId: 'michael', pin: '111', day: {
    name: 'Arms',
    details: 'Warm up the elbows first.',
    exercises: [{ name: 'Bicep Curl', sets: 2, order: 0, equipment: 'Dumbbells', targetReps: 8, repRange: '5-10', details: 'Elbows pinned. Stop at a clean miss.' }]
  }});
  const shared = g.post('shareDay', { userId: 'michael', pin: '111', name: 'Arms' });
  assert.equal(shared.ok, true);
  const copied = g.post('copySharedDay', { userId: 'lorenzo', pin: '222', shareId: shared.shareId });
  assert.equal(copied.name, 'Arms');
  const freshCopy = g.post('getData', { userId: 'lorenzo', pin: '222' });
  assert.equal(freshCopy.days.Arms.details, 'Warm up the elbows first.');
  assert.equal(freshCopy.days.Arms.exercises[0].repRange, '5-10');
  assert.equal(freshCopy.days.Arms.exercises[0].details, 'Elbows pinned. Stop at a clean miss.');
  g.post('saveDay', { userId: 'lorenzo', pin: '222', day: {
    name: 'Arms',
    exercises: [{ name: 'Hammer Curl', sets: 4, order: 0, equipment: 'Cable', targetReps: 12 }]
  }});
  const michael = g.post('getData', { userId: 'michael', pin: '111' });
  assert.equal(michael.days.Arms.exercises.length, 1);
  assert.equal(michael.days.Arms.exercises[0].name, 'Bicep Curl');
  assert.equal(michael.days.Arms.exercises[0].equipment, 'Dumbbells');
  assert.equal(michael.days.Arms.exercises[0].repRange, '5-10');
  assert.equal(michael.days.Arms.exercises[0].details, 'Elbows pinned. Stop at a clean miss.');
  assert.equal(michael.days.Arms.details, 'Warm up the elbows first.');
  const headers = g.KH_SS.getSheetByName('Days')._rows[0];
  assert.equal(headers.slice(-2).join(','), 'repRange,details');
  const pool = michael.shared.find(s => s.shareId === shared.shareId);
  assert.equal(pool.ownerName, 'Michael');
  assert.equal(pool.exercises.length, 1);
  assert.equal(pool.exercises[0].name, 'Bicep Curl');
  assert.equal(pool.exercises[0].targetReps, 8);
  assert.equal(pool.exercises[0].repRange, '5-10');
  assert.equal(pool.exercises[0].details, 'Elbows pinned. Stop at a clean miss.');
  assert.equal(pool.details, 'Warm up the elbows first.');
  const denied = g.post('unshareDay', { userId: 'lorenzo', pin: '222', shareId: shared.shareId });
  assert.equal(denied.ok, false);
  assert.equal(g.post('unshareDay', { userId: 'michael', pin: '111', shareId: shared.shareId }).ok, true);
  const lz = g.post('getData', { userId: 'lorenzo', pin: '222' });
  assert.equal(lz.days.Arms.exercises[0].name, 'Hammer Curl');
  assert.equal(lz.days.Arms.details || '', '');
  assert.equal(lz.shared.length, 0);
});

test('Michael stays the owner when the checkbox is not in the original column', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  const sh = g.KH_SS.getSheetByName('People');
  const header = sh._rows[0];
  const row = sh._rows[1];
  const idx = header.indexOf('isOwner');
  row[idx] = '';
  header[12] = 'isOwner';
  row[12] = true;
  const data = g.post('getData', { userId: 'michael', pin: '111' });
  assert.equal(data.ok, true);
  assert.equal(data.user.isOwner, true);
  assert.equal(data.user.userId, 'michael');
  row[12] = 'TRUE';
  const again = g.post('getData', { userId: 'Michael', pin: '111' });
  assert.equal(again.user.isOwner, true);
});

test('a capitalized Michael can share, and only the chosen people see it', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  const people = g.KH_SS.getSheetByName('People');
  people._rows[1][0] = 'Michael';
  g.post('saveDay', { day: { name: 'Legs', exercises: [{ name: 'Squat', sets: 3, order: 0, equipment: 'Barbell' }] } });
  const shared = g.post('shareDay', { userId: 'Michael', pin: '111', name: 'Legs', with: ['lorenzo'] });
  assert.equal(shared.ok, true);
  assert.equal(shared.shareId, 's_michael_legs');
  g.post('addUser', { userId: 'Michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('addUser', { userId: 'Michael', pin: '111', name: 'Sam', newPin: '333' });
  const lz = g.post('getData', { userId: 'lorenzo', pin: '222' });
  assert.equal(lz.shared.some(s => s.title === 'Legs'), true);
  const sam = g.post('getData', { userId: 'sam', pin: '333' });
  assert.equal(sam.shared.some(s => s.title === 'Legs'), false);
  const me = g.post('getData', { userId: 'Michael', pin: '111' });
  assert.equal(me.days.Legs.exercises[0].name, 'Squat');
  assert.equal(me.shared.some(s => s.title === 'Legs'), true);
  const all = g.post('shareDay', { userId: 'Michael', pin: '111', name: 'Legs' });
  assert.equal(all.ok, true);
  const samAll = g.post('getData', { userId: 'sam', pin: '333' });
  assert.equal(samAll.shared.some(s => s.shareId === all.shareId), true);
  const sh = g.KH_SS.getSheetByName('Shared');
  sh._rows.forEach((r, i) => { if (i > 0 && r[0]) r[12] = ''; });
  const legacy = g.post('getData', { userId: 'sam', pin: '333' });
  assert.equal(legacy.shared.some(s => s.title === 'Legs'), true);
  const headers = sh._rows[0];
  assert.equal(headers[headers.length - 1], 'audience');
});

test('getSummary reads stored bests and matches the house card', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('bench', 'Bench Press', [
    { weight: 100, reps: 8, completed: true },
    { weight: 100, reps: 8, completed: true }
  ], { date: '2026-12-01', name: 'Push' }) });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('allout', 'Bench Press', [
    { weight: 140, reps: 1, completed: true }
  ], { date: '2026-12-02', name: 'Push' }) });
  g.KH_READS = [];
  const sum = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  const logsDuring = g.KH_READS.filter(n => n === 'Logs').length;
  const house = g.post('getHouse', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(sum.ok, true);
  assert.equal(logsDuring, 0);
  const ex = sum.summary.exercises['bench press|dumbbells'];
  assert.equal(Number(ex.everyday.weight), 100);
  assert.equal(ex.hasMulti, true);
  assert.equal(Number(ex.allOut.weight), 140);
  assert.equal(sum.youWeek, house.you.weekCount);
  assert.equal(JSON.stringify(sum.house), JSON.stringify(house.others));
  assert.equal(sum.recent.length, 2);
});

test('stored bests match a full recompute for iron, bodyweight, and timed', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('saveSettings', { userId: 'michael', pin: '111', settings: { bodyWeight: 180 } });
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  const push = (id, name, date, exercises, who) => g.post('saveWorkout', Object.assign({
    workout: {
      workoutId: id, date, name, status: 'completed', updatedAt: 1000, notes: '',
      exercises
    }
  }, who || { userId: 'michael', pin: '111' }));
  push('iron1', 'Push', '2026-12-01', [{
    name: 'Bench Press', equipment: 'Barbell', order: 0, notes: '',
    sets: [{ setNumber: 1, weight: 100, reps: 8, completed: true }, { setNumber: 2, weight: 100, reps: 8, completed: true }]
  }]);
  push('iron2', 'Push', '2026-12-02', [{
    name: 'Bench Press', equipment: 'Barbell', order: 0, notes: '',
    sets: [{ setNumber: 1, weight: 140, reps: 1, completed: true }]
  }]);
  push('core1', 'Core', '2026-12-03', [
    { name: 'Push-Ups', equipment: '', order: 0, notes: '', sets: [
      { setNumber: 1, weight: '', reps: 10, completed: true },
      { setNumber: 2, weight: '', reps: 10, completed: true }
    ]},
    { name: 'Plank', equipment: '', order: 1, notes: '', sets: [
      { setNumber: 1, weight: '', reps: 45, completed: true }
    ]}
  ]);
  push('core2', 'Core', '2026-12-04', [{
    name: 'Push-Ups', equipment: '', order: 0, notes: '',
    sets: [{ setNumber: 1, weight: '', reps: 8, completed: true }]
  }]);
  push('lz', 'Curl', '2026-12-06', [{
    name: 'Bicep Curl', equipment: 'Dumbbells', order: 0, notes: '',
    sets: [{ setNumber: 1, weight: 25, reps: 12, completed: true }]
  }], { userId: 'lorenzo', pin: '222' });
  const first = g.post('backfillBests', { userId: 'michael', pin: '111' });
  assert.equal(first.ok, true);
  const snapshot = JSON.stringify(g.KH_SS.getSheetByName('Bests')._rows);
  const second = g.post('backfillBests', { userId: 'michael', pin: '111' });
  assert.equal(second.ok, true);
  assert.equal(JSON.stringify(g.KH_SS.getSheetByName('Bests')._rows), snapshot);
  g.KH_READS = [];
  const sum = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(g.KH_READS.filter(n => n === 'Logs').length, 0);
  const bench = sum.summary.exercises['bench press|barbell'];
  assert.equal(bench.metric, 100);
  assert.equal(bench.everyday.weight, 100);
  assert.equal(bench.everyday.reps, 8);
  assert.equal(bench.hasMulti, true);
  assert.equal(bench.allOut.weight, 140);
  const ups = sum.summary.exercises['push-ups|unspecified'];
  assert.equal(ups.type, 'bodyweight');
  assert.equal(ups.metric, 10);
  assert.equal(ups.reps, 10);
  const plank = sum.summary.exercises['plank|unspecified'];
  assert.equal(plank.type, 'timed');
  assert.equal(plank.metric, 45);
  assert.equal(plank.seconds, 45);
  const coreWork = (180 * 0.64) * 20 + (180 * 0.30) * 45 / 4;
  assert.equal(g.bwFactor_('Push-Ups'), 0.64);
  assert.equal(g.bwFactor_('Plank'), 0.30);
  assert.equal(sum.summary.days.core.work, coreWork);
  assert.equal(sum.summary.days.push.work, 1600);
  assert.equal(sum.summary.exercises['bicep curl|dumbbells'], undefined);
  const house = g.post('getHouse', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(sum.youWeek, house.you.weekCount);
  assert.equal(JSON.stringify(sum.house), JSON.stringify(house.others));
  g.KH_BEST_WRITES = [];
  const worse = push('core3', 'Core', '2026-12-05', [{
    name: 'Push-Ups', equipment: '', order: 0, notes: '',
    sets: [
      { setNumber: 1, weight: '', reps: 4, completed: true },
      { setNumber: 2, weight: '', reps: 4, completed: true }
    ]
  }]);
  assert.equal(worse.ok, true);
  assert.equal(g.KH_BEST_WRITES.length, 0);
  const again = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(again.summary.days.core.work, coreWork);
  assert.equal(again.summary.exercises['push-ups|unspecified'].metric, 10);
  const better = push('core4', 'Core', '2026-12-05', [{
    name: 'Push-Ups', equipment: '', order: 0, notes: '',
    sets: [
      { setNumber: 1, weight: '', reps: 20, completed: true },
      { setNumber: 2, weight: '', reps: 20, completed: true }
    ]
  }]);
  assert.equal(better.ok, true);
  assert.equal(g.KH_BEST_WRITES.length, 1);
  const raised = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(raised.summary.exercises['push-ups|unspecified'].metric, 20);
  assert.equal(raised.summary.days.core.work, (180 * 0.64) * 40);
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: {
    workoutId: 'core1', date: '2026-12-03', name: 'Core', status: 'completed', updatedAt: 5000, notes: '',
    exercises: [
      { name: 'Push-Ups', equipment: '', order: 0, notes: '', sets: [
        { setNumber: 1, weight: '', reps: 1, completed: true },
        { setNumber: 2, weight: '', reps: 1, completed: true }
      ]},
      { name: 'Plank', equipment: '', order: 1, notes: '', sets: [
        { setNumber: 1, weight: '', reps: 10, completed: true }
      ]}
    ]
  }});
  const deduped = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(deduped.summary.exercises['push-ups|unspecified'].metric, 20);
  assert.equal(deduped.summary.exercises['plank|unspecified'].metric, 10);
  assert.equal(deduped.summary.days.core.work, (180 * 0.64) * 40);
  g.post('resetMaxes', { userId: 'michael', pin: '111', date: '2026-12-03' });
  const reset = g.post('getSummary', { userId: 'michael', pin: '111', today: '2026-12-06' });
  assert.equal(reset.summary.exercises['bench press|barbell'], undefined);
  assert.equal(reset.summary.exercises['push-ups|unspecified'].metric, 20);
  assert.equal(reset.summary.days.core.work, (180 * 0.64) * 40);
});

test('a PIN check does not read the workout history', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.KH_READS = [];
  const ok = g.post('checkPin', { userId: 'michael', pin: '111' });
  assert.equal(ok.ok, true);
  assert.equal(ok.user.isOwner, true);
  assert.equal(ok.user.name, 'Michael');
  assert.equal((g.KH_READS || []).filter(n => n === 'Logs').length, 0);
  const bad = g.post('checkPin', { userId: 'michael', pin: '999' });
  assert.equal(bad.error, 'Wrong PIN');
});

test('getData reads Logs once and the house card matches getHouse', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('addUser', { userId: 'michael', pin: '111', name: 'Lorenzo', newPin: '222' });
  g.post('saveWorkout', { workout: wo('blank', 'Squat', [{ completed: true }], { date: '2026-12-06' }) });
  g.post('saveWorkout', { userId: 'michael', pin: '111', workout: wo('m2', 'Bench', [{ completed: true }], { date: '2026-12-04' }) });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('lz', 'Curl', [{ completed: true }], { date: '2026-12-06' }) });
  g.post('saveWorkout', { userId: 'lorenzo', pin: '222', workout: wo('old', 'Curl', [{ completed: true }], { date: '2026-11-01' }) });
  g.KH_READS = [];
  const data = g.post('getData', { userId: 'Michael', pin: '111', today: '2026-12-06' });
  const logsDuringGet = g.KH_READS.filter(n => n === 'Logs').length;
  const house = g.post('getHouse', { userId: 'Michael', pin: '111', today: '2026-12-06' });
  assert.equal(data.youWeek, house.you.weekCount);
  assert.equal(JSON.stringify(data.house), JSON.stringify(house.others));
  assert.equal(data.youWeek, 2);
  assert.equal(data.house.length, 1);
  assert.equal(data.house[0].name, 'Lorenzo');
  assert.equal(data.house[0].weekCount, 1);
  assert.equal(logsDuringGet, 1);
});

test('opening the app takes a Logs backup, and a second open the same week does not add another', () => {
  const g = load();
  g.post('setInitialPin', { userId: 'michael', newPin: '111' });
  g.post('saveWorkout', { workout: wo('w1', 'Curl', [{ reps: 8 }]) });
  const first = g.post('getData');
  assert.equal(first.backupDue, true);
  assert.equal(g.KH_SS.names().filter(n => n.indexOf('LogsBackup_') === 0).length, 0);
  g.post('runBackup', { userId: 'michael', pin: '111' });
  const backups = g.KH_SS.names().filter(n => n.indexOf('LogsBackup_') === 0);
  assert.equal(backups.length, 1);
  const tab = g.KH_SS.getSheetByName(backups[0]);
  const flat = JSON.stringify(tab._rows);
  assert.match(flat, /Curl/);
  g.post('getData');
  assert.equal(g.KH_SS.names().filter(n => n.indexOf('LogsBackup_') === 0).length, 1);
});
