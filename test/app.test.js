const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

function loadApp(){
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(s => s[1]);
  const main = scripts.find(s => s.includes('function boot'));
  const bag = {};
  const context = {
    console, setTimeout, clearTimeout, URL, URLSearchParams,
    sessionStorage: {
      getItem(k){ return Object.prototype.hasOwnProperty.call(bag, k) ? bag[k] : null; },
      setItem(k, v){ bag[k] = String(v); },
      removeItem(k){ delete bag[k]; }
    }
  };
  vm.createContext(context);
  vm.runInContext(main + '\nthis.__kh = { state, maxSnapshot, weekStartYmd, weekKey, todayISO, equipmentOptions, inferEquipment, houseCardHtml, num, exerciseIconKey, exerciseCard, detailsBlock, chevronMark, EX_ICON, viewLogger, shareSheetHtml, friendlyError, authFailureSignsOut, saveSession, readSession, clearSession, applyServerUser, ownerToolsOn, beginLoginAttempt, failLoginAttempt, invalidateLoginAttempts, maxSnapshot, viewHistory, dayCmpHtml };', context);
  const g = context.__kh;
  g.state.workouts = [];
  g.state.maxesFrom = '';
  g.state.unit = 'lbs';
  return g;
}

function setOf(weight, reps){ return { setNumber:1, weight, reps, completed:true, unit:'lbs' }; }

