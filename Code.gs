/**
 * Money Panel — Google Apps Script backend.
 *
 * The spreadsheet this script is bound to is the database. Four tabs are used:
 *   Items      one row per expense occurrence (pending or paid)
 *   Months     one row per month: salary, typed-in bank balance, amount set aside
 *   Recurring  templates that are expanded into Items the first time a month is opened
 *   Settings   key/value: currency, categories
 *   Balances   one row per bank-balance update (a dated log; Months keeps the latest per month)
 *
 * The tabs are created automatically the first time the owner opens the web app.
 * Any other tabs in the spreadsheet are never touched.
 */

var SHEET_ITEMS = 'Items';
var SHEET_MONTHS = 'Months';
var SHEET_RECURRING = 'Recurring';
var SHEET_SETTINGS = 'Settings';
var SHEET_BALANCES = 'Balances';

// Leave blank to treat the script owner (the account the web app executes as) as the editor.
// Set it to force a specific account, e.g. 'me@gmail.com'.
var OWNER_EMAIL = '';

// Defaults used until the owner changes them in the Settings tab.
var DEFAULT_CATEGORIES = ['Rent', 'Bills', 'School', 'Travel', 'Other', 'Planned'];
var INCOME = 'Income';

// Columns are only ever appended (the sheet is hand-edited data); every later column is optional.
var ITEM_COLS = ['id', 'month', 'name', 'category', 'amount', 'status', 'paid_on', 'source', 'template', 'notes', 'due_on'];
var MONTH_COLS = ['month', 'salary', 'balance', 'balance_updated', 'expanded', 'reserve', 'left_snapshot', 'salary_on'];
var REC_COLS = ['id', 'name', 'category', 'amount', 'every_n_months', 'start_month', 'end_month', 'active', 'due_day', 'kind', 'trial_ends'];
var SETTINGS_COLS = ['key', 'value'];
var BAL_COLS = ['date', 'balance', 'month', 'logged_at'];

// ---------------------------------------------------------------------------
// Web app entry
// ---------------------------------------------------------------------------

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Money Panel')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function getBootstrap() {
  var today = todayStr();
  var owner = isOwner_();
  var ready = !!ss_().getSheetByName(SHEET_ITEMS) && !!ss_().getSheetByName(SHEET_SETTINGS);
  if (!ready && owner) { setupSheets(); ready = true; }
  if (ready) migrateColumns_();
  var currency = ready ? setting_('currency', '') : '';
  return {
    isOwner: owner,
    email: activeEmail_(),
    today: today,
    currentMonth: today.slice(0, 7),
    categories: ready ? categories_() : DEFAULT_CATEGORIES,
    categoryColors: ready ? categoryColors_() : {},
    currency: currency,
    reserveMonthly: ready ? reserveRule_() : null,
    configured: !!currency,
    ready: ready
  };
}

/**
 * First-run setup from the welcome screen: currency, optional salary template and balance.
 * input: {currency, salary?, balance?}
 */
function completeSetup(input) {
  requireOwner_();
  input = input || {};
  var currency = String(input.currency || '').trim().toUpperCase().slice(0, 5);
  if (!currency) throw new Error('Currency is required');
  var month = todayStr().slice(0, 7);
  return withLock_(function () {
    setupSheets();
    setSetting_('currency', currency);
    if (!setting_('categories', '')) setSetting_('categories', DEFAULT_CATEGORIES.join(', '));
    var salary = num_(input.salary);
    if (salary > 0) {
      appendRow_(SHEET_RECURRING, REC_COLS, {
        id: uuid_(), name: 'Salary', category: INCOME, amount: salary,
        every_n_months: 1, start_month: month, end_month: '', active: 'yes'
      });
    }
    var m = ensureMonthRow_(month);
    if (salary > 0) m.salary = salary;
    if (input.balance !== '' && input.balance !== undefined && input.balance !== null) {
      m.balance = num_(input.balance); m.balance_updated = todayStr();
      logBalance_(todayStr(), m.balance, month);
    }
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
    return getBootstrap();
  });
}

// ---------------------------------------------------------------------------
// Setup. Runs automatically on the owner's first visit; safe to re-run.
// ---------------------------------------------------------------------------

function setupSheets() {
  ensureSheet_(SHEET_ITEMS, ITEM_COLS, { month: '@', paid_on: '@', due_on: '@' });
  ensureSheet_(SHEET_MONTHS, MONTH_COLS, { month: '@', balance_updated: '@' });
  ensureSheet_(SHEET_RECURRING, REC_COLS, { start_month: '@', end_month: '@' });
  ensureSheet_(SHEET_SETTINGS, SETTINGS_COLS, {});
  migrateColumns_();
  return 'ok';
}

function migrateColumns_() {
  ensureColumns_(SHEET_ITEMS, ITEM_COLS);
  ensureColumns_(SHEET_MONTHS, MONTH_COLS);
  ensureColumns_(SHEET_RECURRING, REC_COLS);
  if (!ss_().getSheetByName(SHEET_BALANCES)) {
    ensureSheet_(SHEET_BALANCES, BAL_COLS, { date: '@', month: '@', logged_at: '@' });
    // Seed the log with the balances already on record, one per month.
    readRows_(SHEET_MONTHS, MONTH_COLS).forEach(function (m) {
      if (m.balance === '') return;
      var d = m.balance_updated || (m.month + '-01');
      appendRow_(SHEET_BALANCES, BAL_COLS, { date: d, balance: Number(m.balance), month: m.month, logged_at: '' });
    });
  }
}

