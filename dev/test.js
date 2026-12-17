// Runs the real Code.gs against the in-memory shim. Usage: node dev/test.js
var fs = require('fs'), path = require('path'), vm = require('vm');
var assert = require('assert');
var root = path.join(__dirname, '..');
var ctx = vm.createContext({ console: console, Date: Date, Math: Math, Number: Number, String: String, Object: Object, Array: Array, Error: Error, isNaN: isNaN });
vm.runInContext(fs.readFileSync(path.join(__dirname, 'gas-shim.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'Code.gs'), 'utf8'), ctx);
var g = ctx;

function names(items) { return Array.prototype.slice.call(items).map(function (i) { return i.name; }).sort().join(','); }
function byName(items, n) { return Array.prototype.slice.call(items).filter(function (i) { return i.name === n; })[0]; }

// First open as owner creates the tabs; nothing is configured yet.
var boot = g.getBootstrap();
assert.strictEqual(boot.isOwner, true);
assert.strictEqual(boot.ready, true);
assert.strictEqual(boot.configured, false);
assert.ok(g.__gasShim.book.sheets.Settings, 'settings tab created');
var cur = boot.currentMonth;

// Welcome flow.
boot = g.completeSetup({ currency: 'usd', salary: 5200, balance: 5200 });
assert.strictEqual(boot.currency, 'USD');
assert.strictEqual(boot.configured, true);
assert.strictEqual(boot.categories.join(','), 'Rent,Bills,School,Travel,Other,Planned');
console.log('setup ok', cur);

// Templates.
[['Rent', 'Rent', 1500, 2], ['Electricity', 'Bills', 120, 1], ['Water', 'Bills', 40, 1], ['Internet', 'Bills', 60, 1], ['Phone', 'Bills', 45, 1], ['Insurance', 'Bills', 90, 1]]
  .forEach(function (t) { g.saveRecurring({ name: t[0], category: t[1], amount: t[2], every_n_months: t[3], start_month: cur }); });

var m = g.getMonth(cur);
assert.strictEqual(names(m.items), 'Electricity,Insurance,Internet,Phone,Rent,Water');
assert.strictEqual(m.salary, 5200);
assert.strictEqual(m.balance, 5200);
assert.strictEqual(m.totals.pending, 1500 + 120 + 40 + 60 + 45 + 90);
assert.strictEqual(m.left, 5200 - m.totals.pending);
assert.strictEqual(g.getMonth(cur).items.length, 6, 'reopening does not duplicate');
console.log('month expanded ok, left =', m.left);

var next = g.monthAdd_(cur, 1);
var n = g.getMonth(next);
assert.strictEqual(names(n.items), 'Electricity,Insurance,Internet,Phone,Water', 'rent is every 2 months');
assert.strictEqual(n.balance, null);
assert.strictEqual(n.salary, 5200);

// Mark paid keeps the row and lowers pending.
var elec = byName(m.items, 'Electricity');
g.markPaid(elec.id, true);
var m2 = g.getMonth(cur);
assert.strictEqual(m2.totals.paid, 120);
assert.strictEqual(m2.left, 5200 - (m.totals.pending - 120));
assert.strictEqual(byName(m2.items, 'Electricity').status, 'paid');
console.log('mark paid ok');

// Manual + recurring adds.
g.addItem({ month: g.monthAdd_(cur, 2), name: 'Fridge', category: 'Planned', amount: 900 });
var gym = g.addItem({ month: cur, name: 'Gym', category: 'Bills', amount: 45, recurring: { every_n_months: 1 } });
assert.strictEqual(gym.source, 'recurring');
assert.strictEqual(names(g.getPlanned()), 'Fridge');
assert.strictEqual(byName(g.getMonth(cur).items, 'Gym').amount, 45);
assert.ok(byName(g.getMonth(next).items, 'Gym'), 'added to the already-opened next month too');
assert.strictEqual(g.addItem({ month: cur, name: 'Odd', category: 'Nope', amount: 1 }).category, 'Planned', 'unknown category falls back to the last one');
console.log('add item ok');

// Forecast.
var fc = g.getForecast(cur, 6);
var m3 = g.getMonth(cur);
assert.strictEqual(fc.length, 6);
assert.strictEqual(fc[0].running, m3.left);
assert.strictEqual(fc[2].expanded, false);
assert.ok(byName(fc[2].items, 'Rent') && byName(fc[2].items, 'Rent').status === 'projected');
assert.ok(byName(fc[2].items, 'Fridge'));
assert.ok(!byName(fc[3].items, 'Rent'));
assert.strictEqual(fc[1].running, fc[0].running + fc[1].net);
console.log('forecast ok');

// Stop water after this month.
var water = byName(g.getRecurring(), 'Water');
assert.strictEqual(g.stopRecurring(water.id, cur).removed, 1);
assert.ok(byName(g.getMonth(cur).items, 'Water'));
assert.ok(!byName(g.getMonth(next).items, 'Water'));
assert.ok(!byName(g.getForecast(cur, 4)[3].items, 'Water'));
console.log('stop recurring ok');

// Delete from one month only.
g.deleteItem(byName(g.getMonth(next).items, 'Internet').id);
assert.ok(!byName(g.getMonth(next).items, 'Internet'));
assert.ok(byName(g.getMonth(cur).items, 'Internet'));
assert.ok(byName(g.getMonth(g.monthAdd_(cur, 2)).items, 'Internet'));
console.log('delete single month ok');

// Edit template with applyToPending: paid rows untouched.
var elecT = byName(g.getRecurring(), 'Electricity');
g.saveRecurring({ id: elecT.id, name: 'Electricity', category: 'Bills', amount: 130, every_n_months: 1, start_month: elecT.start_month }, { applyToPending: true });
assert.strictEqual(byName(g.getMonth(cur).items, 'Electricity').amount, 120);
assert.strictEqual(byName(g.getMonth(next).items, 'Electricity').amount, 130);
console.log('edit template ok');

// New template lands in opened months and is projected in unopened ones.
g.saveRecurring({ name: 'Streaming', category: 'Bills', amount: 12, every_n_months: 1, start_month: cur });
assert.ok(byName(g.getMonth(cur).items, 'Streaming'));
assert.ok(byName(g.getMonth(next).items, 'Streaming'));
assert.strictEqual(byName(g.getForecast(cur, 4)[3].items, 'Streaming').status, 'projected');
console.log('new template ok');

// Balance, salary, reserve.
g.setBalance(cur, 4000);
assert.strictEqual(g.getMonth(cur).balance, 4000);
g.setSalary(next, 5500);
assert.strictEqual(g.getMonth(next).salary, 5500);
g.setReserve(g.monthAdd_(cur, -1), 300);
g.setReserve(cur, 200);
var mr = g.getMonth(cur);
assert.strictEqual(mr.reserveTotal, 500);
assert.strictEqual(mr.left, 4000 - mr.totals.pending - 500);
var fr = g.getForecast(cur, 3);
assert.strictEqual(fr[0].running, mr.left);
assert.strictEqual(fr[1].reserve, 200, 'future month assumes the latest set-aside');
assert.strictEqual(fr[1].running, fr[0].running + fr[1].salary - fr[1].expenses - 200);
g.setReserve(cur, -100);
assert.strictEqual(g.getMonth(cur).reserveTotal, 200);
console.log('balance / salary / reserve ok');

// Due dates: template due_day materialises as due_on, clamped to the month length.
var feb = '2027-02';
var rentT = byName(g.getRecurring(), 'Rent');
g.saveRecurring({ id: rentT.id, name: 'Rent', category: 'Rent', amount: 1500, every_n_months: 2, start_month: rentT.start_month, due_day: 31 }, { applyToPending: true });
function day31(mo) { return mo + '-' + g.lastDayOfMonth_(mo); }   // due day 31, clamped to the month's length
assert.strictEqual(byName(g.getMonth(cur).items, 'Rent').due_on, day31(cur), 'pending row picks up the due day');
var novRent = byName(g.getMonth(g.monthAdd_(cur, 2)).items, 'Rent');
assert.strictEqual(novRent.due_on, day31(g.monthAdd_(cur, 2)));
var gift = g.addItem({ month: cur, name: 'Gift', category: 'Other', amount: 50, due_day: 20 });
assert.strictEqual(gift.due_on, cur + '-20');
g.updateItem(gift.id, { month: feb });
assert.strictEqual(byName(g.getMonth(feb).items, 'Gift').due_on, feb + '-20', 'moving keeps the day');
g.updateItem(gift.id, { due_day: 31 });
assert.strictEqual(byName(g.getMonth(feb).items, 'Gift').due_on, feb + '-28', 'clamped to Feb');
g.updateItem(gift.id, { due_day: '' });
assert.strictEqual(byName(g.getMonth(feb).items, 'Gift').due_on, '', 'blank clears');
assert.strictEqual(byName(g.getForecast(cur, 3)[2].items, 'Rent').due_on, day31(g.monthAdd_(cur, 2)), 'projected rows carry due_on');
console.log('due dates ok');

// Batch tick: one call, all rows, returned month recomputed.
var mb = g.getMonth(cur);
var idsToPay = ['Internet', 'Insurance', 'Streaming'].map(function (n) { return byName(mb.items, n).id; });
var after = g.markPaidBatch(idsToPay, true);
assert.strictEqual(after.changed, 3);
assert.strictEqual(after.totals.paid, mb.totals.paid + 60 + 90 + 12);
assert.strictEqual(after.left, mb.left + 60 + 90 + 12);
var undone = g.markPaidBatch(idsToPay, false);
assert.strictEqual(undone.left, mb.left);
assert.throws(function () { g.markPaidBatch([], true); }, /Nothing selected/);
console.log('batch tick ok');

// Reserve rule: stored in Settings, used by the forecast for months without an explicit reserve.
assert.strictEqual(g.getBootstrap().reserveMonthly, null);
assert.strictEqual(g.setReserveRule(250), 250);
assert.strictEqual(g.getBootstrap().reserveMonthly, 250);
var frr = g.getForecast(cur, 3);
assert.strictEqual(frr[1].reserve, 250, 'rule beats the carry-forward guess');
assert.strictEqual(frr[0].reserve, g.getMonth(cur).reserve, 'current month keeps what was actually set aside');
var plan = g.getPlan();
assert.strictEqual(plan.reserveMonthly, 250);
assert.strictEqual(plan.reserveTotal, g.getMonth(cur).reserveTotal);
assert.ok(plan.templates.length > 5 && plan.currentItems.length > 5);
assert.strictEqual(byName(plan.templates, 'Rent').due_day, 31);
g.setReserveRule('');
assert.strictEqual(g.getBootstrap().reserveMonthly, null);
console.log('reserve rule ok');

// Safe-to-spend history: snapshot written on read, previous months surface in history.
var prevM = g.monthAdd_(cur, -1);
g.setBalance(prevM, 3000);
var hist = g.getMonth(cur).history;
assert.strictEqual(hist.length, 2);
assert.strictEqual(hist[0].month, prevM);
assert.strictEqual(hist[0].left, 3000 - g.getMonth(prevM).totals.pending - g.getMonth(prevM).reserveTotal);
assert.strictEqual(hist[1].month, cur);
assert.strictEqual(hist[1].left, g.getMonth(cur).left);
console.log('history ok');

// Subscriptions: kind + trial. A trial does not charge until it has ended.
g.saveRecurring({ name: 'Netflix', category: 'Other', amount: 56, every_n_months: 1, start_month: cur, due_day: 12, kind: 'subscription' });
var trialEnd = g.monthAdd_(cur, 1) + '-05';
g.saveRecurring({ name: 'Notion', category: 'Other', amount: 32, every_n_months: 1, start_month: cur, due_day: 20, kind: 'subscription', trial_ends: trialEnd });
var recs = g.getRecurring();
assert.strictEqual(byName(recs, 'Netflix').kind, 'subscription');
assert.strictEqual(byName(recs, 'Notion').trial_ends, trialEnd);
var mNow = g.getMonth(cur);
assert.ok(byName(mNow.items, 'Netflix'), 'subscription lands as a bill');
assert.strictEqual(byName(mNow.items, 'Netflix').kind, 'subscription', 'rows carry the template kind');
assert.ok(!byName(mNow.items, 'Notion'), 'no charge during the trial');
var mNext = g.getMonth(g.monthAdd_(cur, 1));
assert.ok(byName(mNext.items, 'Notion'), 'first charge after the trial ends');
var subItem = g.addItem({ month: cur, name: 'Spotify', category: 'Other', amount: 24, due_day: 15, recurring: { every_n_months: 1, kind: 'subscription' } });
assert.strictEqual(byName(g.getRecurring(), 'Spotify').kind, 'subscription');
console.log('subscriptions ok');

// Calendar: three months of rows, projected where not opened.
var cal = g.getCalendar(cur);
assert.strictEqual(cal.month, cur);
var calMonths = {}; cal.items.forEach(function (i) { calMonths[i.month] = true; });
assert.ok(calMonths[cur] && calMonths[g.monthAdd_(cur, 1)], 'current and next month present');
assert.ok(cal.items.every(function (i) { return [g.monthAdd_(cur, -1), cur, g.monthAdd_(cur, 1)].indexOf(i.month) >= 0; }), 'only the three months');
assert.ok(cal.items.some(function (i) { return i.month === cur && i.name === 'Electricity' && i.status === 'paid'; }));
var calFar = g.getCalendar(g.monthAdd_(cur, 4));
assert.ok(calFar.items.some(function (i) { return i.status === 'projected' && i.due_on; }), 'unopened months are projected with due dates');
assert.strictEqual(byName(calFar.items.filter(function (i) { return i.month === g.monthAdd_(cur, 4); }), 'Netflix').kind, 'subscription');
console.log('calendar ok');

// Add a category from the app.
var added = g.addCategory('Health', '#F97316');
assert.ok(added.categories.indexOf('Health') >= 0);
assert.strictEqual(added.categoryColors.Health, '#F97316');
assert.strictEqual(g.getBootstrap().categoryColors.Health, '#F97316');
assert.strictEqual(g.addCategory('Health').categories.filter(function (c) { return c === 'Health'; }).length, 1, 'no duplicates');
assert.throws(function () { g.addCategory('Income'); }, /reserved/);
console.log('add category ok');

// Balance log: every update is kept with its date; Months keeps the latest.
var logBefore = g.__gasShim.book.sheets.Balances.rows.length;
g.setBalance(cur, 4100);
g.setBalance(cur, 3900);
var balRows = g.__gasShim.book.sheets.Balances.rows;
assert.strictEqual(balRows.length, logBefore + 2, 'each update appends a row');
assert.strictEqual(g.getMonth(cur).balance, 3900);
g.setBalance(cur, 9999, cur + '-01');
assert.strictEqual(g.getMonth(cur).balance, 3900, 'an older-dated entry does not override the latest');
var hist2 = g.getHistory();
assert.ok(hist2.points.length >= 3);
for (var hi = 1; hi < hist2.points.length; hi++) assert.ok(hist2.points[hi - 1].date <= hist2.points[hi].date, 'points sorted by date');
assert.strictEqual(hist2.points[hist2.points.length - 1].balance, 3900);
var curMonth = hist2.months.filter(function (x) { return x.month === cur; })[0];
var mm = g.getMonth(cur);
assert.strictEqual(curMonth.planned, mm.totals.pending + mm.totals.paid);
assert.strictEqual(curMonth.paid, mm.totals.paid);
assert.ok(hist2.months.every(function (x) { return x.month <= cur; }), 'no future months');
console.log('balance log ok');

// Custom categories via Settings.
g.setSetting_('categories', 'Home, Utilities, Fun');
assert.strictEqual(g.getBootstrap().categories.join(','), 'Home,Utilities,Fun');
g.addCategory('Health');
assert.strictEqual(g.addItem({ month: cur, name: 'Cinema', category: 'Fun', amount: 20 }).category, 'Fun');
console.log('custom categories ok');

// Older tabs without the newer columns get them appended (never reordered).
var msh = g.__gasShim.book.sheets.Months, ish = g.__gasShim.book.sheets.Items, rsh = g.__gasShim.book.sheets.Recurring;
msh.rows[0] = msh.rows[0].slice(0, 5); ish.rows[0] = ish.rows[0].slice(0, 10); rsh.rows[0] = rsh.rows[0].slice(0, 8);
g.getBootstrap();
assert.strictEqual(msh.rows[0][5], 'reserve'); assert.strictEqual(msh.rows[0][6], 'left_snapshot');
assert.strictEqual(ish.rows[0][10], 'due_on'); assert.strictEqual(rsh.rows[0][8], 'due_day');
assert.strictEqual(rsh.rows[0][9], 'kind'); assert.strictEqual(rsh.rows[0][10], 'trial_ends');
console.log('column migration ok');

// A sheet from before the log existed gets it created and seeded from Months.
delete g.__gasShim.book.sheets.Balances;
g.getBootstrap();
var seeded = g.__gasShim.book.sheets.Balances.rows;
assert.ok(seeded.length >= 2, 'log created with header plus backfilled rows');
assert.strictEqual(seeded[0].join(','), 'date,balance,month,logged_at');
console.log('balance backfill ok');

// Next month's salary lands early: it is recorded for that month only and its bills count now.
var nm = g.monthAdd_(cur, 1), d28 = cur + '-28';
assert.strictEqual(g.getMonth(cur).salaryIn, null, 'no early salary yet');
var usual = g.getForecast(cur, 3)[2].salary;
var sm = g.setBalance(cur, 20000, d28, { amount: 5450, on: d28 });
var nmRow = g.findMonth_(nm);
assert.strictEqual(Number(nmRow.salary), 5450, 'typed amount becomes next month\'s salary');
assert.strictEqual(nmRow.salary_on, d28);
assert.strictEqual(nmRow.expanded, 'yes', 'next month\'s bills are expanded so they can be counted');
assert.ok(sm.salaryIn && sm.salaryIn.month === nm && sm.salaryIn.amount === 5450);
assert.ok(sm.ahead.length > 0, 'next month bills listed');
var aheadSum = Array.prototype.reduce.call(sm.ahead, function (a, i) { return a + i.amount; }, 0);
assert.strictEqual(sm.salaryIn.pending, aheadSum);
assert.strictEqual(sm.left, 20000 - sm.totals.pending - aheadSum - sm.reserveTotal, 'safe to spend covers until next salary');
assert.strictEqual(sm.nextSalary, nm + '-28');
assert.strictEqual(Number(nmRow.balance), 20000, 'next month starts from this balance');
var fs3 = g.getForecast(cur, 3);
assert.strictEqual(fs3[1].salary, 5450);
assert.strictEqual(fs3[1].running, fs3[0].running - fs3[1].expenses - fs3[1].reserve, 'salary already in the balance is not added twice');
assert.strictEqual(fs3[2].salary, usual, 'later months keep the usual salary');
g.setBalance(cur, 19800, cur + '-29');
assert.strictEqual(Number(g.findMonth_(nm).balance), 19800, 'a later update moves next month\'s balance too');
g.setBalance(cur, 1, cur + '-20');
assert.strictEqual(Number(g.findMonth_(nm).balance), 19800, 'an older-dated update does not');
var hsal = g.getHistory();
assert.ok(Array.prototype.some.call(hsal.salaryDays, function (x) { return x.month === nm && x.on === d28 && x.amount === 5450; }));
var lastPer = hsal.periods[hsal.periods.length - 1], curPer = hsal.periods[hsal.periods.length - 2];
assert.strictEqual(lastPer.month, nm); assert.strictEqual(lastPer.start, d28);
assert.strictEqual(curPer.month, cur); assert.strictEqual(curPer.end, d28);
assert.strictEqual(curPer.endBal, 1, 'last balance logged before the salary date');
var hm = hsal.months[hsal.months.length - 1];
assert.strictEqual(hm.fixed + hm.oneoff, hm.planned);
assert.strictEqual(Object.keys(hm.cats).reduce(function (a, k) { return a + hm.cats[k]; }, 0), hm.planned);
g.setSalary(nm, 5450, '');
assert.strictEqual(g.getMonth(cur).salaryIn, null, 'clearing the received date undoes it');
g.setSalary(nm, 5450, d28);
console.log('early salary ok');

// Viewer cannot write, can read.
g.__gasShim.setViewer('someone@else.com');
assert.strictEqual(g.getBootstrap().isOwner, false);
assert.throws(function () { g.markPaid(elec.id, false); }, /View only/);
assert.throws(function () { g.completeSetup({ currency: 'EUR' }); }, /View only/);
assert.throws(function () { g.setBalance(cur, 1); }, /View only/);
assert.ok(g.getHistory().points.length > 0, 'viewer can read history');
assert.ok(g.getMonth(cur).items.length > 0);
console.log('viewer guard ok');

// Dates coming back from the sheet as Date objects are normalised.
g.__gasShim.setViewer('owner@example.com');
msh.rows[1][0] = new Date(2026, 8, 1);
assert.strictEqual(g.getMonth('2026-09').month, '2026-09');
console.log('date normalisation ok');

console.log('\nALL TESTS PASSED');