test('today is the phone calendar, and the week starts Monday', () => {
  const g = loadApp();
  const iso = g.todayISO();
  assert.match(iso, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(g.weekStartYmd('2026-12-06'), '2026-11-30');
  assert.equal(g.weekStartYmd('2026-12-07'), '2026-12-07');
  assert.equal(g.weekKey('2026-12-09'), '2026-12-07');
});

test('a one-set all-out day does not move the everyday grey numbers', () => {
  const g = loadApp();
  g.state.workouts = [
    { workoutId:'a', date:'2026-11-01', status:'completed', name:'Arms', exercises:[{
      name:'Bicep Curl', equipment:'Dumbbells', sets:[setOf(50,8), Object.assign(setOf(50,8), {setNumber:2})]
    }]},
    { workoutId:'b', date:'2026-11-08', status:'completed', name:'Arms', exercises:[{
      name:'Bicep Curl', equipment:'Dumbbells', sets:[setOf(50,16)]
    }]}
  ];
  const snap = g.maxSnapshot('Bicep Curl', 'Dumbbells', 'live');
  assert.equal(g.num(snap.everyday.weight), 50);
  assert.equal(g.num(snap.everyday.reps), 8);
  assert.equal(g.num(snap.allOut.reps), 16);
  assert.equal(snap.hasMulti, true);
  const barbell = g.maxSnapshot('Bicep Curl', 'Barbell', 'live');
  assert.equal(barbell.everyday, null);
});

test('a hero set inside a two-set day becomes the everyday max', () => {
  const g = loadApp();
  g.state.workouts = [
    { workoutId:'a', date:'2026-11-01', status:'completed', exercises:[{
      name:'Bicep Curl', equipment:'Dumbbells', sets:[setOf(50,8), Object.assign(setOf(50,6), {setNumber:2})]
    }]},
    { workoutId:'b', date:'2026-11-08', status:'completed', exercises:[{
      name:'Bicep Curl', equipment:'Dumbbells', sets:[setOf(55,8), Object.assign(setOf(50,5), {setNumber:2})]
    }]}
  ];
  const snap = g.maxSnapshot('Bicep Curl', 'Dumbbells', '');
  assert.equal(g.num(snap.everyday.weight), 55);
  assert.equal(g.num(snap.everyday.reps), 8);
});

test('maxes from a date ignore older sets, and a blank tool is not a dumbbell max', () => {
  const g = loadApp();
  g.state.maxesFrom = '2026-12-01';
  g.state.workouts = [
    { workoutId:'old', date:'2026-11-01', status:'completed', exercises:[{
      name:'Bicep Curl', equipment:'', sets:[setOf(200,20), Object.assign(setOf(200,20), {setNumber:2})]
    }]},
    { workoutId:'new', date:'2026-12-02', status:'completed', exercises:[{
      name:'Bicep Curl', equipment:'Dumbbells', sets:[setOf(40,8), Object.assign(setOf(40,8), {setNumber:2})]
    }]}
  ];
  const snap = g.maxSnapshot('Bicep Curl', 'Dumbbells', '');
  assert.equal(g.num(snap.everyday.weight), 40);
  assert.equal(JSON.stringify(g.equipmentOptions('Bicep Curl')), JSON.stringify(['Dumbbells','Barbell','EZ-bar','Cable','Machine']));
  assert.equal(g.equipmentOptions('Bicep Curl').includes('Trap bar'), false);
  assert.equal(g.inferEquipment('Dumbbell Press'), 'Dumbbells');
});

test('the house card hides when you are the only person', () => {
  const g = loadApp();
  g.state.legacy = false;
  g.state.user = { userId:'michael', name:'Michael' };
  g.state.house = [];
  assert.equal(g.houseCardHtml(false), '');
  g.state.house = [{ name:'Lorenzo', trainedToday:true, weekCount:1 }];
  g.state.workouts = [];
  const html = g.houseCardHtml(false);
  assert.match(html, /Lorenzo has already worked out today/);
  assert.match(html, /you've worked out 0 times/);
  assert.equal(html.includes('Bench'), false);
});

test('the house card hides the signed-in person and is absent while logging', () => {
  const g = loadApp();
  g.state.legacy = false;
  g.state.user = { userId: 'Michael', name: 'Michael' };
  g.state.house = [{ name: 'Michael', userId: 'michael', trainedToday: true, weekCount: 3 }];
  g.state.youWeek = 3;
  assert.equal(g.houseCardHtml(false), '');
  g.state.house = [
    { name: 'Michael', userId: 'Michael', trainedToday: true, weekCount: 3 },
    { name: 'Lorenzo', userId: 'lorenzo', trainedToday: true, weekCount: 1 }
  ];
  const card = g.houseCardHtml(false);
  assert.match(card, /Lorenzo has already worked out today/);
  assert.match(card, /worked out 1 time this week, you've worked out 3 times/);
  assert.equal(card.toLowerCase().includes('michael has'), false);
  g.state.active = { workoutId: 'w', name: 'Arms', status: 'in_progress', date: '2026-12-07', exercises: [], notes: '' };
  const logger = g.viewLogger();
  assert.equal(logger.includes('THE HOUSE'), false);
});

const LIVE_EXERCISES = [
  ['Squats',''], ['Romanian Deadlifts',''], ['Lunges',''], ['Leg Raises',''], ['Leg Presses',''],
  ['Mountain Climbers',''], ['Side Planks',''], ['Abdominal crunch',''], ['Chin-Ups',''],
  ['One-Arm Dumbbell Rows',''], ['Reverse Flies',''], ['Shoulder Press',''], ['Lateral Raises',''],
  ['Russian Twists',''], ['Plank with Shoulder Taps',''], ['Dumbbell Press',''],
  ['Incline Dumbbell Press',''], ['Dumbbell Flies',''], ['Bicep Curls',''], ['Incline Tricep Dips',''],
  ['Hammer Curls',''], ['Diamond Push-Ups',''], ['Push-Ups',''], ['Incline Dumbbell Flies',''],
  ['Dumbbell Concentration Curls',''], ['Tricep Kickbacks',''], ['Arnold Presses',''],
  ['Cable Curl',''], ['Chest-Supported Row',''],
  ['Calf Raises','Machine'], ['Hip Abduction (open legs)','Machine'], ['Hip Adduction (close legs)','Machine'],
  ['Leg Press','Machine'], ['Seated Leg Curl','Machine'], ['Leg Extensions','Machine']
];

test('every live exercise gets a specific icon, and unknowns fall back', () => {
  const g = loadApp();
  const keys = LIVE_EXERCISES.map(([n,eq]) => g.exerciseIconKey(n, eq));
  assert.equal(keys.includes('generic'), false);
  assert.equal(g.exerciseIconKey('Calf Raises', 'Machine'), 'calf-machine');
  assert.equal(g.exerciseIconKey('Calf Raises', ''), 'calf');
  assert.equal(g.exerciseIconKey('Cable Curl', ''), 'cable-curl');
  assert.equal(g.exerciseIconKey('Mystery Movement', ''), 'generic');
  assert.equal(g.exerciseIconKey('Incline Dumbbell Press', 'Dumbbells'), 'incline-db');
  assert.equal(g.EX_ICON.generic.includes('<path'), true);
});

test('grey numbers come from the summary until history is loaded', () => {
  const g = loadApp();
  g.state.historyLoaded = false;
  g.state.workouts = [];
  g.state.summary = {
    knownIds: ['old'],
    exercises: {
      'bench press|barbell': {
        everyday: { weight: 100, reps: 8, date: '2026-11-01' },
        hasMulti: true, fromSingles: false,
        allOut: null,
        bestW: { weight: 100, reps: 8, date: '2026-11-01' },
        atWeight: { '100': { weight: 100, reps: 8, date: '2026-11-01' } }
      }
    }
  };
  const snap = g.maxSnapshot('Bench Press', 'Barbell', 'live');
  assert.equal(snap.hasMulti, true);
  assert.equal(snap.everyday.weight, 100);
  const hist = g.viewHistory();
  assert.match(hist, /Load history/);
});

test('the best-day bar uses the stored work number for a bodyweight day', () => {
  const g = loadApp();
  g.state.historyLoaded = false;
  g.state.workouts = [];
  g.state.bodyWeight = '100';
  g.state.maxesFrom = '';
  g.state.summary = { knownIds:['old'], days:{ core:{ work:512, reps:8, hold:0, sets:1, volume:0, date:'2026-12-01', count:1 } }, exercises:{} };
  const html = g.dayCmpHtml({
    workoutId:'live', name:'Core', status:'in_progress',
    exercises:[{ name:'Push-Ups', equipment:'', sets:[{ setNumber:1, weight:'', reps:4, completed:true }] }]
  });
  assert.match(html, /VS BEST DAY/);
  assert.match(html, /256<\/b>\/512 lbs/);
});

test('a late sign-in failure cannot wipe a successful sign-in', () => {
  const g = loadApp();
  g.state.user = { userId: 'michael', name: 'Michael', isOwner: true };
  g.state.pin = '111';
  const gen = g.beginLoginAttempt();
  assert.equal(gen > 0, true);
  assert.equal(g.beginLoginAttempt(), 0);
  g.invalidateLoginAttempts();
  assert.equal(g.failLoginAttempt(gen, { ok: false, error: 'Wrong PIN' }), 'stale');
  assert.equal(g.state.user.userId, 'michael');
  assert.equal(g.state.pin, '111');
});

test('a saved not-owner flag cannot hide Add someone once the Sheet says yes', () => {
  const g = loadApp();
  g.state.legacy = false;
  g.state.user = { userId: 'michael', name: 'Michael', isOwner: false };
  g.state.pin = '111';
  assert.equal(g.ownerToolsOn(), false);
  g.applyServerUser({ ok: true, user: { userId: 'michael', name: 'Michael', welcome: '', isOwner: true, maxesFrom: '' } });
  assert.equal(g.state.user.isOwner, true);
  assert.equal(g.ownerToolsOn(), true);
  g.saveSession();
  assert.equal(g.readSession().isOwner, true);
  g.state.user = { userId: 'michael', name: 'Michael', isOwner: false };
  g.applyServerUser({ ok: true, user: { userId: 'michael', name: 'Michael', isOwner: 'TRUE' } });
  assert.equal(g.ownerToolsOn(), true);
  g.applyServerUser({ ok: true, user: { userId: 'lorenzo', name: 'Lorenzo', isOwner: false } });
  assert.equal(g.ownerToolsOn(), false);
});

test('the share sheet lists other people, and a failed call keeps you signed in', () => {
  const g = loadApp();
  g.state.user = { userId: 'Michael', name: 'Michael', isOwner: true };
  g.state.pin = '111';
  g.state.people = [
    { userId: 'Michael', name: 'Michael' },
    { userId: 'lorenzo', name: 'Lorenzo' }
  ];
  const html = g.shareSheetHtml('Lower Body A');
  assert.match(html, /Everyone/);
  assert.match(html, /Lorenzo/);
  assert.equal(html.includes('>Michael<'), false);
  g.state.people = [{ userId: 'Michael', name: 'Michael' }];
  const empty = g.shareSheetHtml('Legs');
  assert.match(empty, /No one else is on Kinetic Haus yet/);
  assert.match(empty, /Open Settings/);
  g.saveSession();
  const back = g.readSession();
  assert.equal(back.userId, 'Michael');
  assert.equal(back.pin, '111');
  assert.equal(g.authFailureSignsOut({ ok: false, error: 'busy', offline: true }), false);
  assert.equal(g.authFailureSignsOut({ ok: false, error: 'Wrong PIN' }), true);
  assert.equal(g.friendlyError({ ok: false, error: 'busy' }).includes('busy'), true);
  assert.equal(g.state.user.userId, 'Michael');
  assert.equal(g.state.pin, '111');
  g.clearSession();
  assert.equal(g.readSession(), null);
});

test('the same right-side chevron expands and collapses', () => {
  const g = loadApp();
  const ex = { name:'Bicep Curl', equipment:'Dumbbells', collapsed:true, notes:'', sets:[{setNumber:1,weight:'',reps:'',completed:false}], details:'Elbows pinned.' };
  g.state.active = { workoutId:'w', name:'Arms', exercises:[ex] };
  g.state.days = { Arms:{ name:'Arms', details:'Warm up.', exercises:[] } };
  const closed = g.exerciseCard(ex, 0);
  ex.collapsed = false;
  const open = g.exerciseCard(ex, 0);
  const mark = 'm6 9 6 6 6-6';
  assert.equal(closed.includes(mark), true);
  assert.equal(open.includes(mark), true);
  assert.equal(closed.includes('rotate-180'), false);
  assert.equal(open.includes('rotate-180'), true);
  assert.equal(closed.includes('viewBox="0 0 64 64"'), false);
  assert.equal(open.includes('viewBox="0 0 64 64"'), true);
  assert.equal(open.includes('w-16 h-16'), true);
  assert.equal(open.includes('m18 15'), false);
  const det = g.detailsBlock('Elbows pinned.', 'exdet-0');
  assert.match(det, /justify-between/);
  assert.match(det, /toggleDet\('exdet-0'\)/);
  assert.equal(det.indexOf('DETAILS') < det.indexOf(mark), true);
});