/** Append one dated balance to the log. */
function logBalance_(date, balance, month) {
  appendRow_(SHEET_BALANCES, BAL_COLS, {
    date: date, balance: balance, month: month,
    logged_at: Utilities.formatDate(new Date(), tz_(), "yyyy-MM-dd'T'HH:mm")
  });
}

/** Add any header columns that are missing (columns are only ever appended at the end). */
function ensureColumns_(name, cols) {
  var sh = sheet_(name);
  var have = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(function (v) { return String(v).trim(); });
  for (var i = 0; i < cols.length; i++) {
    if (have.indexOf(cols[i]) < 0) {
      sh.getRange(1, i + 1).setValue(cols[i]).setFontWeight('bold');
      have[i] = cols[i];
    }
  }
}

function ensureSheet_(name, cols, textCols) {
  var s = ss_();
  var sh = s.getSheetByName(name);
  if (sh) return sh;
  sh = s.insertSheet(name);
  sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
  sh.setFrozenRows(1);
  Object.keys(textCols || {}).forEach(function (c) {
    var idx = cols.indexOf(c);
    if (idx >= 0) sh.getRange(2, idx + 1, sh.getMaxRows() - 1, 1).setNumberFormat(textCols[c]);
  });
  return sh;
}

// ---------------------------------------------------------------------------
// Read APIs
// ---------------------------------------------------------------------------

function getMonth(month) {
  month = normMonth_(month);
  requireReady_();
  var m = ensureMonth_(month);
  var items = joinTemplates_(itemsFor_(month));
  var pending = 0, paid = 0;
  items.forEach(function (it) {
    if (it.status === 'paid') paid += it.amount; else pending += it.amount;
  });
  var balance = m.balance === '' ? null : Number(m.balance);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  var reserveTotal = reserveTotal_(months, month);
  // Next month's salary already in the account (it landed early): its bills, up to the
  // following salary, come off safe-to-spend too, so the number never spends next month's rent.
  var nextM = monthAdd_(month, 1), nrow = null, monthMap = {};
  months.forEach(function (r) { monthMap[r.month] = r; if (r.month === nextM) nrow = r; });
  var salaryIn = null, ahead = [], aheadPending = 0;
  if (nrow && nrow.salary_on) {
    var templates = readRows_(SHEET_RECURRING, REC_COLS);
    ahead = joinTemplates_(monthItems_(nextM, templates, readRows_(SHEET_ITEMS, ITEM_COLS), monthMap))
      .filter(function (it) { return it.status !== 'paid' && it.category !== INCOME; });
    ahead.forEach(function (it) { aheadPending += it.amount; });
    salaryIn = { month: nextM, amount: nrow.salary === '' ? null : Number(nrow.salary), on: nrow.salary_on, pending: aheadPending };
  }
  var nextSalary = salaryIn ? nextSalaryAfter_(salaryIn.on) : (m.salary_on ? nextSalaryAfter_(m.salary_on) : '');
  var left = balance === null ? null : balance - pending - aheadPending - reserveTotal;
  // Remember what safe-to-spend was, so later months can compare against real history.
  if (left !== null && isOwner_() && Number(m.left_snapshot) !== left) {
    m.left_snapshot = left;
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
  }
  var history = [];
  for (var h = 2; h >= 1; h--) {
    var pm = monthAdd_(month, -h), pr = null;
    for (var k = 0; k < months.length; k++) if (months[k].month === pm) pr = months[k];
    if (pr && pr.left_snapshot !== '') history.push({ month: pm, left: Number(pr.left_snapshot) });
  }
  if (left !== null) history.push({ month: month, left: left });
  return {
    month: month,
    today: todayStr(),
    salary: m.salary === '' ? null : Number(m.salary),
    balance: balance,
    balance_updated: m.balance_updated || '',
    reserve: m.reserve === '' ? 0 : Number(m.reserve),
    reserveTotal: reserveTotal,
    reserveMonthly: reserveRule_(),
    items: items,
    totals: { pending: pending, paid: paid },
    salary_on: m.salary_on || '',
    salaryIn: salaryIn,
    ahead: ahead,
    nextSalary: nextSalary,
    left: left,
    history: history,
    isOwner: isOwner_()
  };
}

/** Templates plus everything the Plan screen shows: reserve rule, kept so far, this month's rows. */
function getPlan() {
  requireReady_();
  var cur = todayStr().slice(0, 7);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  return {
    currentMonth: cur,
    today: todayStr(),
    templates: readRows_(SHEET_RECURRING, REC_COLS).map(stripRow_),
    categoryColors: categoryColors_(),
    reserveMonthly: reserveRule_(),
    reserveTotal: reserveTotal_(months, cur),
    currentItems: itemsFor_(cur).map(function (it) {
      return { id: it.id, template: it.template, status: it.status, due_on: it.due_on, name: it.name };
    })
  };
}

