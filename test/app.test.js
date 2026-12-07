const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

function loadApp(){
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(s => s[1]);
  const main = scripts.find(s => s.includes('function boot'));
  const context = { console, setTimeout, clearTimeout, URL, URLSearchParams };
  vm.createContext(context);
  vm.runInContext(main + '\nthis.__kh = { state, maxSnapshot, weekStartYmd, weekKey, todayISO, equipmentOptions, inferEquipment, houseCardHtml, num };', context);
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