function getForecast(fromMonth, count) {
  fromMonth = normMonth_(fromMonth);
  count = Math.max(1, Math.min(24, Number(count) || 6));
  requireReady_();
  var cats = categories_();
  var templates = readRows_(SHEET_RECURRING, REC_COLS);
  var allItems = readRows_(SHEET_ITEMS, ITEM_COLS);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  var monthMap = {};
  months.forEach(function (m) { monthMap[m.month] = m; });

  var out = [];
  var running = null;
  var nextIn = monthMap[monthAdd_(fromMonth, 1)];
  var startRow = monthMap[fromMonth];
  var salaryAlreadyIn = !!(nextIn && nextIn.salary_on && startRow && startRow.balance !== '');   // landed early, so it is inside the balance
  for (var i = 0; i < count; i++) {
    var month = monthAdd_(fromMonth, i);
    var mrow = monthMap[month];
    var items = allItems.filter(function (it) { return it.month === month; });
    var projected = [];
    if (!mrow || mrow.expanded !== 'yes') {
      var have = {};
      items.forEach(function (it) { if (it.template) have[it.template] = true; });
      dueTemplates_(templates, month).forEach(function (t) {
        if (t.category === INCOME || have[t.id]) return;
        projected.push({ name: t.name, category: t.category, amount: t.amount, template: t.id, status: 'projected', due_on: dueOnFor_(t, month) });
      });
    }
    var salary = mrow && mrow.salary !== '' ? Number(mrow.salary) : salaryFromTemplates_(templates, month, months);
    var rule = reserveRule_();
    var reserve = mrow && mrow.reserve !== '' ? Number(mrow.reserve) : (i === 0 ? 0 : (rule !== null ? rule : assumedReserve_(months, month)));
    var byCategory = {};
    cats.forEach(function (c) { byCategory[c] = 0; });
    var expenses = 0, pending = 0, paid = 0;
    items.concat(projected).forEach(function (it) {
      var c = cats.indexOf(it.category) >= 0 ? it.category : cats[cats.length - 1];
      byCategory[c] += it.amount;
      expenses += it.amount;
      if (it.status === 'paid') paid += it.amount; else pending += it.amount;
    });
    var net = salary - expenses - reserve;
    if (i === 0) {
      var bal = mrow && mrow.balance !== '' ? Number(mrow.balance) : null;
      running = bal === null ? net : bal - pending - reserveTotal_(months, month);
    } else {
      running += (i === 1 && salaryAlreadyIn && running !== null) ? net - salary : net;
    }
    out.push({
      month: month, salary: salary, expenses: expenses, pending: pending, paid: paid, reserve: reserve,
      byCategory: byCategory, net: net, running: running,
      expanded: !!(mrow && mrow.expanded === 'yes'),
      items: items.concat(projected).map(function (it) {
        return { id: it.id || '', name: it.name, category: it.category, amount: it.amount, status: it.status, template: it.template || '', due_on: it.due_on || '', source: it.source || '' };
      })
    });
  }
  return out;
}

function getPlanned() {
  requireReady_();
  var cur = todayStr().slice(0, 7);
  return readRows_(SHEET_ITEMS, ITEM_COLS)
    .filter(function (it) { return it.status !== 'paid' && it.source === 'manual' && it.month >= cur; })
    .sort(function (a, b) { return a.month < b.month ? -1 : a.month > b.month ? 1 : a.name.localeCompare(b.name); })
    .map(stripRow_);
}

function getRecurring() {
  requireReady_();
  return readRows_(SHEET_RECURRING, REC_COLS).map(stripRow_);
}

/**
 * Everything the Calendar tab needs for one month: that month's rows plus the neighbouring
 * months' (for the leading and trailing days of the grid). Months not opened yet are projected.
 */
function getCalendar(month) {
  month = normMonth_(month);
  requireReady_();
  var templates = readRows_(SHEET_RECURRING, REC_COLS);
  var allItems = readRows_(SHEET_ITEMS, ITEM_COLS);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  var monthMap = {};
  months.forEach(function (m) { monthMap[m.month] = m; });
  var out = [];
  [-1, 0, 1].forEach(function (d) {
    var mm = monthAdd_(month, d);
    monthItems_(mm, templates, allItems, monthMap).forEach(function (it) { it.month = mm; out.push(it); });
  });
  return { month: month, today: todayStr(), items: joinTemplates_(out), isOwner: isOwner_() };
}

/** Actual rows for a month plus, if the month has not been opened, the templates due in it. */
function monthItems_(month, templates, allItems, monthMap) {
  var mrow = monthMap[month];
  var items = allItems.filter(function (it) { return it.month === month; }).map(stripRow_);
  if (!mrow || mrow.expanded !== 'yes') {
    var have = {};
    items.forEach(function (it) { if (it.template) have[it.template] = true; });
    dueTemplates_(templates, month).forEach(function (t) {
      if (t.category === INCOME || have[t.id]) return;
      items.push({ id: '', name: t.name, category: t.category, amount: t.amount, template: t.id, status: 'projected', due_on: dueOnFor_(t, month), source: 'recurring', paid_on: '' });
    });
  }
  return items;
}

/** Copy kind / cadence from the template onto each row so the client can tag it without another call. */
function joinTemplates_(items) {
  var map = {};
  readRows_(SHEET_RECURRING, REC_COLS).forEach(function (t) { map[t.id] = t; });
  items.forEach(function (it) {
    var t = it.template ? map[it.template] : null;
    it.kind = t ? t.kind : '';
    it.every = t ? Number(t.every_n_months) || 1 : 0;
  });
  return items;
}

// ---------------------------------------------------------------------------
// Write APIs (owner only)
// ---------------------------------------------------------------------------

function addItem(input) {
  requireOwner_();
  requireReady_();
  var month = normMonth_(input.month);
  var amount = num_(input.amount);
  var name = String(input.name || '').trim();
  if (!name) throw new Error('Name is required');
  if (!(amount > 0)) throw new Error('Amount must be greater than zero');
  var cats = categories_();
  var category = cats.indexOf(input.category) >= 0 ? input.category : cats[cats.length - 1];

  return withLock_(function () {
    ensureMonthRow_(month);
    var templateId = '';
    var dueDay = dueDay_(input.due_day);
    if (input.recurring && Number(input.recurring.every_n_months) > 0) {
      templateId = uuid_();
      appendRow_(SHEET_RECURRING, REC_COLS, {
        id: templateId, name: name, category: category, amount: amount,
        every_n_months: Number(input.recurring.every_n_months), start_month: month, end_month: '', active: 'yes',
        due_day: dueDay, kind: input.recurring.kind === 'subscription' ? 'subscription' : '', trial_ends: ''
      });
    }
    var item = {
      id: uuid_(), month: month, name: name, category: category, amount: amount,
      status: 'pending', paid_on: '', source: templateId ? 'recurring' : 'manual',
      template: templateId, notes: String(input.notes || ''),
      due_on: dueDay === '' ? '' : dueOnFor_({ due_day: dueDay }, month)
    };
    appendRow_(SHEET_ITEMS, ITEM_COLS, item);
    if (templateId) materializeTemplate_(findRow_(SHEET_RECURRING, REC_COLS, templateId), month);
    return item;
  });
}

function updateItem(id, patch) {
  requireOwner_();
  return withLock_(function () {
    var row = findRow_(SHEET_ITEMS, ITEM_COLS, id);
    if (!row) throw new Error('Item not found');
    if (patch.name !== undefined) row.name = String(patch.name).trim() || row.name;
    if (patch.category !== undefined && categories_().indexOf(patch.category) >= 0) row.category = patch.category;
    if (patch.amount !== undefined) { var a = num_(patch.amount); if (a > 0) row.amount = a; }
    if (patch.month !== undefined) {
      row.month = normMonth_(patch.month); ensureMonthRow_(row.month);
      if (row.due_on) row.due_on = dueOnFor_({ due_day: Number(row.due_on.slice(8, 10)) }, row.month);
    }
    if (patch.due_day !== undefined) { var dd = dueDay_(patch.due_day); row.due_on = dd === '' ? '' : dueOnFor_({ due_day: dd }, row.month); }
    if (patch.notes !== undefined) row.notes = String(patch.notes);
    writeRow_(SHEET_ITEMS, ITEM_COLS, row);
    return stripRow_(row);
  });
}

function markPaid(id, paid) {
  requireOwner_();
  return withLock_(function () {
    var row = findRow_(SHEET_ITEMS, ITEM_COLS, id);
    if (!row) throw new Error('Item not found');
    row.status = paid ? 'paid' : 'pending';
    row.paid_on = paid ? todayStr() : '';
    writeRow_(SHEET_ITEMS, ITEM_COLS, row);
    return stripRow_(row);
  });
}

/** Tick (or untick) several bills in one lock and one pass. Returns the recomputed month of the first id. */
function markPaidBatch(ids, paid) {
  requireOwner_();
  ids = (ids || []).map(String);
  if (!ids.length) throw new Error('Nothing selected');
  return withLock_(function () {
    var rows = readRows_(SHEET_ITEMS, ITEM_COLS);
    var month = null, n = 0, today = todayStr();
    rows.forEach(function (row) {
      if (ids.indexOf(row.id) < 0) return;
      row.status = paid ? 'paid' : 'pending';
      row.paid_on = paid ? today : '';
      writeRow_(SHEET_ITEMS, ITEM_COLS, row);
      if (!month) month = row.month;
      n++;
    });
    if (!n) throw new Error('Items not found');
    var out = getMonth(month);
    out.changed = n;
    return out;
  });
}

function deleteItem(id) {
  requireOwner_();
  return withLock_(function () {
    var row = findRow_(SHEET_ITEMS, ITEM_COLS, id);
    if (!row) throw new Error('Item not found');
    deleteRow_(SHEET_ITEMS, row._row);
    return stripRow_(row);
  });
}

/**
 * Record the bank balance. Every call is kept in the Balances log; the Months row holds the
 * latest one for that month. `on` (YYYY-MM-DD, optional) records a balance for an earlier date.
 */
/**
 * salary (optional) = {amount, on}: next month's salary landed with this balance. It becomes
 * next month's salary (only that month; later months keep the usual) and its date is kept.
 */
function setBalance(month, balance, on, salary) {
  requireOwner_();
  month = normMonth_(month);
  var date = on ? normDate_(on) : todayStr();
  var val = balance === '' || balance === null ? '' : num_(balance);
  return withLock_(function () {
    var m = ensureMonthRow_(month);
    m.balance = val;
    if (m.balance !== '') {
      logBalance_(date, m.balance, month);
      if (!m.balance_updated || date >= m.balance_updated) m.balance_updated = date;
      else m.balance = latestLoggedFor_(month);   // an older entry never overrides a newer one
    } else {
      m.balance_updated = todayStr();
    }
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
    var nextM = monthAdd_(month, 1);
    if (salary && salary.amount !== '' && salary.amount !== null && salary.amount !== undefined) {
      var t = ensureMonth_(nextM);   // expands next month's bills so they can be counted
      t.salary = num_(salary.amount);
      t.salary_on = salary.on ? normDate_(salary.on) : date;
      writeRow_(SHEET_MONTHS, MONTH_COLS, t);
    }
    // Once next month's salary is in, the account balance is next month's starting point too.
    var nx = findMonth_(nextM);
    if (nx && nx.salary_on && val !== '' && date >= nx.salary_on && (!nx.balance_updated || date >= nx.balance_updated)) {
      nx.balance = val;
      nx.balance_updated = date;
      writeRow_(SHEET_MONTHS, MONTH_COLS, nx);
    }
    return getMonth(month);
  });
}

/** Roughly when the salary after one received on `on` arrives: the same day next month. */
function nextSalaryAfter_(on) {
  var p = on.split('-');
  var mo = monthAdd_(p[0] + '-' + p[1], 1);
  var d = Math.min(Number(p[2]), lastDayOfMonth_(mo));
  return mo + '-' + (d < 10 ? '0' : '') + d;
}

function latestLoggedFor_(month) {
  var best = null;
  readRows_(SHEET_BALANCES, BAL_COLS).forEach(function (r) {
    if (r.month === month && (!best || r.date > best.date || (r.date === best.date && r._row > best._row))) best = r;
  });
  return best ? Number(best.balance) : '';
}

/**
 * History for the Balance / Spending / Left before payday cards.
 *  points      every logged balance, oldest first
 *  salaryDays  months whose salary has a received date
 *  periods     pay periods (salary date to the next salary date; the 1st of the month when no
 *              date is known): first and last balance in it and the bills ticked off in it
 *  months      per month up to the current one: planned, paid, fixed (recurring) vs one-off,
 *              and planned by category
 */
function getHistory() {
  requireReady_();
  var today = todayStr();
  var points = readRows_(SHEET_BALANCES, BAL_COLS)
    .filter(function (r) { return r.date && r.balance !== ''; })
    .map(function (r) { return { date: r.date, balance: Number(r.balance), month: r.month, row: r._row }; })
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row; })
    .map(function (p) { return { date: p.date, balance: p.balance, month: p.month }; });
  var cur = today.slice(0, 7);
  var monthRows = readRows_(SHEET_MONTHS, MONTH_COLS);
  var salaries = {}, salaryOn = {};
  monthRows.forEach(function (m) {
    if (m.salary !== '') salaries[m.month] = Number(m.salary);
    if (m.salary_on) salaryOn[m.month] = m.salary_on;
  });
  var items = readRows_(SHEET_ITEMS, ITEM_COLS).filter(function (it) { return it.category !== INCOME; });

  var byMonth = {};
  items.forEach(function (it) {
    if (it.month > cur) return;
    var b = byMonth[it.month] = byMonth[it.month] || { month: it.month, planned: 0, paid: 0, fixed: 0, oneoff: 0, cats: {} };
    b.planned += it.amount;
    if (it.status === 'paid') b.paid += it.amount;
    if (it.template) b.fixed += it.amount; else b.oneoff += it.amount;
    b.cats[it.category] = (b.cats[it.category] || 0) + it.amount;
  });
  var months = Object.keys(byMonth).sort().map(function (k) { var b = byMonth[k]; b.salary = salaries[k] || 0; return b; });

  function boundary(mo) { return salaryOn[mo] || (mo + '-01'); }
  var lastP = salaryOn[monthAdd_(cur, 1)] ? monthAdd_(cur, 1) : cur;
  var firstP = monthAdd_(cur, -6);
  if (points.length && points[0].date.slice(0, 7) > firstP) firstP = points[0].date.slice(0, 7);
  var periods = [];
  for (var mo = firstP; mo <= lastP; mo = monthAdd_(mo, 1)) {
    var s = boundary(mo), e = boundary(monthAdd_(mo, 1));
    var inP = points.filter(function (p) { return p.date >= s && p.date < e; });
    var paid = 0;
    items.forEach(function (it) {
      if (it.status !== 'paid') return;
      var d = it.paid_on || boundary(it.month);
      if (d >= s && d < e) paid += it.amount;
    });
    periods.push({
      month: mo, start: s, end: e, ended: e <= today, salaryKnown: !!salaryOn[mo], nextKnown: !!salaryOn[monthAdd_(mo, 1)],
      startBal: inP.length ? inP[0].balance : null, startDate: inP.length ? inP[0].date : '',
      endBal: inP.length ? inP[inP.length - 1].balance : null, endDate: inP.length ? inP[inP.length - 1].date : '',
      paid: paid
    });
  }
  var salaryDays = Object.keys(salaryOn).sort().map(function (k) { return { month: k, on: salaryOn[k], amount: salaries[k] || null }; });
  return { points: points, months: months, periods: periods, salaryDays: salaryDays, today: today };
}

function setSalary(month, salary, receivedOn) {
  requireOwner_();
  month = normMonth_(month);
  return withLock_(function () {
    var m = ensureMonthRow_(month);
    m.salary = salary === '' || salary === null ? '' : num_(salary);
    if (receivedOn !== undefined) m.salary_on = receivedOn ? normDate_(receivedOn) : '';
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
    return getMonth(month);
  });
}

/** Amount set aside (added to the reserve) in a month. Negative takes money back out. */
function setReserve(month, amount) {
  requireOwner_();
  month = normMonth_(month);
  return withLock_(function () {
    var m = ensureMonthRow_(month);
    m.reserve = amount === '' || amount === null ? '' : num_(amount);
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
    return getMonth(month);
  });
}

/** The standing monthly set-aside shown on the Plan screen and assumed by the forecast. Blank clears it. */
function setReserveRule(amount) {
  requireOwner_();
  requireReady_();
  return withLock_(function () {
    setSetting_('reserve_monthly', amount === '' || amount === null || amount === undefined ? '' : num_(amount));
    return reserveRule_();
  });
}

/** Add a category (and optionally its colour) to Settings. Returns the new list and colours. */
function addCategory(name, color) {
  requireOwner_();
  requireReady_();
  name = String(name || '').trim().replace(/,/g, '');
  if (!name) throw new Error('Name is required');
  if (name === INCOME) throw new Error('Income is reserved');
  return withLock_(function () {
    var cats = categories_();
    if (cats.indexOf(name) < 0) { cats.push(name); setSetting_('categories', cats.join(', ')); }
    if (color && /^#[0-9a-fA-F]{6}$/.test(String(color))) {
      var colors = categoryColors_();
      colors[name] = String(color);
      setSetting_('category_colors', Object.keys(colors).map(function (k) { return k + ':' + colors[k]; }).join(', '));
    }
    return { categories: cats, categoryColors: categoryColors_() };
  });
}

/**
 * Create or update a recurring template.
 * t: {id?, name, category, amount, every_n_months, start_month, end_month?, active?}
 * opts.applyToPending: also update name/category/amount on pending rows created from this
 *                      template for the current month onward.
 * A newly created template is also added, as pending rows, to any month from max(start, now)
 * onward that has already been opened (expanded); months not yet opened pick it up on open.
 */
function saveRecurring(t, opts) {
  requireOwner_();
  requireReady_();
  opts = opts || {};
  var name = String(t.name || '').trim();
  if (!name) throw new Error('Name is required');
  var amount = num_(t.amount);
  if (!(amount > 0)) throw new Error('Amount must be greater than zero');
  var every = Math.max(1, Math.round(Number(t.every_n_months) || 1));
  var cats = categories_();
  var category = t.category === INCOME || cats.indexOf(t.category) >= 0 ? t.category : cats[0];
  var start = normMonth_(t.start_month);
  var end = t.end_month ? normMonth_(t.end_month) : '';
  var dueDay = dueDay_(t.due_day);
  var kind = t.kind === 'subscription' ? 'subscription' : '';
  var trial = t.trial_ends ? normDate_(t.trial_ends) : '';

  return withLock_(function () {
    var row = t.id ? findRow_(SHEET_RECURRING, REC_COLS, t.id) : null;
    var isNew = !row;
    if (isNew) row = { id: uuid_() };
    row.name = name; row.category = category; row.amount = amount;
    row.every_n_months = every; row.start_month = start; row.end_month = end;
    row.active = t.active === 'no' ? 'no' : 'yes';
    row.due_day = dueDay; row.kind = kind; row.trial_ends = trial;
    if (isNew) appendRow_(SHEET_RECURRING, REC_COLS, row); else writeRow_(SHEET_RECURRING, REC_COLS, row);

    var cur = todayStr().slice(0, 7);
    if (!isNew && opts.applyToPending && category !== INCOME) {
      readRows_(SHEET_ITEMS, ITEM_COLS).forEach(function (it) {
        if (it.template === row.id && it.status !== 'paid' && it.month >= cur) {
          it.name = name; it.category = category; it.amount = amount;
          it.due_on = dueOnFor_(row, it.month);
          writeRow_(SHEET_ITEMS, ITEM_COLS, it);
        }
      });
    }
    if (isNew && category !== INCOME) {
      materializeTemplate_(row, cur > start ? cur : start);
    }
    if (category === INCOME) {
      // Refresh salary on months from start onward that have no typed-in salary override.
      var templates = readRows_(SHEET_RECURRING, REC_COLS);
      var months = readRows_(SHEET_MONTHS, MONTH_COLS);
      months.forEach(function (mm) {
        if (mm.month >= start && mm.month >= cur) {
          mm.salary = salaryFromTemplates_(templates, mm.month, months);
          writeRow_(SHEET_MONTHS, MONTH_COLS, mm);
        }
      });
    }
    return stripRow_(row);
  });
}

/**
 * Stop a template after lastMonth (inclusive). Pending rows already created for later
 * months are removed. Paid rows and rows up to lastMonth are left untouched.
 */
function stopRecurring(id, lastMonth) {
  requireOwner_();
  lastMonth = normMonth_(lastMonth);
  return withLock_(function () {
    var row = findRow_(SHEET_RECURRING, REC_COLS, id);
    if (!row) throw new Error('Template not found');
    row.end_month = lastMonth;
    writeRow_(SHEET_RECURRING, REC_COLS, row);
    var doomed = readRows_(SHEET_ITEMS, ITEM_COLS).filter(function (it) {
      return it.template === id && it.status !== 'paid' && it.month > lastMonth;
    });
    // Delete bottom-up so row numbers stay valid.
    doomed.sort(function (a, b) { return b._row - a._row; }).forEach(function (it) { deleteRow_(SHEET_ITEMS, it._row); });
    return { template: stripRow_(row), removed: doomed.length };
  });
}

// ---------------------------------------------------------------------------
// Month expansion
// ---------------------------------------------------------------------------

/** Make sure a Months row exists, without expanding recurring templates into it. */
function ensureMonthRow_(month) {
  var m = findMonth_(month);
  if (m) return m;
  var templates = readRows_(SHEET_RECURRING, REC_COLS);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  m = { month: month, salary: salaryFromTemplates_(templates, month, months), balance: '', balance_updated: '', expanded: 'no', reserve: '' };
  appendRow_(SHEET_MONTHS, MONTH_COLS, m);
  return findMonth_(month);
}

/** Add pending rows for template t to every already-expanded month >= fromMonth where it is due. */
function materializeTemplate_(t, fromMonth) {
  if (!t || t.category === INCOME) return 0;
  var have = {};
  readRows_(SHEET_ITEMS, ITEM_COLS).forEach(function (it) { if (it.template === t.id) have[it.month] = true; });
  var added = 0;
  readRows_(SHEET_MONTHS, MONTH_COLS).forEach(function (m) {
    if (m.expanded !== 'yes' || m.month < fromMonth || have[m.month]) return;
    if (dueTemplates_([t], m.month).length === 0) return;
    appendRow_(SHEET_ITEMS, ITEM_COLS, {
      id: uuid_(), month: m.month, name: t.name, category: t.category, amount: t.amount,
      status: 'pending', paid_on: '', source: 'recurring', template: t.id, notes: '', due_on: dueOnFor_(t, m.month)
    });
    added++;
  });
  return added;
}

/** Make sure a Months row exists and recurring templates have been expanded into it. */
function ensureMonth_(month) {
  var templates = readRows_(SHEET_RECURRING, REC_COLS);
  var months = readRows_(SHEET_MONTHS, MONTH_COLS);
  var m = null;
  for (var i = 0; i < months.length; i++) if (months[i].month === month) { m = months[i]; break; }
  if (!m) {
    m = { month: month, salary: salaryFromTemplates_(templates, month, months), balance: '', balance_updated: '', expanded: 'no', reserve: '' };
    appendRow_(SHEET_MONTHS, MONTH_COLS, m);
    m = findMonth_(month);
  }
  if (m.expanded !== 'yes') {
    var existing = {};
    itemsFor_(month).forEach(function (it) { if (it.template) existing[it.template] = true; });
    dueTemplates_(templates, month).forEach(function (t) {
      if (t.category === INCOME || existing[t.id]) return;
      appendRow_(SHEET_ITEMS, ITEM_COLS, {
        id: uuid_(), month: month, name: t.name, category: t.category, amount: t.amount,
        status: 'pending', paid_on: '', source: 'recurring', template: t.id, notes: '', due_on: dueOnFor_(t, month)
      });
    });
    if (m.salary === '') m.salary = salaryFromTemplates_(templates, month, months);
    m.expanded = 'yes';
    writeRow_(SHEET_MONTHS, MONTH_COLS, m);
  }
  return m;
}

function dueTemplates_(templates, month) {
  return templates.filter(function (t) {
    if (t.active !== 'yes') return false;
    if (!t.start_month || month < t.start_month) return false;
    if (t.end_month && month > t.end_month) return false;
    var every = Math.max(1, Number(t.every_n_months) || 1);
    if (monthDiff_(t.start_month, month) % every !== 0) return false;
    // A free trial: no charge until the trial has ended.
    if (t.trial_ends) {
      var when = dueOnFor_(t, month) || (month + '-' + lastDayOfMonth_(month));
      if (when <= t.trial_ends) return false;
    }
    return true;
  });
}

/** Sum of everything set aside in months up to and including `month`. */
function reserveTotal_(months, month) {
  var t = 0;
  months.forEach(function (m) { if (m.month <= month && m.reserve !== '') t += Number(m.reserve); });
  return t;
}

/** For a future month with no reserve entered, assume the most recent earlier month's amount. */
function assumedReserve_(months, month) {
  var best = null;
  months.forEach(function (m) { if (m.month < month && m.reserve !== '' && (!best || m.month > best.month)) best = m; });
  return best ? Number(best.reserve) : 0;
}

function salaryFromTemplates_(templates, month, months) {
  var sum = 0, any = false;
  dueTemplates_(templates, month).forEach(function (t) {
    if (t.category === INCOME) { sum += t.amount; any = true; }
  });
  if (any) return sum;
  // Fall back to the most recent earlier month that has a salary.
  var best = null;
  (months || []).forEach(function (m) {
    if (m.month < month && m.salary !== '' && (!best || m.month > best.month)) best = m;
  });
  return best ? Number(best.salary) : 0;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function setting_(key, dflt) {
  if (!ss_().getSheetByName(SHEET_SETTINGS)) return dflt;
  var rows = readRows_(SHEET_SETTINGS, SETTINGS_COLS);
  for (var i = 0; i < rows.length; i++) if (rows[i].key === key) return rows[i].value === '' ? dflt : rows[i].value;
  return dflt;
}

function setSetting_(key, value) {
  var rows = readRows_(SHEET_SETTINGS, SETTINGS_COLS);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].key === key) { rows[i].value = value; writeRow_(SHEET_SETTINGS, SETTINGS_COLS, rows[i]); return; }
  }
  appendRow_(SHEET_SETTINGS, SETTINGS_COLS, { key: key, value: value });
}

/** Standing monthly set-aside from Settings, or null when not set. */
function reserveRule_() {
  var v = setting_('reserve_monthly', '');
  return v === '' ? null : num_(v);
}

/** Optional per-category colours from Settings ("Name:#hex, Name:#hex"). */
function categoryColors_() {
  var out = {};
  String(setting_('category_colors', '') || '').split(',').forEach(function (pair) {
    var i = pair.lastIndexOf(':');
    if (i > 0) { var k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim(); if (k && /^#[0-9a-fA-F]{6}$/.test(v)) out[k] = v; }
  });
  return out;
}

/** Expense categories, in display order. Edit the "categories" row in Settings to change them. */
function categories_() {
  var raw = String(setting_('categories', '') || '');
  var list = raw.split(',').map(function (c) { return c.trim(); }).filter(Boolean);
  return list.length ? list : DEFAULT_CATEGORIES;
}

// ---------------------------------------------------------------------------
// Sheet access helpers
// ---------------------------------------------------------------------------

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Sheet "' + name + '" is missing. Open the web app as the owner once to create it.');
  return sh;
}

function requireReady_() { sheet_(SHEET_ITEMS); sheet_(SHEET_MONTHS); sheet_(SHEET_RECURRING); sheet_(SHEET_SETTINGS); if (!ss_().getSheetByName(SHEET_BALANCES)) migrateColumns_(); }

function readRows_(name, cols) {
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, cols.length).getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    if (row.every(function (v) { return v === '' || v === null; })) continue;
    var obj = { _row: r + 2 };
    for (var c = 0; c < cols.length; c++) obj[cols[c]] = clean_(cols[c], row[c]);
    out.push(obj);
  }
  return out;
}

function clean_(col, v) {
  if (v === null || v === undefined) return '';
  if (col === 'amount' || col === 'salary' || col === 'balance' || col === 'every_n_months' || col === 'reserve') {
    return v === '' ? '' : num_(v);
  }
  if (col === 'month' || col === 'start_month' || col === 'end_month') {
    return v === '' ? '' : normMonth_(v);
  }
  if (col === 'paid_on' || col === 'balance_updated' || col === 'due_on' || col === 'trial_ends' || col === 'salary_on') {
    return v instanceof Date ? fmtDate_(v) : String(v).trim();
  }
  if (col === 'due_day' || col === 'left_snapshot') return v === '' ? '' : num_(v);
  if (col === 'date' || col === 'logged_at') return v instanceof Date ? fmtDate_(v) : String(v).trim();
  return String(v).trim();
}

function appendRow_(name, cols, obj) {
  var sh = sheet_(name);
  sh.appendRow(cols.map(function (c) { return obj[c] === undefined ? '' : obj[c]; }));
  obj._row = sh.getLastRow();
  return obj;
}

function writeRow_(name, cols, obj) {
  sheet_(name).getRange(obj._row, 1, 1, cols.length)
    .setValues([cols.map(function (c) { return obj[c] === undefined ? '' : obj[c]; })]);
}

function deleteRow_(name, rowIndex) { sheet_(name).deleteRow(rowIndex); }

function findRow_(name, cols, id) {
  var rows = readRows_(name, cols);
  for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
  return null;
}

function findMonth_(month) {
  var rows = readRows_(SHEET_MONTHS, MONTH_COLS);
  for (var i = 0; i < rows.length; i++) if (rows[i].month === month) return rows[i];
  return null;
}

function itemsFor_(month) {
  return readRows_(SHEET_ITEMS, ITEM_COLS)
    .filter(function (it) { return it.month === month; })
    .map(stripRow_);
}

function stripRow_(obj) {
  var o = {};
  Object.keys(obj).forEach(function (k) { if (k !== '_row') o[k] = obj[k]; });
  return o;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

function activeEmail_() {
  try { return (Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (e) { return ''; }
}

function isOwner_() {
  var active = activeEmail_();
  var owner = (OWNER_EMAIL || Session.getEffectiveUser().getEmail() || '').toLowerCase();
  return !!active && !!owner && active === owner;
}

function requireOwner_() {
  if (!isOwner_()) throw new Error('View only: this account cannot make changes.');
}

// ---------------------------------------------------------------------------
// Date and number helpers
// ---------------------------------------------------------------------------

function tz_() { return Session.getScriptTimeZone() || 'Etc/UTC'; }

function fmtDate_(d) { return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd'); }

function todayStr() { return fmtDate_(new Date()); }

function normMonth_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM');
  var s = String(v || '').trim();
  var m = s.match(/^(\d{4})-(\d{1,2})/);
  if (!m) throw new Error('Bad month: ' + s);
  var mm = Number(m[2]);
  if (mm < 1 || mm > 12) throw new Error('Bad month: ' + s);
  return m[1] + '-' + (mm < 10 ? '0' : '') + mm;
}

/** YYYY-MM-DD from a string or Date; throws on anything else. */
function normDate_(v) {
  if (v instanceof Date) return fmtDate_(v);
  var m = String(v || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) throw new Error('Bad date: ' + v);
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

/** 1–31 or '' (blank / invalid). */
function dueDay_(v) {
  if (v === '' || v === null || v === undefined) return '';
  var n = Math.round(num_(v));
  return n >= 1 && n <= 31 ? n : '';
}

function lastDayOfMonth_(month) {
  var p = month.split('-');
  return new Date(Number(p[0]), Number(p[1]), 0).getDate();
}

/** YYYY-MM-DD for a template's due day inside a month (clamped to the month's length), or ''. */
function dueOnFor_(t, month) {
  var d = dueDay_(t && t.due_day);
  if (d === '') return '';
  d = Math.min(d, lastDayOfMonth_(month));
  return month + '-' + (d < 10 ? '0' : '') + d;
}

function monthAdd_(month, n) {
  var p = month.split('-');
  var y = Number(p[0]), m = Number(p[1]) - 1 + n;
  y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
  return y + '-' + (m + 1 < 10 ? '0' : '') + (m + 1);
}

function monthDiff_(a, b) {
  var pa = a.split('-'), pb = b.split('-');
  return (Number(pb[0]) - Number(pa[0])) * 12 + (Number(pb[1]) - Number(pa[1]));
}

function num_(v) {
  if (typeof v === 'number') return v;
  var n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? 0 : n;
}

function uuid_() { return Utilities.getUuid(); }
