'use strict';
(() => {
  const $ = s => document.querySelector(s);
  const STATUS = [['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done']];
  const PRI = { high: 0, medium: 1, low: 2 };
  const ROLE = { owner: 'Owner', partner: 'Partner', manager: 'Partner', staff: 'Staff' };
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const state = { recBoard: 'local', board: 'local', clientScope: 'local', me: null, config: {}, users: [], tasks: [], clients: [], categories: [], rules: [], tab: 'tasks', confirm: null, editing: null, clientId: null };

  /* Common Pakistan filing deadlines as starting points. Change the day if a notification moves it. */
  const PRESETS = [
    { label: 'Sales Tax Return (FBR)', title: 'Sales Tax Return', cat: 'Sales Tax', frequency: 'monthly', dueDay: 18 },
    { label: 'Annex H', title: 'Annex H', cat: 'Annex H', frequency: 'monthly', dueDay: 18 },
    { label: 'Withholding Statement', title: 'Withholding Tax Statement', cat: 'Withholding Tax', frequency: 'quarterly', dueDay: 20, months: [1, 4, 7, 10] },
    { label: 'Income Tax Return – Individual/AOP', title: 'Income Tax Return', cat: 'Income Tax', frequency: 'annual', dueDay: 30, dueMonth: 9 },
    { label: 'Income Tax Return – Company', title: 'Income Tax Return', cat: 'Income Tax', frequency: 'annual', dueDay: 31, dueMonth: 12 },
    { label: 'PRA Return', title: 'PRA Sales Tax on Services Return', cat: 'Provincial Sales Tax', frequency: 'monthly', dueDay: 18 },
    { label: 'SRB Return', title: 'SRB Sales Tax on Services Return', cat: 'Provincial Sales Tax', frequency: 'monthly', dueDay: 18 },
  ];
  /* Starting points for international clients. Deadlines differ by country and year end, so check the day and month before saving. */
  const INTL_PRESETS = [
    { label: 'VAT / GST return (quarterly)', title: 'VAT Return', cat: 'Sales Tax', frequency: 'quarterly', dueDay: 7, months: [2, 5, 8, 11] },
    { label: 'VAT / GST return (monthly)', title: 'VAT Return', cat: 'Sales Tax', frequency: 'monthly', dueDay: 7 },
    { label: 'Payroll filing (monthly)', title: 'Payroll Filing', cat: 'Payroll', frequency: 'monthly', dueDay: 19 },
    { label: 'Bookkeeping (monthly)', title: 'Monthly Bookkeeping', cat: 'Bookkeeping', frequency: 'monthly', dueDay: 10 },
    { label: 'Annual accounts', title: 'Annual Accounts', cat: 'SECP / Corporate', frequency: 'annual', dueDay: 30, dueMonth: 9 },
    { label: 'Corporate tax return', title: 'Corporate Tax Return', cat: 'Income Tax', frequency: 'annual', dueDay: 31, dueMonth: 12 },
    { label: 'Annual company filing', title: 'Annual Company Filing', cat: 'SECP / Corporate', frequency: 'annual', dueDay: 30, dueMonth: 6 },
  ];

  /* ---------- utilities ---------- */
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(text, cls, fn) { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; }
  function opt(sel, value, text) { const o = el('option', null, text); o.value = value; sel.append(o); return o; }
  const initials = n => (n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  const today = () => state.config.today && new Date().toDateString() === state.loadedOn ? state.config.today : (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const fmtDate = s => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  const fmtTime = ms => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const money = v => /^\d+(\.\d+)?$/.test(v || '') ? 'Rs ' + Number(v).toLocaleString('en-PK') : (v || '');
  const isLate = t => t.status !== 'done' && t.due && t.due < today();
  // Done date, as a YYYY-MM-DD day in Pakistan time
  const doneDay = t => t.status === 'done' && t.doneAt ? new Date(t.doneAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }) : '';
  const fmtStamp = ms => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Karachi' });
  const userById = id => state.users.find(u => u.id === id);
  const clientById = id => state.clients.find(c => c.id === id);
  const lead = () => state.me && state.me.role !== 'staff';
  let toastT; function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }
  function showErr(id, msg) { const e = $(id); e.textContent = msg || ''; e.hidden = !msg; }
  function tempPassword() { const c = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz'; const a = new Uint32Array(7); crypto.getRandomValues(a); return 'Cbg-' + [...a].map(n => c[n % c.length]).join('') + (a[0] % 90 + 10); }
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); toast(what + ' copied'); } catch { toast('Copy didn\'t work here. Select the text and copy it.'); }
  }

  async function api(method, url, body) {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CBG': '1' }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch { }
    if (res.status === 401 && url !== '/api/login') { state.me = null; show('login'); }
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.status = res.status; throw e; }
    return data;
  }

  /* ---------- auth views ---------- */
  function show(view) { $('#loginView').hidden = view !== 'login'; $('#pwView').hidden = view !== 'password'; $('#appView').hidden = view !== 'app'; $('#portalView').hidden = view !== 'portal'; }
  async function boot() {
    try { const r = await api('GET', '/api/me'); state.me = r.user; state.config = r.config; state.loadedOn = new Date().toDateString(); }
    catch { return bootPortal(); }
    if (state.me.mustChange) return openPassword(true);
    enterApp();
  }
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#loginError'); const b = e.submitter; b.disabled = true;
    try {
      const r = await api('POST', '/api/login', { username: $('#lUser').value.trim(), password: $('#lPass').value });
      $('#loginForm').reset(); if (r.portal) await bootPortal(); else await boot();
    } catch (err) { showErr('#loginError', err.message); }
    finally { b.disabled = false; }
  });
  function openPassword(forced) {
    $('#pwForm').reset(); showErr('#pwError');
    $('#pwTitle').textContent = forced ? 'Choose your password' : 'Change password';
    $('#pwHelp').hidden = !forced; $('#pwCancel').hidden = forced;
    show('password'); $('#pCur').focus();
  }
  $('#pwCancel').onclick = () => show(pv.account ? 'portal' : 'app');
  $('#changePw').onclick = () => openPassword(false);
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#pwError');
    if ($('#pNew').value !== $('#pNew2').value) return showErr('#pwError', 'The two new passwords don\'t match.');
    const b = e.submitter; b.disabled = true;
    try {
      if (pv.account) { await api('POST', '/api/portal/password', { current: $('#pCur').value, next: $('#pNew').value }); pv.account.mustChange = false; toast('Password saved'); return enterPortal(); }
      await api('POST', '/api/me/password', { current: $('#pCur').value, next: $('#pNew').value }); state.me.mustChange = false; toast('Password saved'); enterApp();
    }
    catch (err) { showErr('#pwError', err.message); }
    finally { b.disabled = false; }
  });
  $('#logout').onclick = async () => { try { await api('POST', '/api/logout'); } catch { } state.me = null; show('login'); $('#lUser').focus(); };

  const mgmt = () => state.me && (state.me.role === 'owner' || state.me.role === 'partner');
  const seesAll = () => state.me && (state.me.role === 'owner' || state.me.role === 'partner');
  async function enterApp() {
    pv.account = null; show('app'); const me = state.me;
    $('#meName').textContent = me.name; $('#meRole').textContent = ROLE[me.role] + (me.title && me.title !== ROLE[me.role] ? ' · ' + me.title : '');
    document.querySelectorAll('#tabs [data-role="assign"]').forEach(b => b.hidden = !lead());
    document.querySelectorAll('#tabs [data-role="mgmt"]').forEach(b => b.hidden = !mgmt());
    $('#newTaskBtn').hidden = false; $('#newTaskBtn').textContent = lead() ? '+ Assign task' : '+ Add my task'; $('#fPersonWrap').hidden = !lead(); $('#fPartnerWrap').hidden = !seesAll();
    $('#newClientBtn').hidden = !canAddClient(state.clientScope); $('#cMgrWrap').hidden = !seesAll();
    $('#credsOff').hidden = !!state.config.credsEnabled;
    $('#tasksTitle').textContent = { staff: 'My tasks', manager: 'My team\'s tasks', partner: 'Tasks', owner: 'All tasks' }[me.role];
    state.tasksSubLocal = {
      staff: 'Your tasks. Update the status as you go, or add your own with “Add my task”.',
      manager: 'Tasks for you and the staff who report to you.',
      partner: 'Business tasks for you and your staff, tasks you assigned, and tasks you are involved in as a partner.',
      owner: 'Every business task across the firm. Personal tasks stay private to the person who added them.',
    }[me.role];
    $('#feedSubBiz').textContent = 'Business tasks you add here can be shared with partners.';
    $('#clientsSub').textContent = { owner: 'All clients, their registrations and portal logins.', partner: 'All clients and their portal logins. You can edit the clients you are in charge of.', manager: 'Clients assigned to you and your staff.', staff: 'Clients you work on.' }[me.role];
    $('#peopleSub').textContent = me.role === 'owner' ? 'Partners and the staff who report to each of them.' : 'The staff who report to you.';
    $('#newPersonBtn').textContent = me.role === 'owner' ? '+ Add person' : '+ Add staff member';
    $('#catPanel').hidden = me.role !== 'owner';
    $('#importRulesBtn').hidden = me.role !== 'owner';
    $('#importClientsBtn').hidden = me.role !== 'owner'; $('#exportClientsBtn').hidden = me.role !== 'owner';
    if ((!lead() && ['recurring', 'feed'].includes(state.tab)) || (!mgmt() && ['people', 'portal'].includes(state.tab))) state.tab = 'tasks';
    setTab(state.tab);
    await refresh();
  }
  async function refresh() {
    try {
      const calls = [api('GET', '/api/users'), api('GET', '/api/tasks'), api('GET', '/api/clients'), api('GET', '/api/categories')];
      if (lead()) calls.push(api('GET', '/api/recurring'), api('GET', '/api/personal'));
      if (mgmt()) calls.push(api('GET', '/api/portal-accounts'));
      const [u, t, c, k, r, pl, pa] = await Promise.all(calls);
      state.portalAccounts = pa ? pa.accounts : [];
      state.users = u.users; state.tasks = t.tasks; state.clients = c.clients; state.categories = k.categories; state.rules = r ? r.rules : [];
      state.personal = pl || { categories: [], projects: [] };
      render();
    } catch (err) { if (err.status !== 401) toast(err.message); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.me && !$('#appView').hidden && !document.querySelector('dialog[open]')) refresh(); });
  setInterval(() => { if (state.me && !document.hidden && !$('#appView').hidden && !document.querySelector('dialog[open]')) refresh(); }, 60000);

  function setTab(t) {
    state.tab = t;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    const page = t === 'intl' ? 'clients' : t; // International reuses the Clients page, showing international clients
    if (t === 'clients' || t === 'intl') state.clientScope = t === 'intl' ? 'intl' : 'local';
    for (const p of ['tasks', 'feed', 'clients', 'recurring', 'people', 'portal']) $('#' + p + 'Page').hidden = p !== page;
  }
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) { setTab(b.dataset.tab); render(); } });
  function render() {
    $('#intlTab').hidden = !(mgmt() || state.clients.some(c => c.scope === 'intl'));
    renderFilters(); renderBoards(); renderClients();
    if (lead()) renderRules();
    if (mgmt()) { renderPeople(); renderPortalAdmin(); }
  }
  function renderBoards() { renderTasks(); if (lead()) renderFeed(); renderInbox(); }
  /* New work clients asked for on their portal, waiting to be assigned */
  function renderInbox() {
    const box = $('#reqInbox'); const list = mgmt() ? state.tasks.filter(t => t.clientRequest && !t.clientRequest.triaged && t.canEdit && t.status !== 'done') : [];
    box.hidden = !list.length; if (!list.length) return;
    $('#reqInboxN').textContent = list.length; const host = $('#reqList'); host.replaceChildren();
    for (const t of list.sort((a, b) => a.createdAt - b.createdAt)) {
      const c = el('article', 'req-card');
      const top = el('div', 'req-top'); top.append(el('span', 'chip client', t.clientName || 'Client'), el('small', null, `from ${t.clientRequest.by} · ${fmtStamp(t.createdAt)}`)); c.append(top);
      c.append(el('p', 'req-title', t.title));
      if (t.clientRequest.text) c.append(el('p', 'req-text', t.clientRequest.text));
      if (t.due) c.append(el('p', 'req-due', 'Needed by ' + fmtDate(t.due)));
      if (onHold(t)) c.append(holdBadge(t, true));
      const a = el('div', 'req-acts');
      a.append(btn('Assign to staff', 'primary sm', () => openTask(t, 'triage')));
      if (!onHold(t)) a.append(btn('Hold for client', 'ghost sm', () => openHold(t)));
      const mineNow = t.assigneeIds.includes(state.me.id);
      a.append(btn(mineNow ? 'Keep it myself' : 'Leave with ' + t.assigneeName, 'ghost sm', async () => { if (await patchTask(t, { triage: true }, mineNow ? 'Kept with you. It is on your board now.' : 'Left with ' + t.assigneeName)) renderBoards(); }));
      c.append(a); host.append(c);
    }
  }

  /* ---------- filters ---------- */
  function fillSelect(sel, first, items) {
    const keep = sel.value; sel.replaceChildren(); if (first) opt(sel, '', first);
    for (const [v, t] of items) opt(sel, String(v), t);
    sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
  }
  // The people this user may pick, grouped the same way the server allows assigning
  const AREA_TEXT = { local: 'Local', intl: 'International', both: 'Local + International' };
  const worksOn = (u, scope) => !scope || u.role !== 'staff' || u.workArea === 'both' || u.workArea === scope;
  function addPeopleOptions(sel, forFilter, scope) {
    const me = state.me; const active = state.users.filter(u => u.active && worksOn(u, scope));
    const label = u => u.name + (u.title ? ' · ' + u.title : '');
    if (me.role === 'staff') return;
    opt(sel, me.id, forFilter ? 'My own tasks' : me.name + ' (me)');
    // One group per partner with the staff who report to them; my own team first
    const partners = active.filter(u => u.role === 'partner').sort((x, y) => (y.id === me.id) - (x.id === me.id) || x.name.localeCompare(y.name));
    for (const p of partners) {
      const isMe = p.id === me.id;
      const staff = active.filter(u => u.role === 'staff' && u.managerId === p.id);
      if (isMe && !staff.length) continue;
      const g = el('optgroup'); g.label = isMe ? 'My team' : p.name + '’s team';
      if (forFilter && staff.length) { const o1 = el('option', null, isMe ? 'My whole team' : 'Whole team of ' + p.name); o1.value = 'team:' + p.id; g.append(o1); }
      if (!isMe) { const op = el('option', null, p.name + ' (partner)'); op.value = p.id; g.append(op); }
      for (const s of staff) { const o = el('option', null, label(s)); o.value = s.id; g.append(o); }
      sel.append(g);
    }
    const others = active.filter(u => u.role === 'staff' && !partners.some(p => p.id === u.managerId));
    if (others.length) { const g = el('optgroup'); g.label = 'Other staff'; for (const s of others) { const o = el('option', null, label(s)); o.value = s.id; g.append(o); } sel.append(g); }
  }
  function renderFilters() {
    const sel = $('#fPerson'); const keep = sel.value;
    sel.replaceChildren(); opt(sel, '', 'Everyone I can see'); addPeopleOptions(sel, true);
    sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
    fillSelect($('#fPartner'), 'Any partner', state.users.filter(u => u.role === 'partner' || u.role === 'owner').map(u => [u.id, u.name + (u.role === 'owner' ? ' (owner)' : '')]));
    renderClientFilter();
    fillSelect($('#fCat'), 'All categories', state.categories.map(c => [c.id, c.name]));
    if (seesAll()) fillSelect($('#cMgr'), 'All partners', state.users.filter(u => u.role === 'partner').map(u => [u.id, u.name]));
  }

  /* ---------- tasks ---------- */
  // Local dashboard: tasks with a local client or no client. International dashboard: tasks for international clients.
  const isIntlTask = t => clientById(t.clientId)?.scope === 'intl';
  const myArea = () => state.me.role === 'staff' ? (state.me.workArea || userById(state.me.id)?.workArea || 'local') : 'both';
  const hasIntlBoard = () => myArea() !== 'local' && (mgmt() || state.clients.some(c => c.scope === 'intl'));
  const hasLocalBoard = () => myArea() !== 'intl';
  function filteredTasks() {
    const p = $('#fPerson').value, pt = $('#fPartner').value, ct = $('#fCat').value, pri = $('#fPri').value, q = $('#fText').value.trim().toLowerCase();
    return state.tasks.filter(t => {
      if (t.visibility === 'personal') return false; // personal tasks live only in My feed
      if ((state.board === 'intl') !== isIntlTask(t)) return false;
      if (p.startsWith('team:')) { const mid = Number(p.slice(5)); if (!t.assigneeIds.some(id => id === mid || userById(id)?.managerId === mid)) return false; }
      else if (p && !t.assigneeIds.includes(Number(p))) return false;
      if (pt && !t.partnerIds.includes(Number(pt))) return false;
      if (selClients.size && !selClients.has(t.clientId)) return false;
      if (ct && t.categoryId !== Number(ct)) return false;
      if (pri && t.priority !== pri) return false;
      if (q && !`${t.title} ${t.notes} ${t.progress} ${t.assigneeName} ${t.clientName} ${t.categoryName} ${t.partnerNames.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  /* Task lists: a table with status tabs (default), or the original three columns of cards */
  let viewMode = 'table';
  try { viewMode = localStorage.getItem('cbg-view') || 'table'; } catch { }
  const statusTab = {};
  const STATUS_LABEL = { ...Object.fromEntries(STATUS), open: 'Open', overdue: 'Overdue', hold: 'Waiting for client', all: 'All' };
  // Which tasks a status key covers: the three statuses, plus 'open' (not done), 'overdue' and 'all'
  const inStatus = (t, k) => k === 'all' ? true : k === 'open' ? t.status !== 'done' : k === 'overdue' ? isLate(t) : k === 'hold' ? onHold(t) : t.status === k;
  const onHold = t => t.onHold && t.status !== 'done';
  function sortTasks(list, status) {
    const rank = { todo: 0, doing: 1, done: 2 };
    return list.slice().sort((a, b) =>
      (status === 'all' ? rank[a.status] - rank[b.status] : 0) ||
      (a.status === 'done' && b.status === 'done' ? (b.doneAt || 0) - (a.doneAt || 0) : 0) ||
      (isLate(b) - isLate(a)) || (a.due || '9999').localeCompare(b.due || '9999') || (PRI[a.priority] - PRI[b.priority]));
  }
  function viewToggle() {
    const v = el('div', 'view-toggle'); v.setAttribute('role', 'group'); v.setAttribute('aria-label', 'Layout');
    for (const [k, label] of [['table', 'Table'], ['cards', 'Cards']]) {
      const b = btn(label, viewMode === k ? 'on' : '', () => { viewMode = k; try { localStorage.setItem('cbg-view', k); } catch { } renderBoards(); });
      b.setAttribute('aria-pressed', viewMode === k); v.append(b);
    }
    return v;
  }
  // "Me" for my own part; every assignee is listed when a task is shared
  const whoText = t => t.assigneeIds.map((id, i) => id === state.me.id ? 'Me' : (t.assigneeNames?.[i] || userById(id)?.name || '')).filter(Boolean).join(', ') || t.assigneeName;
  /* Table columns: each can be sorted by clicking its heading and filtered from the box under it */
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const clientOrProject = t => t.visibility === 'personal' ? (t.projectName || '') : (t.clientName || '');
  const DUE_FILTERS = [['', 'Any date'], ['overdue', 'Overdue'], ['today', 'Due today'], ['week', 'Next 7 days'], ['month', 'This month'], ['none', 'No due date']];
  const TCOLS = [
    { key: 'task', label: 'Task', text: t => `${t.title} ${t.notes} ${t.progress}`, sort: t => t.title.toLowerCase() },
    { key: 'client', label: 'Client', text: clientOrProject, sort: t => clientOrProject(t).toLowerCase() || '\uffff' },
    { key: 'category', label: 'Category', text: t => t.categoryName, sort: t => (t.categoryName || '\uffff').toLowerCase() },
    { key: 'who', label: 'Assigned to', text: t => `${whoText(t)} ${t.assigneeName} ${t.createdByName}`, sort: t => whoText(t).toLowerCase() },
    { key: 'partners', label: 'Partners', text: t => t.partnerNames.join(', '), sort: t => (t.partnerNames.join(', ') || '\uffff').toLowerCase() },
    { key: 'priority', label: 'Priority', options: [['', 'Any'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']], match: (t, v) => t.priority === v, sort: t => PRI[t.priority] },
    { key: 'due', label: 'Due', options: DUE_FILTERS, sort: t => t.due || '9999',
      match: (t, v) => { const d = t.due, td = today();
        return v === 'none' ? !d : v === 'overdue' ? isLate(t) : !d ? false : v === 'today' ? d === td : v === 'week' ? d >= td && d <= addDays(td, 7) : d.slice(0, 7) === td.slice(0, 7); } },
    { key: 'done', label: 'Done on', sort: t => doneDay(t) || '0000',
      options: [['', 'Any'], ['today', 'Today'], ['week', 'Last 7 days'], ['month', 'This month'], ['notdone', 'Not done yet']],
      match: (t, v) => { const d = doneDay(t), td = today();
        return v === 'notdone' ? !d : !d ? false : v === 'today' ? d === td : v === 'week' ? d >= addDays(td, -7) && d <= td : d.slice(0, 7) === td.slice(0, 7); } },
    { key: 'status', label: 'Status', options: [['', 'Any'], ...STATUS], match: (t, v) => t.status === v, sort: t => ({ todo: 0, doing: 1, done: 2 })[t.status] },
  ];
  const colState = {}; // per table: { sort: {key, dir}, f: {key: value} }
  const colsFor = id => colState[id] || (colState[id] = { sort: null, f: {} });
  function applyCols(id, tasks) {
    const cs = colsFor(id);
    for (const c of TCOLS) {
      const v = cs.f[c.key]; if (!v) continue;
      if (c.options) tasks = tasks.filter(t => c.match(t, v));
      else { const q = v.trim().toLowerCase(); if (q) tasks = tasks.filter(t => (c.text(t) || '').toLowerCase().includes(q)); }
    }
    return tasks;
  }
  function sortByCol(id, list) {
    const s = colsFor(id).sort; if (!s) return list;
    const c = TCOLS.find(x => x.key === s.key); const m = s.dir === 'asc' ? 1 : -1;
    return list.slice().sort((a, b) => { const x = c.sort(a), y = c.sort(b); return (x < y ? -1 : x > y ? 1 : 0) * m; });
  }
  // Re-render after typing in a filter box, putting the cursor back where it was
  function redrawKeepFocus(host) {
    const a = document.activeElement; const col = a?.dataset?.colf; const pos = a?.selectionStart;
    renderBoards();
    if (!col) return; const n = $('#' + host.id)?.querySelector(`[data-colf="${col}"]`);
    if (n) { n.focus(); if (pos != null && n.setSelectionRange) n.setSelectionRange(pos, pos); }
  }
  /* Recurring tasks are grouped under their category: one summary row per category, click to open it */
  let groupRec = true; try { groupRec = localStorage.getItem('cbg-group-rec') !== '0'; } catch { }
  const grpOpen = new Set(); const grpTab = {};
  const GRP_TABS = [['todo', 'Pending'], ['doing', 'In progress'], ['done', 'Done'], ['all', 'All']];
  function groupToggle() {
    const l = el('label', 'grp-switch'); const i = el('input'); i.type = 'checkbox'; i.checked = groupRec;
    i.onchange = () => { groupRec = i.checked; try { localStorage.setItem('cbg-group-rec', groupRec ? '1' : '0'); } catch { } renderBoards(); };
    l.append(i, document.createTextNode(' Group recurring by category')); return l;
  }
  function groupRows(host, groups, cur, tb) {
    const ncol = TCOLS.length + 1;
    for (const [name, all] of groups) {
      const key = host.id + '|' + name; const open = grpOpen.has(key);
      const n = { todo: 0, doing: 0, done: 0, late: 0, hold: 0 }; for (const t of all) { n[t.status]++; if (isLate(t)) n.late++; if (onHold(t)) n.hold++; }
      const clients = new Set(all.map(t => t.clientId).filter(Boolean)).size;
      const tr = el('tr', 'grp-row' + (open ? ' open' : '')); const td = el('td'); td.colSpan = ncol;
      const head = el('div', 'grp-head');
      const tog = btn('', 'grp-toggle', () => { open ? grpOpen.delete(key) : grpOpen.add(key); renderBoards(); });
      tog.setAttribute('aria-expanded', open); tog.title = (open ? 'Close ' : 'Open ') + name;
      const tx = el('span', 'grp-title'); tx.append(el('b', null, name), el('small', null, `${all.length} recurring task${all.length === 1 ? '' : 's'}${clients ? ` · ${clients} client${clients === 1 ? '' : 's'}` : ''}`));
      tog.append(el('span', 'grp-chev', '▸'), el('span', 'grp-ic', '↻'), tx);
      const pct = all.length ? Math.round(n.done / all.length * 100) : 0;
      const bar = el('span', 'grp-bar'); const fill = el('i'); fill.style.width = pct + '%'; bar.append(fill); bar.title = pct + '% done';
      const chips = el('span', 'grp-chips'); const sel = grpTab[key] || 'all';
      for (const [k, l] of GRP_TABS.slice(0, 3)) {
        const c = btn('', 'grp-chip g-' + k + (open && sel === k ? ' on' : ''), () => { grpTab[key] = sel === k && open ? 'all' : k; grpOpen.add(key); renderBoards(); });
        c.append(el('b', null, String(n[k])), document.createTextNode(' ' + l)); c.disabled = !n[k]; chips.append(c);
      }
      if (n.hold) chips.append(el('span', 'grp-chip g-hold', `${n.hold} waiting for client`));
      if (n.late) chips.append(el('span', 'grp-chip g-late', `${n.late} overdue`));
      head.append(tog, bar, chips); td.append(head); tr.append(td); tb.append(tr);
      if (!open) continue;
      let rows = all.filter(t => sel === 'all' || t.status === sel);
      rows = sortByCol(host.id, sortTasks(rows, sel));
      const cap = 100, more = rows.length - cap; if (more > 0) rows = rows.slice(0, cap);
      for (const t of rows) { const r = taskRow(t); r.classList.add('grp-child'); tb.append(r); }
      const ft = el('tr', 'grp-child grp-foot'); const fd = el('td'); fd.colSpan = ncol;
      if (!rows.length) fd.append(el('span', 'help', 'No ' + GRP_TABS.find(x => x[0] === sel)[1].toLowerCase() + ' tasks in this category. '));
      if (more > 0) fd.append(el('span', 'help', `Showing ${cap} of ${cap + more}. Use the column filters to narrow it down. `));
      if (sel !== 'all') fd.append(btn('Show all ' + all.length, 'link', () => { grpTab[key] = 'all'; renderBoards(); }));
      if (fd.childNodes.length) { ft.append(fd); tb.append(ft); }
    }
  }
  function drawLanes(host, tasks, emptyText) {
    host.className = 'task-host'; host.replaceChildren();
    const cur = statusTab[host.id] || 'all';
    if (viewMode === 'cards') {
      if (!['todo', 'all'].includes(cur)) tasks = tasks.filter(t => inStatus(t, cur));
      const bar = el('div', 'tt-bar'); bar.append(el('span'), viewToggle()); host.append(bar);
      const grid = el('div', 'lanes');
      for (const [key, label] of STATUS) {
        const lane = el('section', 'lane'); lane.dataset.s = key;
        const list = sortTasks(tasks.filter(t => t.status === key), key);
        const h = el('div', 'lane-h'); h.append(el('h3', null, label), el('span', null, String(list.length))); lane.append(h);
        const shown = key === 'done' ? list.slice(0, 40) : list;
        if (!list.length) lane.append(el('div', 'lane-empty', key === 'todo' && emptyText ? emptyText : 'Nothing here'));
        for (const t of shown) lane.append(card(t));
        if (list.length > shown.length) lane.append(el('div', 'lane-empty', `Showing the latest ${shown.length} of ${list.length} done tasks`));
        grid.append(lane);
      }
      host.append(grid); return;
    }
    const cs = colsFor(host.id); const nFilters = Object.values(cs.f).filter(v => v && v.trim()).length;
    tasks = applyCols(host.id, tasks);
    const counts = { todo: 0, doing: 0, done: 0, hold: 0, all: tasks.length };
    for (const t of tasks) { counts[t.status]++; if (onHold(t)) counts.hold++; }
    const bar = el('div', 'tt-bar');
    const tabs = el('div', 'status-tabs'); tabs.setAttribute('role', 'tablist');
    for (const [key, label] of [...STATUS.slice(0, 2), ['hold', 'Waiting for client'], STATUS[2], ['all', 'All']]) {
      if (key === 'hold' && !counts.hold && cur !== 'hold') continue;
      const b = btn(label + ' ', 'st-tab' + (cur === key ? ' on' : '') + (key === 'done' ? ' is-done' : '') + (key === 'hold' ? ' is-hold' : ''), () => { statusTab[host.id] = key; renderBoards(); });
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', cur === key);
      b.append(el('span', 'st-count', String(counts[key]))); tabs.append(b);
    }
    bar.append(tabs);
    if (nFilters || cs.sort) {
      const note = el('span', 'filter-note');
      note.append(document.createTextNode([nFilters ? `${nFilters} column filter${nFilters > 1 ? 's' : ''}` : '', cs.sort ? 'sorted by ' + TCOLS.find(c => c.key === cs.sort.key).label.toLowerCase() : ''].filter(Boolean).join(', ') + ' '));
      note.append(btn('Clear', 'link', () => { colState[host.id] = { sort: null, f: {} }; renderBoards(); })); bar.append(note);
    }
    bar.append(groupToggle(), viewToggle()); host.append(bar);
    if (cur === 'open' || cur === 'overdue' || (cur === 'hold' && !counts.hold)) {
      const note = el('span', 'filter-note'); note.append(document.createTextNode('Showing ' + STATUS_LABEL[cur].toLowerCase() + ' tasks '));
      note.append(btn('Show all', 'link', () => { statusTab[host.id] = 'all'; renderBoards(); })); bar.insertBefore(note, bar.lastChild);
    }
    // Recurring tasks go into category groups; a group shows when any of its tasks fits the chosen status tab
    let groups = [];
    if (groupRec) {
      const m = new Map();
      for (const t of tasks) if (t.recurringId) { const k = t.categoryName || 'Other recurring'; if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
      groups = [...m].filter(([, a]) => a.some(t => inStatus(t, cur))).sort((a, b) => a[0].localeCompare(b[0]));
      tasks = tasks.filter(t => !t.recurringId);
    }
    let list = sortByCol(host.id, sortTasks(tasks.filter(t => inStatus(t, cur)), ['open', 'overdue', 'hold'].includes(cur) ? 'all' : cur));
    const total = list.length;
    if (cur === 'done' || cur === 'all') list = list.slice(0, 200);
    if (!list.length && !groups.length && !nFilters) { host.append(el('div', 'lane-empty', !tasks.length && emptyText ? emptyText : `No ${cur === 'all' ? '' : STATUS_LABEL[cur].toLowerCase() + ' '}tasks here.`)); return; }
    const wrap = el('div', 'table-wrap'); const table = el('table', 'table tasks-table');
    const thead = el('thead'); const hr = el('tr'); const fr = el('tr', 'col-filters');
    const hasProj = host.id !== 'lanes' || tasks.some(t => t.visibility === 'personal');
    for (const c of TCOLS) {
      const th = el('th'); const on = cs.sort?.key === c.key;
      const label = c.key === 'client' && hasProj ? 'Client / Project' : c.label;
      const b = btn(label, 'th-sort' + (on ? ' on' : ''), () => {
        cs.sort = !on ? { key: c.key, dir: 'asc' } : cs.sort.dir === 'asc' ? { key: c.key, dir: 'desc' } : null; renderBoards();
      });
      b.append(el('span', 'sort-ic', on ? (cs.sort.dir === 'asc' ? '▲' : '▼') : '↕'));
      b.title = 'Sort by ' + label.toLowerCase();
      th.setAttribute('aria-sort', on ? (cs.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      th.append(b); hr.append(th);
      const fth = el('th'); let f;
      if (c.options) { f = el('select'); for (const [v, t] of c.options) opt(f, v, t); f.value = cs.f[c.key] || ''; f.onchange = () => { cs.f[c.key] = f.value; redrawKeepFocus(host); }; }
      else {
        f = el('input'); f.type = 'search'; f.placeholder = 'Filter'; f.value = cs.f[c.key] || '';
        let timer; f.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { cs.f[c.key] = f.value; redrawKeepFocus(host); }, 200); };
      }
      f.dataset.colf = c.key; f.className = 'col-filter' + (cs.f[c.key] ? ' on' : ''); f.setAttribute('aria-label', 'Filter ' + label.toLowerCase());
      fth.append(f); fr.append(fth);
    }
    hr.append(el('th')); fr.append(el('th'));
    thead.append(hr, fr); table.append(thead);
    const tb = el('tbody'); groupRows(host, groups, cur, tb);
    if (groups.length && list.length) { const tr = el('tr', 'grp-sep'); const td = el('td', null, 'Other tasks'); td.colSpan = TCOLS.length + 1; tr.append(td); tb.append(tr); }
    for (const t of list) tb.append(taskRow(t));
    if (!list.length && !groups.length) { const tr = el('tr'); const td = el('td', 'lane-empty', 'No tasks match these column filters.'); td.colSpan = TCOLS.length + 1; tr.append(td); tb.append(tr); }
    table.append(tb);
    wrap.append(table); host.append(wrap);
    if (total > list.length) host.append(el('p', 'help', `Showing ${list.length} of ${total}. Use the filters or search to narrow it down.`));
  }
  function taskRow(t) {
    const me = state.me; const mine = t.assigneeIds.includes(me.id); const late = isLate(t);
    const tr = el('tr', late ? 'late-row' : t.status === 'done' ? 'done-row' : '');
    // Task
    const td = el('td', 'tt-task');
    td.append(el('b', null, t.title));
    const tags = el('div', 'tt-tags');
    if (t.visibility === 'personal') tags.append(el('span', 'chip personal', 'Personal'));
    if (t.selfAdded && !mine && t.visibility !== 'personal') tags.append(el('span', 'chip watch', 'Self-added'));
    if (t.clientRequest) { const ch = el('span', 'chip client-req', 'Client request · ' + t.clientRequest.by); if (t.clientRequest.text) ch.title = t.clientRequest.text; tags.append(ch); }
    if (me.role === 'partner' && !mine && t.createdBy !== me.id && t.partnerIds.includes(me.id)) tags.append(el('span', 'chip watch', 'Following'));
    if (t.recurringId) tags.append(el('span', 'repeat', '↻ Recurring'));
    if (tags.children.length) td.append(tags);
    if (t.notes) td.append(el('small', 'tt-notes', t.notes));
    if (t.progress) { const p = el('small', 'tt-progress'); p.append(el('b', null, 'Progress: '), document.createTextNode(t.progress)); td.append(p); }
    if (t.clientNote) { const p = el('small', 'tt-client-note'); p.append(el('b', null, 'Client sees: '), document.createTextNode(t.clientNote)); td.append(p); }
    if (onHold(t)) td.append(holdBadge(t, mine || t.canEdit));
    tr.append(td);
    const ctd = el('td', null, t.visibility === 'personal' ? (t.projectName || '—') : (t.clientName || '—'));
    if (clientById(t.clientId)?.scope === 'intl') { ctd.append(document.createTextNode(' ')); ctd.append(el('span', 'chip intl', 'Intl')); }
    tr.append(ctd);
    tr.append(el('td', null, t.categoryName || '—'));
    const who = el('td'); who.append(document.createTextNode(whoText(t)));
    if (t.createdBy !== me.id && !t.recurringId) who.append(el('small', null, 'From ' + t.createdByName));
    tr.append(who);
    tr.append(el('td', 'tt-partners', t.partnerNames.join(', ') || '—'));
    const pr = el('td'); pr.append(el('span', 'pill p-' + t.priority, t.priority)); tr.append(pr);
    const due = el('td', 'tt-due' + (late ? ' late' : ''), t.due ? fmtDate(t.due) : '—'); if (late) due.append(el('small', null, 'Overdue')); tr.append(due);
    const dn = el('td', 'tt-done', doneDay(t) ? fmtDate(doneDay(t)) : '—');
    if (t.status === 'done' && t.doneByName) dn.append(el('small', null, 'by ' + t.doneByName));
    tr.append(dn);
    // Status: a done task is locked; only the owner or the partner who gave it can move it back, with a reason
    const st = el('td');
    const locked = t.status === 'done' && !t.canReopen;
    if ((mine || t.canEdit) && !locked) {
      const sel = el('select', 'st-select st-' + t.status); sel.id = 'st-' + t.id; sel.setAttribute('aria-label', 'Status of ' + t.title);
      for (const [k, label] of STATUS) opt(sel, k, label);
      sel.value = t.status;
      sel.onchange = () => { if (t.status === 'done') { const to = sel.value; sel.value = 'done'; openReopen(t, to); } else patchTask(t, { status: sel.value }); };
      st.append(sel);
    } else {
      const pill = el('span', 'st-pill st-' + t.status, (locked ? '🔒 ' : '') + STATUS_LABEL[t.status]);
      if (locked) pill.title = 'Done tasks are locked. Only the partner who assigned it or the owner can change the status.';
      st.append(pill);
    }
    if (t.status !== 'done' && t.lastReopen) st.append(reopenNote(t.lastReopen));
    tr.append(st);
    // Actions
    const ac = el('td', 'acts'); const key = 'task:' + t.id;
    if (state.confirm === key) {
      ac.append(el('span', null, 'Delete? '), btn('Delete', 'ghost danger', () => delTask(t)), btn('Keep', 'ghost', () => { state.confirm = null; renderBoards(); }));
    } else {
      if (mine || t.canEdit) ac.append(btn(t.progress || t.clientNote ? 'Note' : 'Add note', 'ghost', () => openNote(t)));
      if ((mine || t.canEdit) && canHold(t) && !onHold(t)) ac.append(btn('Hold for client', 'ghost', () => openHold(t)));
      if (t.clientId && clientById(t.clientId)) ac.append(btn('Logins', 'ghost', () => { state.clientId = t.clientId; setTab(clientById(t.clientId)?.scope === 'intl' ? 'intl' : 'clients'); render(); }));
      if (t.canEdit) ac.append(btn('Edit', 'ghost', () => openTask(t)));
      if (t.canDelete) ac.append(btn('Delete', 'ghost danger', () => { state.confirm = key; renderBoards(); }));
    }
    tr.append(ac);
    return tr;
  }
  function syncBoard() {
    if (!hasIntlBoard() && state.board === 'intl') state.board = 'local';
    if (!hasLocalBoard()) state.board = 'intl';
    $('#boardSwitch').hidden = !(hasIntlBoard() && hasLocalBoard());
    document.querySelectorAll('#boardSwitch button').forEach(b => { const on = b.dataset.board === state.board; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    const intl = state.board === 'intl', role = state.me.role;
    $('#tasksTitle').textContent = intl ? 'International tasks' : hasIntlBoard() ? (role === 'staff' ? 'My local tasks' : 'Local tasks') : ({ staff: 'My tasks', partner: 'Tasks', owner: 'All tasks' }[role] || 'Tasks');
    $('#tasksSub').textContent = intl ? 'Tasks for international clients. Only people with access to a client see its tasks.' : state.tasksSubLocal;
  }
  function renderTasks() {
    syncBoard();
    const tasks = filteredTasks();
    $('#sOpen').textContent = tasks.filter(t => t.status !== 'done').length;
    $('#sDoing').textContent = tasks.filter(t => t.status === 'doing').length;
    $('#sLate').textContent = tasks.filter(isLate).length;
    $('#sDone').textContent = tasks.filter(t => t.status === 'done').length;
    const cur = statusTab.lanes || 'all';
    document.querySelectorAll('#tasksPage .stat').forEach(b => { const on = b.dataset.stat === cur; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    const intl = state.board === 'intl';
    const none = !state.tasks.some(t => t.visibility !== 'personal' && isIntlTask(t) === intl);
    drawLanes($('#lanes'), tasks, none ? (intl ? (lead() ? 'No international tasks yet. Use “Assign task” and choose an international client.' : 'No international tasks for you yet.')
      : (lead() ? 'No tasks yet. Use “Assign task” to give someone work.' : 'No tasks assigned to you yet.')) : null);
  }
  function renderFeed() {
    const ty = $('#feedType').value, q = $('#feedText').value.trim().toLowerCase();
    const mineAll = state.tasks.filter(t => t.assigneeIds.includes(state.me.id));
    const mine = mineAll.filter(t => (!ty || t.visibility === ty) && (!q || `${t.title} ${t.notes} ${t.progress} ${t.clientName} ${t.projectName} ${t.categoryName}`.toLowerCase().includes(q)));
    drawLanes($('#feedLanes'), mine, mineAll.length ? null : 'Nothing here yet. Use “Add my task” to add your first to-do.');
  }
  $('#feedType').addEventListener('change', renderFeed);
  $('#feedText').addEventListener('input', renderFeed);
  function card(t) {
    const me = state.me; const mine = t.assigneeIds.includes(me.id);
    const c = el('article', 'card' + (isLate(t) ? ' overdue' : ''));
    const tags = el('div', 'meta');
    if (t.visibility === 'personal') tags.append(el('span', 'chip personal', 'Personal · only you'));
    if (t.clientName) tags.append(el('span', 'chip client', t.clientName));
    if (t.projectName) tags.append(el('span', 'chip client', 'Project: ' + t.projectName));
    if (t.categoryName) tags.append(el('span', 'chip', t.categoryName));
    if (me.role === 'partner' && !mine && t.createdBy !== me.id && t.partnerIds.includes(me.id)) tags.append(el('span', 'chip watch', 'Following as partner'));
    if (t.selfAdded && !mine && t.visibility !== 'personal') tags.append(el('span', 'chip watch', 'Self-added'));
    if (t.clientRequest) { const ch = el('span', 'chip client-req', 'Client request · ' + t.clientRequest.by); if (t.clientRequest.text) ch.title = t.clientRequest.text; tags.append(ch); }
    if (t.recurringId) tags.append(el('span', 'repeat', '↻ Recurring'));
    if (tags.children.length) c.append(tags);
    c.append(el('p', 'card-t', t.title));
    if (t.notes) c.append(el('p', 'card-n', t.notes));
    if (t.progress) { const p = el('p', 'progress'); p.append(el('b', null, 'Progress'), document.createTextNode(t.progress)); c.append(p); }
    if (t.clientNote) { const p = el('p', 'progress client-note'); p.append(el('b', null, 'Client sees'), document.createTextNode(t.clientNote)); c.append(p); }
    if (t.partnerNames.length) { const p = el('p', 'partners-line'); p.append(document.createTextNode('Partners: '), el('b', null, t.partnerNames.join(', '))); c.append(p); }
    const m = el('div', 'meta');
    m.append(el('span', 'pill p-' + t.priority, t.priority));
    if (lead() || !mine) { const w = el('span', 'who'); w.append(el('span', 'av', initials(t.assigneeName)), document.createTextNode(whoText(t))); m.append(w); }
    if (t.due) m.append(el('span', isLate(t) ? 'late' : '', (isLate(t) ? 'Overdue · ' : 'Due ') + fmtDate(t.due)));
    if (doneDay(t)) m.append(el('span', 'done-on', 'Done ' + fmtDate(doneDay(t)) + (t.doneByName ? ' by ' + t.doneByName : '')));
    if (t.createdBy !== me.id && !t.recurringId) m.append(el('span', null, 'From ' + t.createdByName));
    c.append(m);
    if (t.status !== 'done' && t.lastReopen) c.append(reopenNote(t.lastReopen));
    if (onHold(t)) c.append(holdBadge(t, mine || t.canEdit));
    if (!(mine || t.canEdit)) return c;
    const a = el('div', 'actions'); const key = 'task:' + t.id;
    if (state.confirm === key) {
      const cf = el('div', 'confirm'); cf.append(el('span', null, 'Delete this task?'), btn('Delete', 'ghost danger', () => delTask(t)), btn('Keep', 'ghost', () => { state.confirm = null; renderBoards(); }));
      a.append(cf); c.append(a); return c;
    }
    if (t.status === 'done') { if (t.canReopen) a.append(btn('Change status…', 'ghost', () => openReopen(t, 'todo'))); else a.append(el('span', 'locked-note', '🔒 Done — locked')); }
    else for (const [k] of STATUS) if (k !== t.status) a.append(btn(k === 'done' ? 'Mark done' : k === 'doing' ? 'Start' : 'Back to To do', 'ghost', () => patchTask(t, { status: k })));
    a.append(btn(t.progress ? 'Edit note' : 'Add note', 'ghost', () => openNote(t)));
    if (canHold(t) && !onHold(t)) a.append(btn('Hold for client', 'ghost', () => openHold(t)));
    if (t.clientId && clientById(t.clientId)) a.append(btn('Client logins', 'ghost', () => { state.clientId = t.clientId; setTab(clientById(t.clientId)?.scope === 'intl' ? 'intl' : 'clients'); render(); }));
    if (t.canEdit) a.append(btn('Edit', 'ghost', () => openTask(t)));
    if (t.canDelete) a.append(btn('Delete', 'ghost danger', () => { state.confirm = key; renderBoards(); }));
    c.append(a); return c;
  }
  /* ---------- hold: waiting for the client ---------- */
  const canHold = t => t.visibility !== 'personal' && !!t.clientId && t.status !== 'done';
  function holdBadge(t, canAct) {
    const rq = t.requests || [], left = rq.filter(r => !r.receivedAt), sent = left.filter(r => r.clientSentAt);
    const b = el(canAct ? 'button' : 'div', 'hold-badge'); if (canAct) { b.type = 'button'; b.onclick = () => openHold(t); b.title = 'Open the list of items needed from the client'; }
    const top = el('span', 'hold-top'); top.append(el('span', 'pause-ic'), el('b', null, 'Waiting for client'), document.createTextNode(` · ${left.length} of ${rq.length} pending`));
    b.append(top);
    if (sent.length) b.append(el('span', 'hold-sent', `Client says ${sent.length} sent: please check`));
    const days = t.holdSince ? Math.floor((Date.now() - t.holdSince) / 864e5) : 0;
    b.append(el('span', 'hold-since', t.holdSince ? `On hold since ${fmtDate(new Date(t.holdSince).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }))}${days ? ` (${days} day${days === 1 ? '' : 's'})` : ''}` : ''));
    return b;
  }
  let holdTask = null;
  function holdRow(item) {
    const r = el('div', 'hold-row' + (item.receivedAt ? ' got' : ''));
    if (item.id) {
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!item.receivedAt; cb.title = 'Received'; cb.setAttribute('aria-label', 'Received: ' + item.text);
      cb.onchange = () => markReceived(item, cb.checked, cb); r.append(cb);
    } else r.append(el('span', 'hold-dot'));
    const i = el('input'); i.value = item.text || ''; i.maxLength = 300; i.placeholder = 'e.g. Bank statement for October 2026'; i.dataset.id = item.id || '';
    i.setAttribute('aria-label', 'Item needed from the client'); r.append(i);
    const st = el('small', 'hold-st');
    if (item.receivedAt) st.textContent = 'Received' + (item.receivedByName ? ' by ' + item.receivedByName : '') + ' · ' + fmtStamp(item.receivedAt);
    else if (item.clientSentAt) { st.textContent = 'Client says sent · ' + fmtStamp(item.clientSentAt); st.classList.add('sent'); }
    r.append(st);
    r.append(btn('✕', 'ghost hold-x', () => { r.remove(); if (!$('#holdItems').children.length) $('#holdItems').append(holdRow({})); }));
    r.lastChild.setAttribute('aria-label', 'Remove item');
    return r;
  }
  function openHold(t) {
    holdTask = t; $('#holdForm').reset(); showErr('#holdError');
    $('#holdFor').textContent = `${t.title}${t.clientName ? ' · ' + t.clientName : ''}`;
    const box = $('#holdItems'); box.replaceChildren();
    for (const r of (onHold(t) ? t.requests : [])) box.append(holdRow(r));
    if (!box.children.length) box.append(holdRow({}), holdRow({}));
    $('#holdNote').value = onHold(t) ? t.holdNote : '';
    $('#holdRelease').hidden = !onHold(t); $('#holdSave').textContent = onHold(t) ? 'Save list' : 'Put on hold';
    $('#holdDlg').showModal(); box.querySelector('input:not([type=checkbox])').focus();
  }
  function holdItemsFromForm() { return [...$('#holdItems').querySelectorAll('input:not([type=checkbox])')].map(i => ({ id: i.dataset.id ? Number(i.dataset.id) : null, text: i.value.trim() })).filter(i => i.text); }
  function putTask(task) { state.tasks = state.tasks.map(x => x.id === task.id ? task : x); holdTask = task; renderBoards(); }
  async function markReceived(item, got, cb) {
    try {
      const r = await api('POST', `/api/tasks/${holdTask.id}/requests/${item.id}/received`, { received: got }); putTask(r.task);
      if (r.released) { $('#holdDlg').close(); toast('Everything received. The task is no longer on hold.'); return; }
      const row = cb.closest('.hold-row'); const fresh = r.task.requests.find(x => x.id === item.id); if (fresh) row.replaceWith(holdRow(fresh));
    } catch (err) { cb.checked = !got; showErr('#holdError', err.message); }
  }
  $('#holdAdd').onclick = () => { const r = holdRow({}); $('#holdItems').append(r); r.querySelector('input').focus(); };
  $('#holdItems').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('input:not([type=checkbox])')) { e.preventDefault(); const r = holdRow({}); e.target.closest('.hold-row').after(r); r.querySelector('input').focus(); }
  });
  $('#holdForm').addEventListener('submit', async e => {
    e.preventDefault(); const items = holdItemsFromForm();
    if (!items.length) { showErr('#holdError', 'Add at least one thing needed from the client.'); return; }
    const b = $('#holdSave'); b.disabled = true; showErr('#holdError');
    try {
      const wasOn = onHold(holdTask);
      const r = await api('PUT', `/api/tasks/${holdTask.id}/hold`, { items, note: $('#holdNote').value.trim() }); putTask(r.task); $('#holdDlg').close();
      toast(wasOn ? 'List saved' : 'On hold. The client can see what is pending on their portal.');
    } catch (err) { showErr('#holdError', err.message); }
    finally { b.disabled = false; }
  });
  $('#holdRelease').onclick = async () => {
    try { const r = await api('POST', `/api/tasks/${holdTask.id}/hold/release`); putTask(r.task); $('#holdDlg').close(); toast('Hold ended'); }
    catch (err) { showErr('#holdError', err.message); }
  };
  // A ready-made reminder to paste into WhatsApp or email
  $('#holdCopy').onclick = async () => {
    const t = holdTask; const items = holdItemsFromForm().filter(i => !(t.requests || []).some(r => r.id === i.id && r.receivedAt));
    if (!items.length) { showErr('#holdError', 'Add the items first.'); return; }
    const c = clientById(t.clientId);
    const msg = [`Dear ${c?.contactPerson || c?.name || 'Sir/Madam'},`, '', `For "${t.title}"${c ? ` (${c.name})` : ''}, we need the following from your side:`,
      ...items.map((i, n) => `${n + 1}. ${i.text}`), ...($('#holdNote').value.trim() ? ['', $('#holdNote').value.trim()] : []), '',
      'We will complete the work as soon as these reach us. You can also see this list on your CBG client portal.', '', 'Regards,', state.me.name, 'Corporate Brilliance Global'].join('\n');
    try { await navigator.clipboard.writeText(msg); toast('Reminder copied. Paste it into WhatsApp or email.'); }
    catch { const ta = el('textarea'); ta.value = msg; document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast('Reminder copied'); } catch { showErr('#holdError', 'Could not copy. Select and copy the list yourself.'); } ta.remove(); }
  };
  function reopenNote(r) {
    const n = el('small', 'reopen-note');
    n.append(el('b', null, `Reopened by ${r.byName}`), document.createTextNode(` · ${fmtStamp(r.at)}: ${r.reason}`));
    return n;
  }
  let reopenTask = null;
  function openReopen(t, to) {
    reopenTask = t; $('#reopenForm').reset(); showErr('#reopenError');
    $('#reopenFor').textContent = `“${t.title}” was marked done${doneDay(t) ? ' on ' + fmtDate(doneDay(t)) : ''}${t.doneByName ? ' by ' + t.doneByName : ''}. The reason is shown on the task to everyone on it.`;
    $('#roStatus').value = to === 'doing' ? 'doing' : 'todo';
    $('#reopenDlg').showModal(); $('#roReason').focus();
  }
  $('#reopenForm').addEventListener('submit', async e => {
    e.preventDefault(); const reason = $('#roReason').value.trim();
    if (!reason) { showErr('#reopenError', 'Give a reason for the change.'); return; }
    const b = $('#roSave'); b.disabled = true;
    try {
      const { task } = await api('PATCH', '/api/tasks/' + reopenTask.id, { status: $('#roStatus').value, reason });
      state.tasks = state.tasks.map(x => x.id === task.id ? task : x); $('#reopenDlg').close(); renderBoards(); if (mgmt()) renderPeople();
      toast('Status changed to ' + STATUS_LABEL[task.status]);
    } catch (err) { showErr('#reopenError', err.message); }
    finally { b.disabled = false; }
  });
  async function patchTask(t, patch, msg) {
    try {
      const { task } = await api('PATCH', '/api/tasks/' + t.id, patch);
      state.tasks = state.tasks.map(x => x.id === task.id ? task : x); renderBoards(); if (mgmt()) renderPeople();
      toast(msg || (patch.status === 'done' ? (task.canReopen ? 'Marked done' : 'Marked done. It is now locked') : patch.status === 'doing' ? 'Started' : 'Moved back to To do'));
      return true;
    } catch (err) { toast(err.message); return false; }
  }
  async function delTask(t) {
    state.confirm = null;
    try { await api('DELETE', '/api/tasks/' + t.id); state.tasks = state.tasks.filter(x => x.id !== t.id); render(); toast('Task deleted'); }
    catch (err) { toast(err.message); renderBoards(); }
  }
  document.querySelectorAll('#recBoard button').forEach(b => b.addEventListener('click', () => {
    state.recBoard = b.dataset.board; try { localStorage.setItem('cbg-recboard', state.recBoard); } catch { } renderRules();
  }));
  try { state.recBoard = localStorage.getItem('cbg-recboard') || 'local'; } catch { }
  document.querySelectorAll('#boardSwitch button').forEach(b => b.addEventListener('click', () => {
    if (state.board === b.dataset.board) return;
    state.board = b.dataset.board; try { localStorage.setItem('cbg-board', state.board); } catch { }
    selClients.clear(); statusTab.lanes = 'all'; renderClientFilter(); renderTasks();
  }));
  try { state.board = localStorage.getItem('cbg-board') || 'local'; } catch { }
  // The four boxes filter the list below; clicking the selected one again shows everything
  document.querySelectorAll('#tasksPage .stat').forEach(b => b.addEventListener('click', () => {
    statusTab.lanes = statusTab.lanes === b.dataset.stat ? 'all' : b.dataset.stat; renderTasks();
  }));
  ['#fPerson', '#fPartner', '#fCat', '#fPri'].forEach(s => $(s).addEventListener('change', renderTasks));

  /* Client filter: tick one or more clients */
  const selClients = new Set();
  function updateClientBtn() {
    const n = selClients.size, b = $('#fClientBtn');
    b.textContent = n === 0 ? 'All clients' : n === 1 ? (clientById([...selClients][0])?.name || '1 client') : n + ' clients';
    b.classList.toggle('active', n > 0);
  }
  function renderClientFilter() {
    const active = state.clients.filter(c => c.active && (c.scope === 'intl') === (state.board === 'intl'));
    for (const id of [...selClients]) if (!active.some(c => c.id === id)) selClients.delete(id);
    const q = $('#fClientSearch').value.trim().toLowerCase();
    const list = $('#fClientList'); list.replaceChildren();
    const shown = active.filter(c => !q || `${c.name} ${c.code} ${c.country}`.toLowerCase().includes(q))
      .sort((a, b) => (a.scope === 'intl') - (b.scope === 'intl') || a.name.localeCompare(b.name));
    const hasIntl = false; // each dashboard lists only its own clients
    $('#fClientIntl').hidden = true;
    if (!shown.length) list.append(el('p', 'help', active.length ? 'No clients match.' : 'No clients yet.'));
    let heading = null;
    for (const c of shown) {
      const h = hasIntl ? (c.scope === 'intl' ? 'International' : 'Local') : null;
      if (h && h !== heading) { list.append(el('span', 'msel-group', h)); heading = h; }
      const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.id = 'fc-' + c.id; i.checked = selClients.has(c.id);
      i.onchange = () => { i.checked ? selClients.add(c.id) : selClients.delete(c.id); updateClientBtn(); renderTasks(); };
      l.append(i, document.createTextNode(c.name)); list.append(l);
    }
    updateClientBtn();
  }
  function setClientPop(open) {
    $('#fClientPop').hidden = !open; $('#fClientBtn').setAttribute('aria-expanded', open);
    if (open) { $('#fClientSearch').value = ''; renderClientFilter(); $('#fClientSearch').focus(); }
  }
  $('#fClientBtn').onclick = () => setClientPop($('#fClientPop').hidden);
  $('#fClientSearch').addEventListener('input', renderClientFilter);
  $('#fClientAll').onclick = () => { $('#fClientList').querySelectorAll('input').forEach(i => selClients.add(Number(i.id.slice(3)))); renderClientFilter(); renderTasks(); };
  $('#fClientIntl').onclick = () => { selClients.clear(); state.clients.filter(c => c.active && c.scope === 'intl').forEach(c => selClients.add(c.id)); renderClientFilter(); renderTasks(); };
  $('#fClientClear').onclick = () => { selClients.clear(); renderClientFilter(); renderTasks(); };
  document.addEventListener('mousedown', e => { if (!$('#fClientPop').hidden && !$('#fClientBox').contains(e.target)) setClientPop(false); });
  $('#fClientBox').addEventListener('keydown', e => { if (e.key === 'Escape') { setClientPop(false); $('#fClientBtn').focus(); } });
  $('#fText').addEventListener('input', renderTasks);

  /* shared pickers */
  function fillPeople(sel, scope) {
    const keep = sel.value; sel.replaceChildren(); opt(sel, '', 'Choose a person'); addPeopleOptions(sel, false, scope);
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  }
  function fillClients(sel, includeId, onlyScope) {
    sel.replaceChildren(); opt(sel, '', 'No client (internal)');
    const avail = state.clients.filter(c => (c.active || c.id === includeId) && (!onlyScope || c.scope === onlyScope || c.id === includeId));
    const label = c => c.name + (c.code ? ` (${c.code})` : '');
    const local = avail.filter(c => c.scope !== 'intl'), intl = avail.filter(c => c.scope === 'intl');
    if (intl.length) {
      for (const [list, name] of [[local, 'Local clients'], [intl, 'International clients']]) {
        if (!list.length) continue; const g = el('optgroup'); g.label = name;
        for (const c of list) { const o = el('option', null, label(c)); o.value = c.id; g.append(o); }
        sel.append(g);
      }
    } else for (const c of local) opt(sel, c.id, label(c));
    // create one without leaving the form
    if (canAddClient('local')) opt(sel, '__new', '+ Add new client…');
    if (canAddClient('intl')) opt(sel, '__newintl', '+ Add new international client…');
    sel.dataset.prev = sel.value;
  }
  let afterClientSave = null;
  function addClientFrom(sel, onPicked, scope) {
    sel.value = sel.dataset.prev || '';
    afterClientSave = client => {
      const keepFirst = sel.options[0].textContent;
      fillClients(sel, client.id); sel.options[0].textContent = keepFirst;
      sel.value = String(client.id); sel.dataset.prev = sel.value; onPicked && onPicked();
    };
    openClient(null, scope || 'local');
  }
  // Owner and partners add any client; staff add clients for the kind of work they do
  function canAddClient(scope) { return mgmt() || (state.me.role === 'staff' && myArea() !== (scope === 'intl' ? 'local' : 'intl')); }
  function fillCats(sel, canAdd) {
    sel.replaceChildren(); opt(sel, '', 'No category'); for (const c of state.categories) opt(sel, c.id, c.name);
    if (canAdd && mgmt()) opt(sel, '__new', '+ Add new category…');
    sel.dataset.prev = sel.value;
  }
  // personal categories and projects belong to me alone
  function fillPersonal(sel, kind, keep) {
    sel.replaceChildren(); opt(sel, '', kind === 'projects' ? 'No project' : 'No category');
    for (const c of (state.personal?.[kind] || [])) opt(sel, c.id, c.name);
    opt(sel, '__new', kind === 'projects' ? '+ Add new project…' : '+ Add new category…');
    sel.value = keep != null ? String(keep) : ''; sel.dataset.prev = sel.value;
  }
  /* "+ Add new…" in the task form opens a small box under the fields instead of a pop-up */
  let addTarget = null; // { sel, kind: 'business' | 'categories' | 'projects' }
  const ADD_LABELS = { business: 'New task category', categories: 'New personal category', projects: 'New project name' };
  function openAddNew(sel, kind) {
    sel.value = sel.dataset.prev || ''; addTarget = { sel, kind };
    $('#tAddLabel').textContent = ADD_LABELS[kind]; $('#tAddName').value = ''; $('#tAddNew').hidden = false; $('#tAddName').focus();
  }
  function closeAddNew() { addTarget = null; $('#tAddNew').hidden = true; }
  async function saveAddNew() {
    if (!addTarget) return; const name = $('#tAddName').value.trim();
    if (!name) { showErr('#taskError', 'Type a name first.'); $('#tAddName').focus(); return; }
    const { sel, kind } = addTarget; const b = $('#tAddOk'); b.disabled = true; showErr('#taskError');
    try {
      if (kind === 'business') {
        const { category } = await api('POST', '/api/categories', { name });
        state.categories = [...state.categories, category].sort((x, y) => x.name.localeCompare(y.name));
        const first = sel.options[0].textContent; fillCats(sel, true); sel.options[0].textContent = first;
        sel.value = String(category.id);
      } else {
        const { item } = await api('POST', '/api/personal/' + kind, { name });
        state.personal[kind] = [...state.personal[kind], item].sort((x, y) => x.name.localeCompare(y.name));
        fillPersonal(sel, kind, item.id);
      }
      sel.dataset.prev = sel.value; closeAddNew(); toast(name + ' added'); sel.focus();
    } catch (err) { showErr('#taskError', err.message); }
    finally { b.disabled = false; }
  }
  $('#tAddOk').onclick = saveAddNew;
  $('#tAddCancel').onclick = closeAddNew;
  $('#tAddName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveAddNew(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAddNew(); } });
  $('#tCat').addEventListener('change', e => { const s = e.target; if (s.value === '__new') openAddNew(s, 'business'); else { s.dataset.prev = s.value; if (addTarget?.sel === s) closeAddNew(); } });
  for (const [id, kind] of [['#tPCat', 'categories'], ['#tProject', 'projects']])
    $(id).addEventListener('change', e => { const s = e.target; if (s.value === '__new') openAddNew(s, kind); else { s.dataset.prev = s.value; if (addTarget?.sel === s) closeAddNew(); } });
  function fillPartnerChecks(box, selected) {
    box.replaceChildren();
    // Everyone who can be named as a partner on a task: the owner and all active partners, including me
    const ps = state.users.filter(u => (u.role === 'partner' || u.role === 'owner') && (u.active || selected.includes(u.id)))
      .sort((x, y) => (x.role === 'owner') - (y.role === 'owner') || x.name.localeCompare(y.name));
    if (!ps.some(u => u.role === 'partner')) box.append(el('span', 'help', 'No partners added yet. The owner adds them on the People tab.'));
    for (const p of ps) {
      const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.value = p.id; i.id = box.id + '-' + p.id; i.checked = selected.includes(p.id);
      l.append(i, document.createTextNode(p.name + (p.id === state.me.id ? ' (me)' : p.role === 'owner' ? ' (owner)' : ''))); box.append(l);
    }
  }
  const checkedIds = box => [...box.querySelectorAll('input:checked')].map(i => Number(i.value));
  /* Assign to: tick one or more people. Built from the same grouped list as the dropdowns. */
  const whoBox = (p = 't') => $('#' + p + 'WhoList');
  const getWho = (p = 't') => [...whoBox(p).querySelectorAll('input:checked')].map(i => Number(i.value));
  function updateWhoSummary(p = 't') {
    const ids = getWho(p);
    $('#' + p + 'WhoSel').textContent = ids.length ? 'Selected: ' + ids.map(id => id === state.me.id ? 'Me' : userById(id)?.name).filter(Boolean).join(', ') : 'No one selected yet.';
  }
  function renderWho(scope, selected, p = 't') {
    const box = whoBox(p); box.replaceChildren(); box.dataset.scope = scope || '';
    const tmp = document.createElement('select'); addPeopleOptions(tmp, false, scope);
    const q = $('#' + p + 'WhoSearch').value.trim().toLowerCase();
    const add = o => {
      const id = Number(o.value); if (q && !o.textContent.toLowerCase().includes(q) && !selected.includes(id)) return;
      const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.value = id; i.id = p + 'w-' + id; i.checked = selected.includes(id);
      l.append(i, document.createTextNode(o.textContent)); box.append(l);
    };
    for (const n of [...tmp.children]) {
      if (n.tagName !== 'OPTGROUP') { add(n); continue; }
      const h = el('span', 'who-group', n.label); box.append(h); const before = box.children.length;
      for (const o of [...n.children]) add(o);
      if (box.children.length === before) h.remove();
    }
    if (!box.querySelector('input')) box.append(el('span', 'help', q ? 'No one matches.' : 'No one to assign yet. Add people on the People tab.'));
    updateWhoSummary(p);
  }
  function tickWho(id, p = 't') { const cb = whoBox(p).querySelector('#' + p + 'w-' + id); if (cb) { cb.checked = true; updateWhoSummary(p); } return !!cb; }
  for (const p of ['t', 'r']) {
    whoBox(p).addEventListener('change', () => { updateWhoSummary(p); if (p === 't') syncTaskType(); });
    $('#' + p + 'WhoSearch').addEventListener('input', () => renderWho(whoBox(p).dataset.scope || null, getWho(p), p));
    $('#' + p + 'WhoSearch').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  }

  // When a client is chosen, pre-select a person who works on it ('who' means the task form's tick list)
  function suggestPerson(clientSel, whoSel) {
    clientSel.onchange = () => {
      if (clientSel.value === '__new' || clientSel.value === '__newintl') return addClientFrom(clientSel, () => clientSel.onchange(), clientSel.value === '__newintl' ? 'intl' : 'local');
      clientSel.dataset.prev = clientSel.value;
      const c = clientById(Number(clientSel.value));
      // only list staff whose "Works on" setting covers this kind of client
      const isWho = typeof whoSel === 'string', scope = c ? (c.scope === 'intl' ? 'intl' : 'local') : null;
      if (lead()) { if (isWho) renderWho(scope, getWho(whoSel), whoSel); else fillPeople(whoSel, scope); }
      if (whoSel === 't') syncTaskType();
      if (!c || (isWho ? getWho(whoSel).length : whoSel.value)) return;
      const pool = c.scope === 'intl' ? c.accessIds.filter(id => userById(id)?.role === 'staff') : c.staffIds;
      const pick = pool.find(id => userById(id)?.active) ?? (userById(c.managerId) ? c.managerId : null);
      if (pick == null) return;
      if (isWho) { if (tickWho(pick, whoSel) && whoSel === 't') syncTaskType(); }
      else if ([...whoSel.options].some(o => o.value === String(pick))) whoSel.value = String(pick);
    };
  }

  /* task dialog: 'assign' gives work to someone; 'own' adds to my feed as Business or Personal */
  let taskMode = 'assign';
  function syncTaskType() {
    const own = taskMode === 'own'; const personal = own && $('#tTypePer').checked;
    const staff = state.me.role === 'staff';
    $('#tTypeWrap').hidden = !own || staff;
    // When editing, the owner and partners can always reassign a business task
    const showWho = !personal && !staff && (!own || !!state.editing);
    $('#tWhoWrap').hidden = !showWho;
    $('#tPartnersWrap').hidden = personal || staff;
    // Personal tasks use my own categories and a project instead of the firm's categories and a client
    $('#tBizRow').hidden = personal; $('#tPerRow').hidden = !personal;
    if (addTarget && (addTarget.kind === 'business') === personal) closeAddNew();
    // Category and client are compulsory when assigning, and for anything staff add
    const forOther = showWho && getWho().some(id => id !== state.me.id);
    const req = !personal && (!own || staff || forOther || (state.editing && state.editing.createdBy !== state.me.id));
    $('#tCatReq').hidden = !req; $('#tClientReq').hidden = !req;
    $('#tCat').required = req && !personal; $('#tClient').required = req && !personal;
    $('#tCat').options[0].textContent = req ? 'Choose a category' : 'No category';
    $('#tClient').options[0].textContent = req ? 'Choose a client' : 'No client (internal)';
    const needs = own && !personal && state.me.role === 'manager';
    $('#tPartnersWrap').classList.toggle('required', needs);
    $('#tPartnersHelp').textContent = needs ? 'Business tasks you add for yourself must name at least one partner, who can then follow them.'
      : personal ? '' : 'Partners you tick can see and follow this task.';
  }
  document.querySelectorAll('input[name="tType"]').forEach(r => r.addEventListener('change', syncTaskType));
  function openTask(t, mode) {
    state.editing = t || null;
    const triage = !!t && mode === 'triage'; state.triage = triage;
    taskMode = t ? (!triage && t.assigneeIds.length === 1 && t.assigneeIds[0] === state.me.id && t.createdBy === state.me.id ? 'own' : 'assign') : (mode || 'assign');
    $('#taskForm').reset(); showErr('#taskError');
    closeAddNew(); fillCats($('#tCat'), true);
    fillPersonal($('#tPCat'), 'categories', t?.personalCategoryId); fillPersonal($('#tProject'), 'projects', t?.projectId);
    const boardScope = !t && taskMode === 'assign' && state.tab === 'tasks' ? (state.board === 'intl' ? 'intl' : 'local') : null;
    const taskScope = t && t.clientId ? (clientById(t.clientId)?.scope === 'intl' ? 'intl' : 'local') : boardScope;
    fillClients($('#tClient'), t?.clientId, boardScope);
    $('#tWhoSearch').value = ''; renderWho(taskScope, t ? t.assigneeIds : []);
    suggestPerson($('#tClient'), 't');
    fillPartnerChecks($('#tPartners'), t ? t.partnerIds : []);
    if (t) {
      $('#tTitle').value = t.title; $('#tPri').value = t.priority; $('#tDue').value = t.due; $('#tNotes').value = t.notes;
      $('#tCat').value = t.categoryId ?? ''; $('#tClient').value = t.clientId ?? '';
      $('#tTypePer').checked = t.visibility === 'personal'; $('#tTypeBiz').checked = t.visibility !== 'personal';
    } else if (taskMode === 'assign') {
      const fp = $('#fPerson').value; if (fp && !fp.startsWith('team:')) tickWho(fp);
      if (selClients.size === 1) $('#tClient').value = String([...selClients][0]);
      if ($('#fCat').value) $('#tCat').value = $('#fCat').value;
    }
    $('#taskDlgTitle').textContent = triage ? 'Assign client request' : t ? 'Edit task' : taskMode === 'own' ? 'Add my task' : 'Assign task';
    $('#taskSave').textContent = triage ? 'Assign' : t ? 'Save changes' : taskMode === 'own' ? 'Add task' : 'Assign task';
    // assigning a client's request: the partner can put it on hold for missing documents in the same step
    $('#tHoldWrap').hidden = !triage || onHold(t); $('#tHoldOn').checked = false; $('#tHoldBody').hidden = true;
    if (triage) whoBox().querySelectorAll('input:checked').forEach(i => i.click()); // start empty: the partner picks who does it
    syncTaskType(); $('#tCat').dataset.prev = $('#tCat').value;
    if (taskMode === 'assign' && !whoBox().querySelector('input')) showErr('#taskError', 'Add people on the People tab first.');
    $('#taskDlg').showModal(); $('#tTitle').focus();
  }
  $('#newTaskBtn').onclick = () => openTask(null, lead() ? 'assign' : 'own');
  $('#tHoldOn').onchange = () => { $('#tHoldBody').hidden = !$('#tHoldOn').checked; if ($('#tHoldOn').checked) $('#tHoldItems').focus(); };
  $('#newOwnBtn').onclick = () => openTask(null, 'own');
  $('#taskForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#taskError');
    const own = taskMode === 'own'; const personal = own && $('#tTypePer').checked;
    const body = { title: $('#tTitle').value.trim(), priority: $('#tPri').value, due: $('#tDue').value, notes: $('#tNotes').value.trim(),
      categoryId: $('#tCat').value ? Number($('#tCat').value) : null, clientId: $('#tClient').value ? Number($('#tClient').value) : null };
    if (personal) {
      delete body.categoryId; delete body.clientId;
      body.personalCategoryId = $('#tPCat').value ? Number($('#tPCat').value) : null; body.projectId = $('#tProject').value ? Number($('#tProject').value) : null;
    }
    const pickWho = !$('#tWhoWrap').hidden;
    if (own) { body.visibility = personal ? 'personal' : 'business'; body.assigneeIds = personal ? [state.me.id] : pickWho ? getWho() : [state.me.id]; }
    else body.assigneeIds = getWho();
    if (!personal && state.me.role !== 'staff') body.partnerIds = checkedIds($('#tPartners'));
    if (!body.assigneeIds.length) return showErr('#taskError', 'Tick at least one person under Assign to.');
    if ($('#tCat').required && !body.categoryId) return showErr('#taskError', 'Choose a task category.');
    if ($('#tClient').required && !body.clientId) return showErr('#taskError', 'Choose a client.');
    if (own && !personal && state.me.role === 'manager' && !body.partnerIds.length) return showErr('#taskError', 'Choose at least one partner who can follow this task.');
    const holdItems = state.triage && $('#tHoldOn').checked ? $('#tHoldItems').value.split('\n').map(x => x.trim()).filter(Boolean).map(text => ({ text })) : [];
    if (state.triage && $('#tHoldOn').checked && !holdItems.length) return showErr('#taskError', 'List what is needed from the client, one item per line, or untick “Put on hold”.');
    if (state.triage) body.triage = true;
    const b = $('#taskSave'); b.disabled = true;
    try {
      if (state.editing) {
        let { task } = await api('PATCH', '/api/tasks/' + state.editing.id, body);
        if (holdItems.length) {
          try { task = (await api('PUT', `/api/tasks/${task.id}/hold`, { items: holdItems, note: $('#tHoldNote').value.trim() })).task; }
          catch (err) { state.tasks = state.tasks.map(x => x.id === task.id ? task : x); render(); showErr('#taskError', 'Assigned, but the hold was not saved: ' + err.message); return; }
        }
        state.tasks = state.tasks.map(x => x.id === task.id ? task : x);
        toast(state.triage ? `Assigned to ${task.assigneeName}${holdItems.length ? ' and on hold until the client sends what is needed' : ''}` : 'Task updated');
      }
      else {
        const { task } = await api('POST', '/api/tasks', body); state.tasks.unshift(task);
        toast(personal ? 'Added to your feed. Only you can see it.' : own ? (state.me.role === 'staff' ? 'Task added' : 'Added to your feed') : 'Assigned to ' + task.assigneeName);
      }
      $('#taskDlg').close(); render();
    } catch (err) { showErr('#taskError', err.message); }
    finally { b.disabled = false; }
  });
  let noteTask = null;
  function openNote(t) {
    noteTask = t; $('#noteFor').textContent = t.title; $('#nText').value = t.progress || '';
    const forClient = t.visibility !== 'personal' && !!t.clientId; $('#nClientWrap').hidden = !forClient; $('#nClient').value = t.clientNote || '';
    $('#noteDlg').showModal(); $('#nText').focus();
  }
  $('#noteForm').addEventListener('submit', async e => {
    e.preventDefault(); const patch = { progress: $('#nText').value.trim() };
    if (!$('#nClientWrap').hidden) patch.clientNote = $('#nClient').value.trim();
    if (await patchTask(noteTask, patch, 'Note saved')) $('#noteDlg').close();
  });

  /* ---------- clients ---------- */
  function filteredClients() {
    const q = $('#cSearch').value.trim().toLowerCase(), mgr = $('#cMgr').value, all = $('#cShow').value === 'all';
    return state.clients.filter(c => c.scope === state.clientScope && (all || c.active) && (!mgr || c.managerId === Number(mgr)) &&
      (!q || `${c.name} ${c.code} ${c.ntn} ${c.strn} ${c.cnic} ${c.contactPerson} ${c.country} ${c.taxId}`.toLowerCase().includes(q)));
  }
  function renderClients() {
    const list = $('#clientList'); list.replaceChildren();
    const intl = state.clientScope === 'intl';
    $('#clientsTitle').textContent = intl ? 'International clients' : 'Clients';
    $('#clientsSub').textContent = intl
      ? (state.me.role === 'owner' ? 'Each international client is visible only to you and the partners and staff listed on it.' : 'International clients you have been given access to. Only the people listed on each client can see it.')
      : ({ owner: 'All clients, their registrations and portal logins.', partner: 'All clients and their portal logins. You can edit the clients you are in charge of.', staff: 'All clients and their portal logins. You can add a client and edit the ones you added. Each time you show a password it is recorded.' }[state.me.role] || '');
    $('#newClientBtn').textContent = intl ? '+ Add international client' : '+ Add client'; $('#newClientBtn').hidden = !canAddClient(state.clientScope);
    $('#importClientsBtn').hidden = intl || state.me.role !== 'owner'; $('#exportClientsBtn').hidden = state.me.role !== 'owner';
    $('#cSearch').placeholder = intl ? 'Name, code, country or tax ID' : 'Name, code, NTN or STRN';
    const items = filteredClients();
    const anyInScope = state.clients.some(c => c.scope === state.clientScope);
    if (!items.length) list.append(el('p', 'empty-state', anyInScope ? 'No clients match.' : mgmt() ? `No ${intl ? 'international ' : ''}clients yet. Use “${$('#newClientBtn').textContent.slice(2)}” to create the first one.` : `No ${intl ? 'international ' : ''}clients have been shared with you yet.`));
    if (state.clientId && clientById(state.clientId)?.scope !== state.clientScope) state.clientId = null;
    if (!state.clientId && items.length && matchMedia('(min-width: 861px)').matches) state.clientId = items[0].id;
    for (const c of items) {
      const b = btn('', 'client-item' + (c.id === state.clientId ? ' on' : ''), () => { state.clientId = c.id; renderClients(); if (!matchMedia('(min-width: 861px)').matches) $('#clientDetail').scrollIntoView({ block: 'start' }); });
      b.setAttribute('role', 'listitem');
      b.append(el('b', null, c.name));
      const open = state.tasks.filter(t => t.clientId === c.id && t.status !== 'done').length;
      b.append(el('small', null, (intl ? [c.code, c.country, c.taxId && 'Tax ID ' + c.taxId] : [c.code, c.entityType, c.ntn && 'NTN ' + c.ntn]).filter(Boolean).join(' · ') || ' '));
      const s = el('small', null, `${open} open task${open === 1 ? '' : 's'}` + (c.managerName ? ' · ' + c.managerName : ''));
      b.append(s); if (!c.active) b.append(el('small', 'off', 'Archived'));
      list.append(b);
    }
    renderClientDetail();
  }
  ['#cSearch'].forEach(s => $(s).addEventListener('input', renderClients));
  ['#cMgr', '#cShow'].forEach(s => $(s).addEventListener('change', renderClients));

  const revealed = new Map(); // `${clientId}:${auth}` -> {password,pin,timer}
  function renderClientDetail() {
    const box = $('#clientDetail'); box.replaceChildren();
    const c = clientById(state.clientId);
    if (!c) { box.append(el('p', 'empty-state', 'Select a client to see their details and portal logins.')); return; }
    const head = el('div', 'cd-head'); const h = el('div');
    const intl = c.scope === 'intl';
    h.append(el('h2', null, c.name)); h.append(el('p', 'sub', [c.code, intl ? 'International' : '', c.entityType, c.active ? '' : 'Archived'].filter(Boolean).join(' · ')));
    head.append(h);
    const hb = el('div', 'mini');
    if (lead()) hb.append(btn('Assign task', 'ghost', () => { openTask(null); $('#tClient').value = String(c.id); $('#tClient').onchange(); }));
    if (c.canEdit) hb.append(btn('Edit client', '', () => openClient(c)));
    head.append(hb); box.append(head);

    const dl = el('dl', 'facts');
    const staffNames = c.staffIds.map(id => userById(id)?.name).filter(Boolean);
    const accessNames = c.accessIds.map(id => userById(id)?.name).filter(Boolean);
    const facts = intl
      ? [['Country', c.country], ['Tax / registration no.', c.taxId], ['Contact person', c.contactPerson], ['Phone', c.phone], ['Email', c.email], ['Partner in charge', c.managerName], ['People with access', accessNames.join(', ')]]
      : [['NTN', c.ntn], ['STRN', c.strn], ['CNIC', c.cnic], ['Authorized capital', money(c.authorizedCapital)], ['Paid-up capital', money(c.paidUpCapital)], ['Contact person', c.contactPerson], ['Phone', c.phone], ['Email', c.email], ['Partner in charge', c.managerName], ['Staff', staffNames.join(', ')]];
    for (const [k, v] of facts) {
      if (!v) continue; const d = el('div'); d.append(el('dt', null, k), el('dd', null, v)); dl.append(d);
    }
    if (dl.children.length) box.append(dl);
    if (c.notes) box.append(el('p', 'card-n', c.notes));

    const ph = el('div', 'cd-head'); ph.append(el('h3', null, 'Portal logins'));
    if (intl && c.canEdit) ph.append(btn('+ Add portal login', 'ghost', () => openPortal(c, null, null)));
    box.append(ph);
    const grid = el('div', 'portals');
    const portalNames = intl ? c.logins.map(l => l.authority).sort() : (state.config.authorities || []);
    if (intl && !portalNames.length) grid.append(el('p', 'help', c.canEdit ? 'No portal logins yet. Use “Add portal login” for HMRC, IRS or any other portal.' : 'No portal logins saved.'));
    for (const auth of portalNames) {
      const l = c.logins.find(x => x.authority === auth);
      const p = el('div', 'portal' + (l ? '' : ' empty'));
      const t = el('h4', null, auth); p.append(t);
      if (!l) { p.append(el('span', null, 'Not saved')); if (c.canEdit) { const r = el('div', 'row-btns'); r.append(btn('Add login', 'ghost', () => openPortal(c, auth, null))); p.append(r); } grid.append(p); continue; }
      const key = c.id + ':' + auth; const rv = revealed.get(key);
      const kv1 = el('div', 'kv'); kv1.append(el('span', null, 'User ID'), el('code', null, l.loginId || '—')); p.append(kv1);
      const kv2 = el('div', 'kv'); kv2.append(el('span', null, 'Password'), el('code', null, l.hasPassword ? (rv ? rv.password : '••••••••') : '—')); p.append(kv2);
      if (l.hasPin) { const kv3 = el('div', 'kv'); kv3.append(el('span', null, 'PIN'), el('code', null, rv ? rv.pin : '••••')); p.append(kv3); }
      const r = el('div', 'row-btns');
      if (l.loginId) r.append(btn('Copy ID', 'ghost', () => copy(l.loginId, 'User ID')));
      if (l.hasPassword || l.hasPin) {
        if (rv) { r.append(btn('Copy password', 'ghost', () => copy(rv.password, 'Password')), btn('Hide', 'ghost', () => { clearTimeout(rv.timer); revealed.delete(key); renderClientDetail(); })); }
        else r.append(btn('Show password', 'ghost', () => reveal(c, auth)));
      }
      if (c.canEdit) r.append(btn('Edit', 'ghost', () => openPortal(c, auth, l)));
      p.append(r); p.append(el('small', 'help', 'Updated ' + fmtTime(l.updatedAt)));
      grid.append(p);
    }
    box.append(grid);
    if (!state.config.credsEnabled) box.append(el('p', 'help', 'Passwords can\'t be saved or shown until CRED_KEY is set on the server.'));
    else box.append(el('p', 'help', 'Passwords are stored encrypted. Each time someone shows a password it is recorded, and it hides again after 30 seconds.'));

    const openTasks = state.tasks.filter(t => t.clientId === c.id && t.status !== 'done').sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
    const th = el('div', 'cd-head'); th.append(el('h3', null, `Open tasks (${openTasks.length})`)); box.append(th);
    if (openTasks.length) {
      const ul = el('ul', 'log');
      for (const t of openTasks.slice(0, 12)) { const li = el('li'); li.append(el('b', null, t.title)); li.append(el('span', isLate(t) ? 'late' : '', [t.assigneeName, t.due ? (isLate(t) ? 'overdue ' : 'due ') + fmtDate(t.due) : ''].filter(Boolean).join(' · '))); ul.append(li); }
      box.append(ul);
    } else box.append(el('p', 'help', 'No open tasks for this client.'));

    if (c.canEdit) {
      const lh = el('div', 'cd-head'); lh.append(el('h3', null, 'Password access log'));
      const lb = btn('Show log', 'ghost', async () => {
        try {
          const { log } = await api('GET', `/api/clients/${c.id}/access-log`);
          const ul = el('ul', 'log');
          if (!log.length) ul.append(el('li', null, 'No one has viewed these passwords yet.'));
          for (const r of log) { const li = el('li'); li.append(el('b', null, `${r.name} viewed ${r.authority}`), el('span', null, fmtTime(r.at))); ul.append(li); }
          lb.replaceWith(ul);
        } catch (err) { toast(err.message); }
      });
      box.append(lh, lb);
    }
  }
  async function reveal(c, auth) {
    try {
      const r = await api('POST', `/api/clients/${c.id}/logins/${encodeURIComponent(auth)}/reveal`);
      const key = c.id + ':' + auth;
      const timer = setTimeout(() => { revealed.delete(key); if (state.clientId === c.id) renderClientDetail(); }, 30000);
      revealed.set(key, { password: r.password, pin: r.pin, timer }); renderClientDetail();
    } catch (err) { toast(err.message); }
  }

  /* client dialog */
  let editClient = null;
  function staffChecks(managerId, selected) {
    const box = $('#kStaff'); box.replaceChildren();
    const staff = state.users.filter(u => u.role === 'staff' && u.active && u.workArea !== 'intl' && (state.me.role === 'partner' ? u.managerId === state.me.id : (!managerId || u.managerId === managerId)));
    if (!staff.length) box.append(el('span', 'help', managerId || state.me.role === 'partner' ? 'No staff in this team yet.' : 'Choose a partner to see their staff.'));
    for (const s of staff) { const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.value = s.id; i.checked = selected.includes(s.id); i.id = 'ks-' + s.id; l.append(i, document.createTextNode(s.name)); box.append(l); }
  }
  let clientDlgScope = 'local';
  function accessChecks(selected) {
    const box = $('#kStaff'); box.replaceChildren();
    const people = state.users.filter(u => u.active && (u.role === 'partner' || (u.role === 'staff' && u.workArea !== 'local')))
      .sort((a, b) => (a.role === 'partner' ? 0 : 1) - (b.role === 'partner' ? 0 : 1) || a.name.localeCompare(b.name));
    if (!people.length) box.append(el('span', 'help', 'No partners or staff yet.'));
    for (const u of people) { const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.value = u.id; i.checked = selected.includes(u.id); i.id = 'ks-' + u.id; l.append(i, document.createTextNode(u.name + (u.role === 'partner' ? ' (partner)' : ''))); box.append(l); }
  }
  function openClient(c, scope) {
    editClient = c || null; $('#clientForm').reset(); showErr('#clientError');
    clientDlgScope = c ? c.scope : (scope || state.clientScope);
    const intl = clientDlgScope === 'intl';
    for (const id of ['#kNtnWrap', '#kStrnWrap', '#kCnicWrap']) $(id).hidden = intl;
    for (const id of ['#kCountryWrap', '#kTaxIdWrap']) $(id).hidden = !intl;
    for (const id of ['#kAuthWrap', '#kPaidWrap']) $(id).hidden = intl;
    $('#kStaffLbl').textContent = intl ? 'People who can see this client' : 'Staff working on this client';
    const type = $('#kType'); type.replaceChildren(); for (const t of state.config.entityTypes || []) opt(type, t, t);
    const owner = state.me.role === 'owner';
    $('#kStaff').closest('.field').hidden = state.me.role === 'staff'; // staff are put on the clients they add automatically
    $('#kMgrWrap').hidden = !owner; $('#kMgrWrap').parentElement.hidden = !owner && state.me.role === 'staff'; $('#kActiveWrap').hidden = !owner || !c;
    const mgr = $('#kMgr'); mgr.replaceChildren(); opt(mgr, '', 'No partner yet');
    for (const m of state.users.filter(u => u.role === 'partner' && (u.active || u.id === c?.managerId))) opt(mgr, m.id, m.name);
    if (c) {
      $('#kName').value = c.name; $('#kCode').value = c.code; type.value = c.entityType; $('#kNtn').value = c.ntn; $('#kStrn').value = c.strn; $('#kCnic').value = c.cnic;
      $('#kContact').value = c.contactPerson; $('#kPhone').value = c.phone; $('#kEmail').value = c.email; $('#kNotes').value = c.notes; mgr.value = c.managerId ?? ''; $('#kActive').checked = c.active;
      $('#kCountry').value = c.country; $('#kTaxId').value = c.taxId; $('#kAuth').value = c.authorizedCapital; $('#kPaid').value = c.paidUpCapital;
    } else type.value = 'Company';
    if (intl) { accessChecks(c ? c.accessIds : (state.me.role === 'partner' ? [state.me.id] : [])); mgr.onchange = null; }
    else {
      staffChecks(Number(mgr.value) || null, c ? c.staffIds : []);
      mgr.onchange = () => staffChecks(Number(mgr.value) || null, [...document.querySelectorAll('#kStaff input:checked')].map(i => Number(i.value)));
    }
    $('#clientDlgTitle').textContent = (c ? 'Edit ' : 'Add ') + (intl ? 'international client' : 'client');
    $('#clientDlg').showModal(); $('#kName').focus();
  }
  $('#newClientBtn').onclick = () => openClient(null, state.clientScope);
  $('#clientForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#clientError');
    const body = { name: $('#kName').value.trim(), code: $('#kCode').value.trim(), entityType: $('#kType').value, ntn: $('#kNtn').value.trim(), strn: $('#kStrn').value.trim(),
      cnic: $('#kCnic').value.trim(), contactPerson: $('#kContact').value.trim(), phone: $('#kPhone').value.trim(), email: $('#kEmail').value.trim(), notes: $('#kNotes').value.trim(),
      country: $('#kCountry').value.trim(), taxId: $('#kTaxId').value.trim(), authorizedCapital: $('#kAuth').value.trim(), paidUpCapital: $('#kPaid').value.trim() };
    const picked = [...document.querySelectorAll('#kStaff input:checked')].map(i => Number(i.value));
    if (clientDlgScope === 'intl') body.accessIds = picked; else body.staffIds = picked;
    if (!editClient) body.scope = clientDlgScope;
    if (state.me.role === 'owner') { body.managerId = $('#kMgr').value ? Number($('#kMgr').value) : null; if (editClient) body.active = $('#kActive').checked; }
    const b = $('#clientSave'); b.disabled = true;
    try {
      const { client } = editClient ? await api('PATCH', '/api/clients/' + editClient.id, body) : await api('POST', '/api/clients', body);
      state.clients = editClient ? state.clients.map(x => x.id === client.id ? client : x) : [...state.clients, client].sort((a, b) => a.name.localeCompare(b.name));
      state.clientId = client.id; const cb = afterClientSave; afterClientSave = null;
      $('#clientDlg').close(); render(); if (cb) cb(client); toast(editClient ? 'Client updated' : client.name + ' added');
    } catch (err) { showErr('#clientError', err.message); }
    finally { b.disabled = false; }
  });

  /* portal login dialog */
  let portalCtx = null;
  function openPortal(c, auth, l) {
    portalCtx = { c, auth }; $('#portalForm').reset(); showErr('#portalError');
    // International clients name their own portals; the name is chosen when the login is first added
    $('#pgNameWrap').hidden = c.scope !== 'intl' || !!auth; $('#pgName').required = c.scope === 'intl' && !auth;
    $('#portalTitle').textContent = auth ? auth + ' login' : 'Add portal login'; $('#portalFor').textContent = c.name;
    $('#pgId').value = l?.loginId || ''; $('#portalHint').hidden = !l; $('#pgClear').closest('label').hidden = !l || !c.canDeleteLogins; $('#pgDelete').hidden = !l || !c.canDeleteLogins;
    $('#pgPass').placeholder = l?.hasPassword ? 'Saved — type to replace' : ''; $('#pgPin').placeholder = l?.hasPin ? 'Saved — type to replace' : '';
    $('#loginDlg').showModal(); (auth ? $('#pgId') : $('#pgName')).focus();
  }
  $('#portalForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#portalError');
    const clear = $('#pgClear').checked;
    const body = { loginId: $('#pgId').value.trim(), password: clear ? '' : ($('#pgPass').value || null), pin: clear ? '' : ($('#pgPin').value || null) };
    const wasNew = !portalCtx.auth;
    if (wasNew) {
      portalCtx.auth = $('#pgName').value.trim();
      if (!portalCtx.auth) return showErr('#portalError', 'Enter the portal name.');
      if (portalCtx.c.logins.some(l => l.authority.toLowerCase() === portalCtx.auth.toLowerCase())) { const n = portalCtx.auth; portalCtx.auth = null; return showErr('#portalError', `A ${n} login is already saved. Use Edit on it instead.`); }
    }
    try {
      const { client } = await api('PUT', `/api/clients/${portalCtx.c.id}/logins/${encodeURIComponent(portalCtx.auth)}`, body);
      const old = revealed.get(portalCtx.c.id + ':' + portalCtx.auth); if (old) { clearTimeout(old.timer); revealed.delete(portalCtx.c.id + ':' + portalCtx.auth); }
      state.clients = state.clients.map(x => x.id === client.id ? client : x); $('#loginDlg').close(); renderClientDetail(); toast(portalCtx.auth + ' login saved');
    } catch (err) { if (wasNew) portalCtx.auth = null; showErr('#portalError', err.message); }
  });
  $('#pgDelete').onclick = async () => {
    if ($('#pgDelete').dataset.armed !== '1') { $('#pgDelete').dataset.armed = '1'; $('#pgDelete').textContent = 'Click again to delete'; setTimeout(() => { $('#pgDelete').dataset.armed = ''; $('#pgDelete').textContent = 'Delete login'; }, 4000); return; }
    try {
      const { client } = await api('DELETE', `/api/clients/${portalCtx.c.id}/logins/${encodeURIComponent(portalCtx.auth)}`);
      state.clients = state.clients.map(x => x.id === client.id ? client : x); $('#loginDlg').close(); renderClientDetail(); toast(portalCtx.auth + ' login deleted');
    } catch (err) { showErr('#portalError', err.message); }
    finally { $('#pgDelete').dataset.armed = ''; $('#pgDelete').textContent = 'Delete login'; }
  };

  /* ---------- recurring ---------- */
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  function schedule(r) {
    const d = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
    if (r.frequency === 'weekly') return `Weekly · every ${WEEKDAYS[(r.dueDay || 5) - 1]}`;
    if (r.frequency === 'monthly') return `Monthly · due ${d(r.dueDay)}`;
    if (r.frequency === 'quarterly') return `Quarterly · due ${d(r.dueDay)} of ${r.months.map(m => MONTHS[m - 1].slice(0, 3)).join(', ')}`;
    return `Yearly · due ${r.dueDay} ${MONTHS[(r.dueMonth || 1) - 1]}`;
  }
  const ruleIntl = r => clientById(r.clientId)?.scope === 'intl';
  const ruleView = { cat: '', open: new Set() };
  function renderRules() {
    const both = hasIntlBoard() && hasLocalBoard();
    if (!hasIntlBoard()) state.recBoard = 'local'; else if (!hasLocalBoard()) state.recBoard = 'intl';
    $('#recBoard').hidden = !both;
    document.querySelectorAll('#recBoard button').forEach(b => { const on = b.dataset.board === state.recBoard; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    const intl = state.recBoard === 'intl';
    $('#newRuleBtn').textContent = intl ? '+ Add international recurring task' : '+ Add recurring task';
    const all = state.rules.filter(r => ruleIntl(r) === intl);
    const catOf = r => r.categoryName || 'No category';
    // category filter, with how many recurring tasks each has
    const cs = $('#rfCat'), keep = cs.value || ruleView.cat; cs.replaceChildren(); opt(cs, '', `All categories (${all.length})`);
    const cats = [...new Set(all.map(catOf))].sort((a, b) => a === 'No category' ? 1 : b === 'No category' ? -1 : a.localeCompare(b));
    for (const c of cats) opt(cs, c, `${c} (${all.filter(r => catOf(r) === c).length})`);
    cs.value = cats.includes(keep) ? keep : ''; ruleView.cat = cs.value;
    const q = $('#rfSearch').value.trim().toLowerCase();
    const rules = all.filter(r => (!ruleView.cat || catOf(r) === ruleView.cat) && (!q || `${r.title} ${r.clientName} ${r.assigneeName}`.toLowerCase().includes(q)));
    const tb = $('#ruleTable tbody'); tb.replaceChildren();
    $('#rfOpenAll').closest('.rule-bar').hidden = !all.length;
    if (!all.length) { const tr = el('tr'); const td = el('td', 'empty-state', intl ? 'No recurring tasks for international clients yet. Use “Add international recurring task” for VAT returns, payroll, annual accounts and so on.' : 'No recurring tasks yet. Add your weekly, monthly, quarterly and yearly returns here.'); td.colSpan = 6; tr.append(td); tb.append(tr); }
    else if (!rules.length) { const tr = el('tr'); const td = el('td', 'empty-state', 'No recurring tasks match.'); td.colSpan = 6; tr.append(td); tb.append(tr); }
    const groups = new Map(); for (const r of rules) { const k = catOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const order = [...groups.keys()].sort((a, b) => a === 'No category' ? 1 : b === 'No category' ? -1 : a.localeCompare(b));
    const forceOpen = !!q || !!ruleView.cat || order.length === 1; // searching or one category: show the rows straight away
    const FREQ = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Yearly' };
    for (const k of order) {
      const list = groups.get(k).sort((a, b) => a.title.localeCompare(b.title) || (a.clientName || '').localeCompare(b.clientName || ''));
      const key = (intl ? 'i|' : 'l|') + k; const open = forceOpen || ruleView.open.has(key);
      const hr = el('tr', 'grp-row' + (open ? ' open' : '')); const td = el('td'); td.colSpan = 6; const head = el('div', 'grp-head');
      const tog = btn('', 'grp-toggle', () => { if (forceOpen) return; open ? ruleView.open.delete(key) : ruleView.open.add(key); renderRules(); });
      tog.setAttribute('aria-expanded', open); if (forceOpen) tog.disabled = true;
      const clients = new Set(list.map(r => r.clientId).filter(Boolean)).size, paused = list.filter(r => !r.active).length;
      const tx = el('span', 'grp-title'); tx.append(el('b', null, k), el('small', null, `${list.length} recurring task${list.length === 1 ? '' : 's'}${clients ? ` · ${clients} client${clients === 1 ? '' : 's'}` : ''}`));
      tog.append(el('span', 'grp-chev', '▸'), el('span', 'grp-ic', '↻'), tx);
      const chips = el('span', 'grp-chips');
      const fc = {}; for (const r of list) fc[r.frequency] = (fc[r.frequency] || 0) + 1;
      for (const f of ['weekly', 'monthly', 'quarterly', 'annual']) if (fc[f]) { const c = el('span', 'grp-chip static'); c.append(el('b', null, String(fc[f])), document.createTextNode(' ' + FREQ[f])); chips.append(c); }
      if (paused) chips.append(el('span', 'grp-chip static g-paused', `${paused} paused`));
      const next = list.filter(r => r.active && r.nextDue).map(r => r.nextDue).sort()[0];
      if (next) chips.append(el('span', 'grp-chip static g-next', 'Next due ' + fmtDate(next)));
      head.append(tog, chips); td.append(head); hr.append(td); tb.append(hr);
      if (!open) continue;
      for (const r of list) {
      const tr = el('tr', 'grp-child' + (r.active ? '' : ' paused'));
      const t = el('td'); t.append(el('b', null, r.title)); tr.append(t);
      tr.append(el('td', null, r.clientName || '—'));
      const who = el('td', null, r.assigneeName); const pn = r.partnerIds.map(id => userById(id)?.name).filter(Boolean); if (pn.length) who.append(el('small', null, 'Partners: ' + pn.join(', '))); tr.append(who);
      const s = el('td', null, schedule(r)); s.append(el('small', null, `Added to board ${r.leadDays} day${r.leadDays === 1 ? '' : 's'} before`)); tr.append(s);
      tr.append(el('td', null, r.active ? fmtDate(r.nextDue) || '—' : 'Paused'));
      const a = el('td', 'acts');
      if (r.canEdit) {
        const key = 'rule:' + r.id;
        if (state.confirm === key) a.append(el('span', null, 'Delete? Tasks already created stay. '), btn('Delete', 'ghost danger', () => delRule(r)), btn('Keep', 'ghost', () => { state.confirm = null; renderRules(); }));
        else a.append(btn(r.active ? 'Pause' : 'Resume', 'ghost', () => saveRule(r, { active: !r.active }, r.active ? 'Paused' : 'Resumed')), btn('Edit', 'ghost', () => openRule(r)), btn('Delete', 'ghost danger', () => { state.confirm = key; renderRules(); }));
      }
      tr.append(a); tb.append(tr);
      }
    }
    // categories (owner)
    const chips = $('#catChips'); chips.replaceChildren();
    for (const c of state.categories) { const ch = el('span', 'chip', c.name); const x = btn('×', '', () => delCat(c)); x.setAttribute('aria-label', 'Remove ' + c.name); ch.append(x); chips.append(ch); }
  }
  $('#rfCat').addEventListener('change', () => { ruleView.cat = $('#rfCat').value; renderRules(); });
  $('#rfSearch').addEventListener('input', () => renderRules());
  $('#rfOpenAll').onclick = () => { const intl = state.recBoard === 'intl'; for (const r of state.rules) if (ruleIntl(r) === intl) ruleView.open.add((intl ? 'i|' : 'l|') + (r.categoryName || 'No category')); renderRules(); };
  $('#rfCloseAll').onclick = () => { ruleView.open.clear(); renderRules(); };
  async function saveRule(r, patch, msg) {
    try { const res = await api('PATCH', '/api/recurring/' + r.id, patch); state.rules = state.rules.map(x => x.id === r.id ? res.rule : x); if (res.created) await refresh(); else renderRules(); toast(msg); }
    catch (err) { toast(err.message); }
  }
  async function delRule(r) {
    state.confirm = null;
    try { await api('DELETE', '/api/recurring/' + r.id); state.rules = state.rules.filter(x => x.id !== r.id); renderRules(); toast('Recurring task deleted'); }
    catch (err) { toast(err.message); }
  }
  let editRule = null;
  function syncFreq() {
    const f = $('#rFreq').value, wk = f === 'weekly';
    $('#rMonthWrap').hidden = f !== 'annual'; $('#rMonthsWrap').hidden = f !== 'quarterly';
    $('#rDayWrap').hidden = wk; $('#rWdayWrap').hidden = !wk; $('#rDay').required = !wk;
    // a week ahead or more would put two weeks on the board at once
    if (wk && Number($('#rLead').value) > 6) $('#rLead').value = 2;
    preview();
  }
  function preview() {
    const f = $('#rFreq').value, day = Number($('#rDay').value) || 1, leadD = Number($('#rLead').value) || 0;
    let txt = '';
    if (f === 'weekly') { const wd = WEEKDAYS[Number($('#rWday').value) - 1]; txt = `Due every ${wd}. Each week's task is named with its date, e.g. “… — 27 Nov 2026”.`; }
    if (f === 'monthly') txt = `Due on day ${day} every month. Covers the previous month (e.g. due ${day} Nov → return for October).`;
    if (f === 'quarterly') { const ms = [...document.querySelectorAll('#rMonths input:checked')].map(i => MONTHS[Number(i.value) - 1].slice(0, 3)); txt = `Due on day ${day} of ${ms.join(', ') || '(choose months)'}. Covers the quarter that just ended.`; }
    if (f === 'annual') txt = `Due ${day} ${MONTHS[Number($('#rMonth').value) - 1]} each year, labelled with the tax year.`;
    $('#rPreview').textContent = txt + ` Appears on the task board ${leadD} day${leadD === 1 ? '' : 's'} before the due date.`;
  }
  function openRule(r) {
    editRule = r || null; $('#ruleForm').reset(); showErr('#ruleError');
    const recScope = r ? (ruleIntl(r) ? 'intl' : 'local') : state.recBoard;
    fillCats($('#rCat')); fillClients($('#rClient'), r?.clientId, r ? null : recScope); $('#rWhoSearch').value = '';
    renderWho(recScope, r ? r.assigneeIds : [], 'r'); suggestPerson($('#rClient'), 'r');
    fillPartnerChecks($('#rPartners'), r ? r.partnerIds : []);
    const mSel = $('#rMonth'); mSel.replaceChildren(); MONTHS.forEach((m, i) => opt(mSel, i + 1, m));
    const box = $('#rMonths'); box.replaceChildren();
    MONTHS.forEach((m, i) => { const l = el('label'); const c = el('input'); c.type = 'checkbox'; c.value = i + 1; c.id = 'rm-' + (i + 1); c.onchange = preview; l.append(c, document.createTextNode(m.slice(0, 3))); box.append(l); });
    const pre = $('#presets'); pre.replaceChildren(el('span', 'flabel', 'Quick start'));
    for (const p of recScope === 'intl' ? INTL_PRESETS : PRESETS) pre.append(btn(p.label, '', () => applyPreset(p)));
    $('#ruleDlgTitle').textContent = r ? 'Edit recurring task' : recScope === 'intl' ? 'Add international recurring task' : 'Add recurring task';
    pre.hidden = !!r;
    if (r) {
      $('#rTitle').value = r.title; $('#rCat').value = r.categoryId ?? ''; $('#rClient').value = r.clientId ?? '';
      $('#rFreq').value = r.frequency; $('#rDay').value = r.frequency === 'weekly' ? 15 : r.dueDay; if (r.frequency === 'weekly') $('#rWday').value = r.dueDay; $('#rMonth').value = r.dueMonth || 1; $('#rLead').value = r.leadDays; $('#rPri').value = r.priority; $('#rNotes').value = r.notes;
      r.months.forEach(m => { const c = $('#rm-' + m); if (c) c.checked = true; });
    } else { $('#rPri').value = 'high'; [1, 4, 7, 10].forEach(m => $('#rm-' + m).checked = true); }
    // title already set above for the right view
    syncFreq(); $('#ruleDlg').showModal(); $('#rTitle').focus();
  }
  function applyPreset(p) {
    $('#rTitle').value = p.title; $('#rFreq').value = p.frequency; $('#rDay').value = p.dueDay;
    if (p.dueMonth) $('#rMonth').value = p.dueMonth;
    document.querySelectorAll('#rMonths input').forEach(c => c.checked = (p.months || [1, 4, 7, 10]).includes(Number(c.value)));
    const cat = state.categories.find(c => c.name.toLowerCase() === p.cat.toLowerCase()); if (cat) $('#rCat').value = cat.id;
    syncFreq();
  }
  ['#rFreq'].forEach(s => $(s).addEventListener('change', syncFreq));
  ['#rDay', '#rLead'].forEach(s => $(s).addEventListener('input', preview));
  $('#rMonth').addEventListener('change', preview); $('#rWday').addEventListener('change', preview);
  $('#newRuleBtn').onclick = () => openRule(null);
  $('#ruleForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#ruleError');
    const body = { title: $('#rTitle').value.trim(), categoryId: $('#rCat').value ? Number($('#rCat').value) : null, clientId: $('#rClient').value ? Number($('#rClient').value) : null,
      assigneeIds: getWho('r'), frequency: $('#rFreq').value, dueDay: Number($('#rFreq').value === 'weekly' ? $('#rWday').value : $('#rDay').value), dueMonth: Number($('#rMonth').value),
      partnerIds: checkedIds($('#rPartners')), months: [...document.querySelectorAll('#rMonths input:checked')].map(i => Number(i.value)), leadDays: Number($('#rLead').value), priority: $('#rPri').value, notes: $('#rNotes').value.trim() };
    if (!body.assigneeIds.length) return showErr('#ruleError', 'Tick at least one person under Assign to.');
    const b = $('#ruleSave'); b.disabled = true;
    try {
      const res = editRule ? await api('PATCH', '/api/recurring/' + editRule.id, body) : await api('POST', '/api/recurring', body);
      $('#ruleDlg').close(); await refresh();
      toast(res.created ? `Saved. ${res.created} task${res.created === 1 ? '' : 's'} added to the board.` : `Saved. Next one appears before ${fmtDate(res.rule.nextDue)}.`);
    } catch (err) { showErr('#ruleError', err.message); }
    finally { b.disabled = false; }
  });
  $('#catForm').addEventListener('submit', async e => {
    e.preventDefault(); const name = $('#catName').value.trim(); if (!name) return;
    try { const { category } = await api('POST', '/api/categories', { name }); state.categories = [...state.categories, category].sort((a, b) => a.name.localeCompare(b.name)); $('#catName').value = ''; render(); toast('Category added'); }
    catch (err) { toast(err.message); }
  });
  async function delCat(c) {
    try { await api('DELETE', '/api/categories/' + c.id); await refresh(); toast(c.name + ' removed'); } catch (err) { toast(err.message); }
  }

  /* ---------- people ---------- */
  function openCount(id) { const mine = state.tasks.filter(t => t.assigneeIds.includes(id)); return { open: mine.filter(t => t.status !== 'done').length, late: mine.filter(isLate).length }; }
  function personRow(u, tag) {
    const li = el('li');
    const wb = el('div', 'who-big'); wb.append(el('span', 'av lg', initials(u.name)));
    const txt = el('div'); txt.append(el('b', null, u.name), el('small', null, [u.title, 'ID: ' + u.username, u.role === 'staff' ? 'Works on: ' + AREA_TEXT[u.workArea || 'local'] : ''].filter(Boolean).join(' · '))); wb.append(txt); li.append(wb);
    if (!u.active) li.append(el('span', 'tag off', 'Deactivated')); else if (tag) li.append(el('span', 'tag', tag));
    const c = openCount(u.id); const nCl = state.clients.filter(x => x.active && (x.staffIds.includes(u.id) || x.managerId === u.id)).length;
    li.append(el('span', 'load', `${c.open} open${c.late ? ` · ${c.late} overdue` : ''} · ${nCl} client${nCl === 1 ? '' : 's'}`));
    if (u.id === state.me.id) {
      if (state.me.role === 'owner') { const m = el('div', 'mini'); m.append(btn('Edit', 'ghost', () => openPerson(u))); li.append(m); }
      return li;
    }
    const mini = el('div', 'mini'); const key = 'user:' + u.id;
    if (state.confirm === key) {
      mini.append(el('span', null, u.active ? 'Deactivate? They won\'t be able to sign in.' : 'Reactivate this account?'), btn(u.active ? 'Deactivate' : 'Reactivate', 'ghost danger', () => setActive(u, !u.active)), btn('Cancel', 'ghost', () => { state.confirm = null; renderPeople(); }));
      li.append(mini); return li;
    }
    if (state.me.role === 'owner' && u.role === 'staff' && u.active) {
      const mgrs = state.users.filter(x => x.role === 'partner' && x.active);
      if (mgrs.length > 1) { const s = el('select'); s.id = 'move-' + u.id; s.setAttribute('aria-label', 'Move ' + u.name + ' to another partner'); for (const m of mgrs) opt(s, m.id, 'Reports to ' + m.name); s.value = String(u.managerId); s.onchange = () => moveStaff(u, Number(s.value)); mini.append(s); }
    }
    mini.append(btn('Edit', 'ghost', () => openPerson(u)), btn('Reset password', 'ghost', () => openReset(u)),
      btn(u.active ? 'Deactivate' : 'Reactivate', 'ghost', () => { state.confirm = key; renderPeople(); }),
      btn('Delete', 'ghost danger', () => openDelete(u)));
    li.append(mini); return li;
  }
  function renderPeople() {
    const host = $('#peopleList'); host.replaceChildren();
    const teamGroup = (head, staff, emptyText, title) => {
      const g = el('section', 'group');
      if (title) { const gh = el('div', 'group-h'); gh.append(el('h2', null, title)); g.append(gh); }
      const ul = el('ul', 'plist');
      if (head) { const h = personRow(head, 'Partner'); h.classList.add('mgr'); ul.append(h); }
      staff.forEach(s => ul.append(personRow(s))); g.append(ul);
      if (!staff.length) g.append(el('p', 'empty-group', emptyText));
      host.append(g);
    };
    if (state.me.role === 'partner') {
      teamGroup(null, state.users.filter(u => u.role === 'staff' && u.managerId === state.me.id), 'No staff yet. Use “Add staff member” to create their login.', 'My staff');
      return;
    }
    teamGroup(null, state.users.filter(u => u.role === 'owner'), '', 'Owner');
    const partners = state.users.filter(u => u.role === 'partner');
    if (!partners.length) { const g = el('section', 'group'); g.append(el('p', 'empty-group', 'No partners yet. Use “Add person” to add a partner, then add the staff who report to them.')); host.append(g); }
    for (const p of partners) teamGroup(p, state.users.filter(u => u.role === 'staff' && u.managerId === p.id), 'No staff report to ' + p.name + ' yet.');
    const orphans = state.users.filter(u => u.role === 'staff' && !partners.some(p => p.id === u.managerId));
    if (orphans.length) teamGroup(null, orphans, '', 'Staff without a partner');
  }
  async function setActive(u, active) {
    state.confirm = null;
    try { const { user } = await api('PATCH', '/api/users/' + u.id, { active }); state.users = state.users.map(x => x.id === user.id ? user : x); toast(active ? u.name + ' reactivated' : u.name + ' deactivated'); }
    catch (err) { toast(err.message); }
    render();
  }
  async function moveStaff(u, managerId) {
    try { const { user } = await api('PATCH', '/api/users/' + u.id, { managerId }); state.users = state.users.map(x => x.id === user.id ? user : x); toast(u.name + ' moved to ' + userById(managerId).name + '’s team'); }
    catch (err) { toast(err.message); }
    render();
  }
  let editPerson = null;
  function openPerson(u) {
    editPerson = u || null;
    $('#personForm').reset(); showErr('#personError');
    const owner = state.me.role === 'owner'; $('#roleRow').hidden = !owner || !!u;
    $('#uPassWrap').hidden = !!u; $('#uPass').required = !u; $('#personHelp').hidden = !!u;
    const sel = $('#uMgr'); sel.replaceChildren(); for (const m of state.users.filter(x => x.role === 'partner' && x.active)) opt(sel, m.id, m.name);
    if (u) {
      $('#uName').value = u.name; $('#uTitle').value = u.title; $('#uLogin').value = u.username; $('#uArea').value = u.workArea || 'local';
      $('#uAreaWrap').hidden = u.role !== 'staff';
      $('#personDlgTitle').textContent = 'Edit ' + ({ owner: 'my details', partner: 'partner', manager: 'manager', staff: 'staff member' }[u.role]);
      $('#personSave').textContent = 'Save changes';
    } else { $('#uRole').value = owner && !sel.options.length ? 'partner' : 'staff'; $('#uArea').value = 'local'; syncRole(); $('#uPass').value = tempPassword(); }
    $('#personDlg').showModal(); $('#uName').focus();
  }
  function syncRole() {
    if (editPerson) return;
    const role = state.me.role === 'owner' ? $('#uRole').value : 'staff';
    $('#uMgrWrap').hidden = role !== 'staff' || state.me.role !== 'owner';
    $('#uAreaWrap').hidden = role !== 'staff';
    const t = { staff: 'Add staff member', manager: 'Add manager', partner: 'Add partner' }[role];
    $('#personDlgTitle').textContent = t; $('#personSave').textContent = t;
  }
  $('#uRole').addEventListener('change', syncRole);
  $('#newPersonBtn').onclick = () => openPerson(null);
  $('#personForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#personError');
    if (editPerson) {
      const b = $('#personSave'); b.disabled = true;
      try {
        const { user } = await api('PATCH', '/api/users/' + editPerson.id, { name: $('#uName').value.trim(), title: $('#uTitle').value.trim(), username: $('#uLogin').value.trim(), ...(editPerson.role === 'staff' ? { workArea: $('#uArea').value } : {}) });
        state.users = state.users.map(x => x.id === user.id ? user : x);
        if (user.id === state.me.id) { Object.assign(state.me, user); $('#meName').textContent = user.name; }
        $('#personDlg').close(); await refresh();
        toast(user.username !== editPerson.username ? `Saved. New login ID: ${user.username}` : 'Details saved');
      } catch (err) { showErr('#personError', err.message); }
      finally { b.disabled = false; }
      return;
    }
    const role = state.me.role === 'owner' ? $('#uRole').value : 'staff';
    if (role === 'staff' && state.me.role === 'owner' && !$('#uMgr').value) return showErr('#personError', 'Add a partner first, then add staff under them.');
    const body = { role, managerId: Number($('#uMgr').value) || undefined, name: $('#uName').value.trim(), title: $('#uTitle').value.trim(), username: $('#uLogin').value.trim(), password: $('#uPass').value, workArea: $('#uArea').value };
    const b = $('#personSave'); b.disabled = true;
    try { const { user } = await api('POST', '/api/users', body); state.users.push(user); $('#personDlg').close(); render(); toast(`${user.name} added. Login ID: ${user.username}`); }
    catch (err) { showErr('#personError', err.message); }
    finally { b.disabled = false; }
  });
  /* delete employee */
  let delUser = null, delNeedsTransfer = false;
  function openDelete(u) {
    delUser = u; showErr('#delError');
    const open = state.tasks.filter(t => t.assigneeIds.includes(u.id) && t.status !== 'done' && t.visibility !== 'personal').length;
    const rules = state.rules.filter(r => r.assigneeId === u.id).length;
    const cl = state.clients.filter(c => c.managerId === u.id || c.staffIds.includes(u.id)).length;
    const staffCount = state.users.filter(x => x.managerId === u.id).length;
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    $('#delTitle').textContent = 'Delete ' + u.name;
    delNeedsTransfer = !!(open || rules || cl);
    const blocked = u.role === 'partner' && staffCount > 0;
    if (blocked) $('#delInfo').textContent = `${u.name} still has ${plural(staffCount, 'staff member')}. Move them to another partner (People tab) before deleting.`;
    else if (delNeedsTransfer) $('#delInfo').textContent = `${u.name} has ${plural(open, 'open task')}, ${plural(rules, 'recurring task')} and ${plural(cl, 'client')}. Choose who takes these over.`;
    else $('#delInfo').textContent = `${u.name} has no open tasks or clients.`;
    const sel = $('#delTo'); sel.replaceChildren(); opt(sel, '', 'Choose a person');
    const need = u.role === 'partner' ? 'partner' : null;
    const cands = state.users.filter(x => x.active && x.id !== u.id && x.role !== 'owner' && (!need || x.role === need) &&
      (state.me.role !== 'partner' || x.id === state.me.id || x.managerId === state.me.id));
    for (const x of cands) opt(sel, x.id, x.name + (x.role === 'partner' ? ' (partner)' : x.title ? ' · ' + x.title : ''));
    if (u.role === 'staff' && cands.some(x => x.id === u.managerId)) sel.value = String(u.managerId);
    $('#delToWrap').hidden = blocked || !delNeedsTransfer;
    $('#delSave').disabled = blocked;
    if (!blocked && delNeedsTransfer && !cands.length) { showErr('#delError', 'There is no one to hand their work to. Add another ' + (need || 'person') + ' first.'); $('#delSave').disabled = true; }
    $('#delDlg').showModal();
  }
  $('#delForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#delError');
    const body = {};
    if (delNeedsTransfer) { body.transferTo = Number($('#delTo').value); if (!body.transferTo) return showErr('#delError', 'Choose who takes over their work.'); }
    const b = $('#delSave'); b.disabled = true;
    try {
      const r = await api('DELETE', '/api/users/' + delUser.id, body);
      $('#delDlg').close(); await refresh();
      toast(r.to ? `${delUser.name} deleted. Work handed to ${r.to}.` : `${delUser.name} deleted.`);
    } catch (err) { showErr('#delError', err.message); }
    finally { b.disabled = false; }
  });

  let resetUser = null;
  function openReset(u) { resetUser = u; showErr('#resetError'); $('#resetFor').textContent = `${u.name} (login ID: ${u.username})`; $('#rPass').value = tempPassword(); $('#resetDlg').showModal(); $('#rPass').select(); }
  $('#resetForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#resetError');
    try { await api('PATCH', '/api/users/' + resetUser.id, { password: $('#rPass').value }); $('#resetDlg').close(); toast('Password reset for ' + resetUser.name); }
    catch (err) { showErr('#resetError', err.message); }
  });

  /* ---------- import recurring tasks from Excel / CSV ---------- */
  // Reads the first sheet of an .xlsx file in the browser (an .xlsx is a zip of XML files), no library needed.
  async function readXlsx(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('This file is not a valid Excel (.xlsx) file.');
    const files = {}; let p = dv.getUint32(eocd + 16, true);
    for (let k = 0, n = dv.getUint16(eocd + 10, true); k < n && dv.getUint32(p, true) === 0x02014b50; k++) {
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      files[new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen))] = { method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) };
      p += 46 + nlen + elen + clen;
    }
    const text = async name => {
      const f = files[name]; if (!f) return null;
      const start = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
      const data = u8.subarray(start, start + f.size);
      if (f.method === 0) return new TextDecoder().decode(data);
      if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot read Excel files. Save the sheet as CSV and upload that instead.');
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    };
    const xml = s => new DOMParser().parseFromString(s, 'application/xml');
    const shared = []; const ss = await text('xl/sharedStrings.xml');
    if (ss) for (const si of xml(ss).getElementsByTagName('si')) shared.push([...si.getElementsByTagName('t')].map(t => t.textContent).join(''));
    let sheet = 'xl/worksheets/sheet1.xml';
    const wb = await text('xl/workbook.xml'), rels = await text('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const first = xml(wb).getElementsByTagName('sheet')[0]; const rid = first && first.getAttribute('r:id');
      const rel = [...xml(rels).getElementsByTagName('Relationship')].find(r => r.getAttribute('Id') === rid);
      if (rel) { const t = rel.getAttribute('Target'); sheet = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); }
    }
    const sx = await text(sheet); if (!sx) throw new Error('Could not find a sheet in this file.');
    const col = ref => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const rows = [];
    for (const row of xml(sx).getElementsByTagName('row')) {
      const vals = [];
      for (const c of row.getElementsByTagName('c')) {
        const t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0]?.textContent ?? '';
        vals[col(c.getAttribute('r') || 'A')] = t === 's' ? (shared[Number(v)] ?? '') : t === 'inlineStr' ? [...c.getElementsByTagName('t')].map(x => x.textContent).join('') : v;
      }
      rows.push({ line: Number(row.getAttribute('r')) || rows.length + 1, vals });
    }
    return rows;
  }
  function readCsv(textIn) {
    const rows = []; let row = [], cell = '', quoted = false; const t = textIn.replace(/^﻿/, '');
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (quoted) { if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
      else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push({ line: rows.length + 1, vals: row }); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push({ line: rows.length + 1, vals: row }); }
    return rows;
  }
  // Match the header row by its column names, wherever it sits in the sheet
  const COLS = [['title', /^task( name)?$/], ['client', /^client( name)?$/], ['authorizedCapital', /^authori[sz]ed capital/], ['paidUpCapital', /^paid[- ]?up capital/],
    ['assignTo', /^assign(ed)? to/], ['partners', /^partners?( involved)?$/], ['category', /^(task )?category/], ['repeat', /^repeats?$/], ['dueDay', /^due on day/],
    ['dueMonth', /^due in month/], ['country', /^country/], ['international', /^(international|intl|scope|local ?\/ ?international)/], ['leadDays', /^add to board|days before/], ['priority', /^priority/], ['instructions', /^(instructions|notes)/]];
  const CLIENT_COLS = [['name', /^(client( name)?|name)$/], ['entityType', /^(client )?type$/], ['cnic', /^cnic/], ['ntn', /^ntn/], ['strn', /^strn/], ['email', /^e-?mail/],
    ['phone', /^(phone|mobile|cell|contact (no|number))/], ['contactPerson', /^contact person/], ['authorizedCapital', /^authori[sz]ed capital/], ['paidUpCapital', /^paid[- ]?up capital/],
    ['partner', /^partner( in charge)?$/]];
  const PORTAL_RE = /^(fbr|pra|srb|kpra|bra|secp)\s*(id|user ?id|login|login id|user|password|pass|pin)$/;
  function sheetToRows(raw, mode) {
    const keyRe = mode === 'clients' ? /^(client( name)?|name)$/i : /^task( name)?$/i;
    const h = raw.findIndex(r => r.vals.some(v => keyRe.test(String(v ?? '').trim())));
    if (h < 0) throw new Error(`Could not find the header row. The sheet needs a "${mode === 'clients' ? 'Client Name' : 'Task Name'}" column.`);
    const map = {}, portals = {};
    raw[h].vals.forEach((v, i) => {
      const k = String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      const pm = mode === 'clients' && k.match(PORTAL_RE);
      if (pm) { const a = pm[1].toUpperCase(), f = /pass/.test(pm[2]) ? 'password' : pm[2] === 'pin' ? 'pin' : 'id'; (portals[a] ||= {})[f] ??= i; return; }
      const m = (mode === 'clients' ? CLIENT_COLS : COLS).find(([, re]) => re.test(k)); if (m && !(m[0] in map)) map[m[0]] = i;
    });
    if (mode !== 'clients') for (const need of ['client', 'assignTo', 'repeat', 'dueDay']) if (!(need in map)) throw new Error(`The sheet is missing the column for ${need === 'assignTo' ? 'Assign To' : need === 'dueDay' ? 'Due on Day' : need[0].toUpperCase() + need.slice(1)}.`);
    return raw.slice(h + 1).filter(r => r.vals.some(v => String(v ?? '').trim())).map(r => {
      const o = { line: r.line }; for (const [k, i] of Object.entries(map)) o[k] = String(r.vals[i] ?? '').trim();
      if (mode === 'clients') { o.logins = {}; for (const [a, f] of Object.entries(portals)) o.logins[a] = Object.fromEntries(Object.entries(f).map(([k, i]) => [k, String(r.vals[i] ?? '').trim()])); }
      return o;
    });
  }
  let importRows = null, importMode = 'rules';
  const importUrl = () => importMode === 'clients' ? '/api/clients/import' : '/api/recurring/import';
  function showImport(res) {
    const s = res.summary, sum = $('#importSummary'); sum.replaceChildren(); sum.hidden = false;
    const line = (n, label, cls) => { if (!n) return; const d = el('span', 'imp-pill ' + cls); d.append(el('b', null, String(n)), document.createTextNode(' ' + label)); sum.append(d); };
    const what = importMode === 'clients' ? ['client ready', 'clients ready'] : ['recurring task ready', 'recurring tasks ready'];
    line(s.ok, s.ok === 1 ? what[0] : what[1], 'ok'); line(s.skip, 'skipped', 'skip'); line(s.error, s.error === 1 ? 'row has a problem' : 'rows have a problem', 'err');
    line(s.newClients, s.newClients === 1 ? 'new client will be added' : 'new clients will be added', 'info'); line(s.newIntlClients, s.newIntlClients === 1 ? 'of them international' : 'of them international', 'info'); line(s.newCategories, 'new categories', 'info'); line(s.logins, s.logins === 1 ? 'portal login' : 'portal logins', 'info');
    const tb = $('#importRows'); tb.replaceChildren();
    const order = { error: 0, skip: 1, ok: 2 };
    for (const r of [...res.results].sort((a, b) => order[a.status] - order[b.status] || a.line - b.line)) {
      const tr = el('tr', 'imp-' + r.status);
      tr.append(el('td', null, String(r.line)), el('td', null, (importMode === 'clients' ? r.name : r.title) || '—'));
      if (importMode !== 'clients') tr.append(el('td', null, r.client || '—'));
      const td = el('td'); td.append(el('span', 'st-pill imp-' + r.status, { ok: 'Ready', skip: 'Skipped', error: 'Problem' }[r.status]));
      for (const m of [...r.errors, ...r.notes]) td.append(el('small', null, m));
      tr.append(td); tb.append(tr);
    }
    $('#importTableWrap').hidden = false;
    $('#importGo').disabled = !s.ok;
    $('#importGo').textContent = s.ok ? `Import ${s.ok} ${importMode === 'clients' ? 'client' : 'recurring task'}${s.ok === 1 ? '' : 's'}` : 'Nothing to import';
  }
  function openImport(mode) {
    importMode = mode; const c = mode === 'clients';
    $('#importTitle').textContent = c ? 'Import clients' : 'Import recurring tasks';
    $('#importHelpRules').hidden = c; $('#importHelpClients').hidden = !c;
    $('#importColA').textContent = c ? 'Client' : 'Task'; $('#importColB').hidden = c;
    $('#importForm').reset(); importRows = null; showErr('#importError');
    $('#importSummary').hidden = true; $('#importTableWrap').hidden = true; $('#importGo').disabled = true; $('#importGo').textContent = 'Import';
    $('#importDlg').showModal();
  }
  $('#importRulesBtn').onclick = () => openImport('rules');
  $('#importClientsBtn').onclick = () => openImport('clients');
  /* Export clients to Excel (owner only; the server checks too) */
  $('#exportClientsBtn').onclick = () => {
    $('#exportForm').reset(); showErr('#exportError'); $('#exWarn').hidden = true;
    const cur = state.clientScope === 'intl' ? 'intl' : 'all'; document.querySelector(`input[name=exScope][value=${cur}]`).checked = true;
    $('#exSecrets').disabled = !state.config.credsEnabled; $('#exSecrets').closest('label').title = state.config.credsEnabled ? '' : 'Passwords are switched off until CRED_KEY is set.';
    $('#exportDlg').showModal();
  };
  $('#exSecrets').onchange = () => { $('#exWarn').hidden = !$('#exSecrets').checked; $('#exportGo').textContent = $('#exSecrets').checked ? 'Download confidential file' : 'Download Excel file'; };
  $('#exportForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#exportError'); const b = $('#exportGo'); b.disabled = true;
    const scope = document.querySelector('input[name=exScope]:checked').value, secrets = $('#exSecrets').checked;
    try {
      const res = await fetch(`/api/clients/export?scope=${scope}&secrets=${secrets ? 1 : 0}`, { credentials: 'same-origin', headers: { 'X-CBG': '1' } });
      if (!res.ok) { let m = 'Export failed. Try again.'; try { m = (await res.json()).error || m; } catch { } throw new Error(m); }
      const blob = await res.blob(); const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'CBG-Clients.xlsx';
      const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      $('#exportDlg').close(); toast(secrets ? 'Confidential file downloaded. Keep it safe.' : 'Excel file downloaded');
    } catch (err) { showErr('#exportError', err.message); }
    finally { b.disabled = false; }
  });
  $('#importFile').addEventListener('change', async () => {
    const f = $('#importFile').files[0]; showErr('#importError'); $('#importGo').disabled = true; importRows = null;
    if (!f) return;
    try {
      const raw = /\.csv$/i.test(f.name) ? readCsv(await f.text()) : await readXlsx(await f.arrayBuffer());
      importRows = sheetToRows(raw, importMode);
      if (!importRows.length) throw new Error('The sheet has a header row but no tasks under it.');
      showImport(await api('POST', importUrl(), { rows: importRows, commit: false }));
    } catch (err) { importRows = null; $('#importSummary').hidden = true; $('#importTableWrap').hidden = true; showErr('#importError', err.message); }
  });
  $('#importForm').addEventListener('submit', async e => {
    e.preventDefault(); if (!importRows) return;
    const b = $('#importGo'); b.disabled = true; b.textContent = 'Importing…';
    try {
      const res = await api('POST', importUrl(), { rows: importRows, commit: true });
      $('#importDlg').close(); await refresh();
      toast(importMode === 'clients' ? `Imported ${res.imported} client${res.imported === 1 ? '' : 's'}${res.summary.logins ? ' with ' + res.summary.logins + ' portal logins' : ''}.`
        : `Imported ${res.imported} recurring task${res.imported === 1 ? '' : 's'}` + (res.tasksCreated ? `. ${res.tasksCreated} added to the task board now.` : '.'));
      importRows = null; $('#importFile').value = '';
    } catch (err) { showErr('#importError', err.message); b.disabled = false; b.textContent = 'Try again'; }
  });

  /* ---------- client portal: the client's own view ---------- */
  const pv = { account: null, companies: [], pick: 'all', tab: {} };
  async function bootPortal() {
    try { const r = await api('GET', '/api/portal/me'); pv.account = r.account; state.config = r.config; state.loadedOn = new Date().toDateString(); }
    catch { pv.account = null; show('login'); return; }
    state.me = null;
    if (pv.account.mustChange) return openPassword(true);
    enterPortal();
  }
  async function enterPortal() {
    show('portal'); $('#pvName').textContent = pv.account.name;
    await refreshPortal();
  }
  async function refreshPortal() {
    try { const r = await api('GET', '/api/portal/dashboard'); pv.companies = r.companies; renderPortal(); }
    catch (err) { if (err.status !== 401) toast(err.message); }
  }
  $('#pvChangePw').onclick = () => openPassword(false);
  $('#pvReqBtn').onclick = () => {
    const cos = pv.companies; if (!cos.length) { toast('No companies are linked to your login yet.'); return; }
    $('#prqForm').reset(); showErr('#prqError');
    const sel = $('#prqCo'); sel.replaceChildren(); for (const c of cos) opt(sel, c.id, c.name);
    if (pv.pick !== 'all') sel.value = pv.pick; $('#prqCoWrap').hidden = cos.length < 2;
    $('#prqDue').min = today(); $('#prqDlg').showModal(); $('#prqTitle').focus();
  };
  $('#prqForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#prqError'); const b = $('#prqSave'); b.disabled = true;
    try {
      const r = await api('POST', '/api/portal/tasks', { clientId: Number($('#prqCo').value), title: $('#prqTitle').value.trim(), details: $('#prqDetails').value.trim(), due: $('#prqDue').value });
      $('#prqDlg').close(); toast(r.sentTo ? `Request sent to ${r.sentTo}. Thank you.` : 'Request sent. Thank you.'); await refreshPortal();
    } catch (err) { showErr('#prqError', err.message); }
    finally { b.disabled = false; }
  });
  $('#pvLogout').onclick = async () => { try { await api('POST', '/api/logout'); } catch { } pv.account = null; show('login'); $('#lUser').focus(); };
  setInterval(() => { if (pv.account && !document.hidden && !$('#portalView').hidden && !document.querySelector('dialog[open]')) refreshPortal(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && pv.account && !$('#portalView').hidden) refreshPortal(); });
  const PV_STATUS = { todo: 'Not started', doing: 'In progress', done: 'Completed' };
  const ymdPlus = n => { const d = new Date(today() + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
  const daysUntil = ymd => Math.round((new Date(ymd + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 864e5);
  const doneYmd = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
  const coInitials = n => (n || '?').replace(/\(.*?\)|\b(private|pvt|limited|ltd|llc|inc|smc)\b\.?/gi, '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  function ring(pct, cls) { const r = el('div', 'pv-ring ' + (cls || '')); r.style.setProperty('--p', pct); r.setAttribute('role', 'img'); r.setAttribute('aria-label', pct + '% of work completed'); const d = el('div'); d.append(el('b', null, pct + '%')); r.append(d); return r; }
  function dueHint(t) {
    if (t.status === 'done' || !t.due) return '';
    const n = daysUntil(t.due); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n > 1 && n <= 30 ? `In ${n} days` : '';
  }
  // Small line icons drawn with SVG so they look the same on every device
  const PV_ICONS = {
    clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
    spin: 'M20 11a8 8 0 0 0-14.6-4.5M4 4v3.5h3.5M4 13a8 8 0 0 0 14.6 4.5M20 20v-3.5h-3.5',
    cal: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM8 13h3v3H8z',
    check: 'M5 12.5l4.5 4.5L19 7.5',
  };
  function pvIcon(k) {
    const ns = 'http://www.w3.org/2000/svg', w = el('span', 'pv-ic'), svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', PV_ICONS[k]); svg.append(path); w.append(svg); return w;
  }
  function renderPortal() {
    const cos = pv.companies; if (pv.pick !== 'all' && !cos.some(c => c.id === pv.pick)) pv.pick = 'all';
    const shown = pv.pick === 'all' ? cos : cos.filter(c => c.id === pv.pick);
    const all = cos.flatMap(c => c.tasks.map(t => ({ ...t, co: c })));
    const tasks = shown.flatMap(c => c.tasks), td = today(), lim = ymdPlus(30);
    // hero
    const hr = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Karachi' }));
    $('#pvHello').textContent = `${hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'}, ${pv.account.name}`;
    $('#pvDate').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' });
    const open = all.filter(t => t.status !== 'done').length, soon = all.filter(t => t.status !== 'done' && t.due && t.due >= td && t.due <= lim).length;
    const needN = all.filter(t => t.onHold).reduce((n, t) => n + t.requests.filter(r => !r.receivedAt).length, 0);
    $('#pvLead').textContent = `${cos.length} ${cos.length === 1 ? 'company' : 'companies'} · ${open} open ${open === 1 ? 'item' : 'items'} · ${soon} due in the next 30 days` + (needN ? ` · ${needN} needed from you` : '');
    renderNeed(all.filter(t => t.onHold && (pv.pick === 'all' || t.co.id === pv.pick)));
    const pctAll = all.length ? Math.round(all.filter(t => t.status === 'done').length / all.length * 100) : 0;
    $('#pvRing').style.setProperty('--p', pctAll); $('#pvPct').textContent = pctAll + '%'; $('#pvRing').setAttribute('aria-label', pctAll + '% of work completed');
    // stat cards
    const stats = [
      ['open', 'clock', 'Open', tasks.filter(t => t.status !== 'done').length, 'Work still to finish'],
      ['doing', 'spin', 'In progress', tasks.filter(t => t.status === 'doing').length, 'Our team is on it'],
      ['soon', 'cal', 'Due in 30 days', tasks.filter(t => t.status !== 'done' && t.due && t.due >= td && t.due <= lim).length, 'Coming deadlines'],
      ['done', 'check', 'Completed', tasks.filter(t => t.status === 'done').length, 'In the last 12 months'],
    ];
    $('#pvStats').replaceChildren(...stats.map(([k, ic, l, n, hint]) => {
      const d = el('div', 'pv-stat pv-stat-' + k); d.append(pvIcon(ic));
      const tx = el('div'); tx.append(el('b', null, String(n)), el('span', 'pv-stat-l', l), el('small', null, hint)); d.append(tx); return d;
    }));
    // company picker
    const pick = $('#pvPick'); pick.replaceChildren(); pick.hidden = cos.length < 2;
    for (const c of [{ id: 'all', name: 'All companies', n: open }, ...cos.map(c => ({ id: c.id, name: c.name, n: c.tasks.filter(t => t.status !== 'done').length }))]) {
      const on = pv.pick === c.id; const b = btn('', on ? 'on' : '', () => { pv.pick = c.id; renderPortal(); });
      b.append(el('span', 'pv-mono sm', c.id === 'all' ? '★' : coInitials(c.name)), el('span', 'pv-pick-n', c.name), el('span', 'pv-pick-c', String(c.n)));
      b.title = `${c.name}: ${c.n} open`; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', on); pick.append(b);
    }
    // companies
    const host = $('#pvCompanies'); host.replaceChildren();
    if (!cos.length) host.append(el('div', 'lane-empty', 'No companies are linked to your login yet. Please contact Corporate Brilliance Global.'));
    for (const c of shown) host.append(portalCompany(c));
    // side: latest updates
    const ups = all.filter(t => t.update && (pv.pick === 'all' || t.co.id === pv.pick)).sort((a, b) => (b.updateAt || 0) - (a.updateAt || 0)).slice(0, 6);
    const feed = $('#pvUpdates'); feed.replaceChildren();
    if (!ups.length) feed.append(el('p', 'pv-none', 'Updates from our team will appear here.'));
    for (const t of ups) {
      const it = el('article', 'pv-feed-it'); it.append(el('span', 'pv-mono sm', coInitials(t.co.name)));
      const b = el('div'); b.append(el('small', 'pv-feed-co', t.co.name), el('b', null, t.title), el('p', null, t.update)); if (t.updateAt) b.append(el('time', null, fmtStamp(t.updateAt)));
      it.append(b); feed.append(it);
    }
    // side: coming up
    const nx = all.filter(t => t.status !== 'done' && t.due && t.due >= td && (pv.pick === 'all' || t.co.id === pv.pick)).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 6);
    const so = $('#pvSoon'); so.replaceChildren();
    if (!nx.length) so.append(el('p', 'pv-none', 'Nothing due right now.'));
    for (const t of nx) {
      const d = new Date(t.due + 'T00:00:00'); const it = el('div', 'pv-soon-it');
      const cal = el('div', 'pv-cal'); cal.append(el('b', null, String(d.getDate())), el('span', null, d.toLocaleDateString(undefined, { month: 'short' })));
      const b = el('div'); b.append(el('b', null, t.title), el('small', null, t.co.name + (dueHint(t) ? ' · ' + dueHint(t) : '')));
      it.append(cal, b); so.append(it);
    }
    // side: contact
    const ct = $('#pvContact'); ct.replaceChildren();
    const partners = [...new Set(cos.map(c => c.partnerName).filter(Boolean))];
    ct.append(el('p', null, partners.length ? 'Questions about your work? Speak to your partner in charge:' : 'Questions about your work? Contact Corporate Brilliance Global.'));
    for (const n of partners) { const r = el('div', 'pv-person'); r.append(el('span', 'av', initials(n))); const tx = el('div'); tx.append(el('b', null, n), el('small', null, cos.filter(c => c.partnerName === n).map(c => c.name).join(', '))); r.append(tx); ct.append(r); }
  }
  function renderNeed(list) {
    const box = $('#pvNeed'), host = $('#pvNeedList'); host.replaceChildren(); box.hidden = !list.length; if (!list.length) return;
    list.sort((a, b) => (a.holdSince || 0) - (b.holdSince || 0));
    for (const t of list) {
      const card = el('article', 'pv-need-card');
      const h = el('div', 'pv-need-top'); h.append(el('span', 'pv-mono sm', coInitials(t.co.name)));
      const tt = el('div'); tt.append(el('small', 'pv-feed-co', t.co.name), el('b', null, t.title)); h.append(tt);
      if (t.holdSince) h.append(el('small', 'pv-need-since', 'Requested ' + fmtDate(doneYmd(t.holdSince))));
      card.append(h);
      if (t.holdNote) card.append(el('p', 'pv-need-note', t.holdNote));
      const ul = el('ul', 'pv-need-items');
      for (const r of t.requests) {
        const li = el('li', r.receivedAt ? 'got' : r.sentAt ? 'sent' : '');
        li.append(el('span', 'pv-need-mark', r.receivedAt ? '✓' : r.sentAt ? '↗' : ''), el('span', 'pv-need-txt', r.text));
        if (r.receivedAt) li.append(el('span', 'pv-need-st', 'Received'));
        else if (r.sentAt) { const w = el('span', 'pv-need-st'); w.append(document.createTextNode('Sent · waiting for us to confirm ')); w.append(btn('Undo', 'link', () => markSent(r, false))); li.append(w); }
        else li.append(btn('Mark as sent', 'primary sm', () => markSent(r, true)));
        ul.append(li);
      }
      card.append(ul); host.append(card);
    }
  }
  async function markSent(r, sent) {
    try { await api('POST', `/api/portal/requests/${r.id}/sent`, { sent }); toast(sent ? 'Thank you. Our team has been told it is on its way.' : 'Marked as not sent'); await refreshPortal(); }
    catch (err) { toast(err.message); refreshPortal(); }
  }
  function portalCompany(c) {
    const box = el('section', 'pv-co'); const tab = pv.tab[c.id] || 'open';
    const head = el('div', 'pv-co-head');
    head.append(el('span', 'pv-mono', coInitials(c.name)));
    const h = el('div', 'pv-co-id'); h.append(el('h2', null, c.name));
    const tags = el('div', 'pv-tags');
    const bits = [[c.scope === 'intl' ? (c.country || 'International') : c.entityType, ''], c.code && ['Code', c.code], c.ntn && ['NTN', c.ntn], c.strn && ['STRN', c.strn], c.scope === 'intl' && c.taxId && ['Tax ID', c.taxId]].filter(x => x && (x[0] || x[1]));
    for (const [k, v] of bits) { const t = el('span', 'pv-tag'); if (v) { t.append(el('em', null, k + ' '), document.createTextNode(v)); } else t.textContent = k; tags.append(t); }
    h.append(tags);
    if (c.partnerName) { const p = el('p', 'pv-partner'); p.append(el('span', 'av sm', initials(c.partnerName)), document.createTextNode('Partner in charge: '), el('b', null, c.partnerName)); h.append(p); }
    head.append(h);
    const total = c.tasks.length, done = c.tasks.filter(t => t.status === 'done').length, pct = total ? Math.round(done / total * 100) : 0;
    const pr = el('div', 'pv-co-prog'); pr.append(ring(pct)); const pt = el('div'); pt.append(el('b', null, `${done} of ${total}`), el('small', null, total ? 'completed' : 'No work recorded yet')); pr.append(pt);
    head.append(pr); box.append(head);
    const counts = { open: c.tasks.filter(t => t.status !== 'done').length, done, all: total };
    const tabs = el('div', 'status-tabs pv-tabs'); tabs.setAttribute('role', 'tablist');
    for (const [k, l] of [['open', 'Open'], ['done', 'Completed'], ['all', 'All']]) {
      const b = btn(l + ' ', 'st-tab' + (tab === k ? ' on' : ''), () => { pv.tab[c.id] = k; renderPortal(); });
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', tab === k); b.append(el('span', 'st-count', String(counts[k]))); tabs.append(b);
    }
    box.append(tabs);
    const list = c.tasks.filter(t => tab === 'all' || (tab === 'done' ? t.status === 'done' : t.status !== 'done'));
    if (!list.length) { box.append(el('p', 'pv-none pv-empty', tab === 'done' ? 'Nothing completed in the last 12 months.' : '✓ All caught up. No open work right now.')); return box; }
    const table = el('table', 'pv-table'); const hr = el('tr');
    for (const x of ['Work', 'Due', 'Status', 'Completed', 'Latest update']) hr.append(el('th', null, x));
    const thead = el('thead'); thead.append(hr); table.append(thead); const tb = el('tbody');
    for (const t of list) {
      const tr = el('tr', 'pv-row-' + t.status);
      const cell = (label, cls) => { const d = el('td', cls); d.dataset.label = label; tr.append(d); return d; };
      const a = cell('Work', 'pv-work'); a.append(el('b', null, t.title)); if (t.category) a.append(el('span', 'pv-cat', t.category));
      if (t.requested) { a.append(el('span', 'pv-yours', 'Your request')); if (t.requestText) a.append(el('small', 'pv-req-txt', t.requestText)); }
      const du = cell('Due', 'nowrap'); du.append(document.createTextNode(t.due ? fmtDate(t.due) : '—')); if (dueHint(t)) du.append(el('small', 'pv-hint', dueHint(t)));
      const st = cell('Status'); st.append(t.onHold ? el('span', 'pv-st pv-st-hold', 'Waiting for you') : el('span', 'pv-st pv-st-' + t.status, PV_STATUS[t.status]));
      const cd = cell('Completed', 'nowrap'); cd.textContent = t.doneAt ? fmtDate(doneYmd(t.doneAt)) : '—'; if (!t.doneAt) cd.classList.add('pv-nil');
      const u = cell('Latest update', 'pv-upd');
      if (t.update) { const q = el('div', 'pv-quote'); q.append(el('p', null, t.update)); if (t.updateAt) q.append(el('time', null, fmtStamp(t.updateAt))); u.append(q); } else { u.textContent = '—'; u.classList.add('pv-nil'); }
      tb.append(tr);
    }
    table.append(tb); const wrap = el('div', 'pv-table-wrap'); wrap.append(table); box.append(wrap); return box;
  }

  /* ---------- client portal logins (owner and partners) ---------- */
  let paEditing = null;
  function renderPortalAdmin() {
    const host = $('#portalList'); host.replaceChildren(); const list = state.portalAccounts || [];
    if (!list.length) { host.append(el('div', 'lane-empty', 'No client logins yet. Use “Add client login” to give a client access to their companies.')); return; }
    const wrap = el('div', 'table-wrap'); const table = el('table', 'table'); const hr = el('tr');
    for (const x of ['Client', 'Login ID', 'Companies', 'Last sign-in', 'Status', '']) hr.append(el('th', null, x));
    const th = el('thead'); th.append(hr); table.append(th); const tb = el('tbody');
    for (const a of list) {
      const tr = el('tr'); const n = el('td'); n.append(el('b', null, a.name)); if (a.email || a.phone) n.append(el('small', 'muted-line', [a.email, a.phone].filter(Boolean).join(' · '))); tr.append(n);
      tr.append(el('td', null, a.username));
      const known = a.clientIds.map(clientById).filter(Boolean), other = a.clientIds.length - known.length;
      const co = el('td', 'pa-cos'); for (const c of known) co.append(el('span', 'chip client', c.name)); if (other) co.append(el('span', 'chip', `+${other} other`)); tr.append(co);
      tr.append(el('td', 'nowrap', a.lastLogin ? fmtStamp(a.lastLogin) : 'Never'));
      tr.append(el('td', null, !a.active ? 'Deactivated' : a.mustChange ? 'Waiting for first sign-in' : 'Active'));
      const ac = el('td', 'acts'); const key = 'pa:' + a.id;
      if (state.confirm === key) ac.append(el('span', null, 'Delete? '), btn('Delete', 'ghost danger', () => paDelete(a)), btn('Keep', 'ghost', () => { state.confirm = null; renderPortalAdmin(); }));
      else {
        ac.append(btn('Edit', 'ghost', () => openPortalAccount(a)), btn('Reset password', 'ghost', () => openPortalAccount(a, true)));
        ac.append(btn(a.active ? 'Deactivate' : 'Activate', 'ghost', () => paPatch(a, { active: !a.active }, a.active ? 'Login deactivated' : 'Login activated')));
        if (a.canDelete) ac.append(btn('Delete', 'ghost danger', () => { state.confirm = key; renderPortalAdmin(); }));
      }
      tr.append(ac); tb.append(tr);
    }
    table.append(tb); wrap.append(table); host.append(wrap);
  }
  async function paPatch(a, body, msg) {
    try { const { account } = await api('PATCH', '/api/portal-accounts/' + a.id, body); state.portalAccounts = state.portalAccounts.map(x => x.id === account.id ? account : x); renderPortalAdmin(); toast(msg); }
    catch (err) { toast(err.message); }
  }
  async function paDelete(a) {
    state.confirm = null;
    try { await api('DELETE', '/api/portal-accounts/' + a.id); state.portalAccounts = state.portalAccounts.filter(x => x.id !== a.id); renderPortalAdmin(); toast('Client login deleted'); }
    catch (err) { toast(err.message); renderPortalAdmin(); }
  }
  function paRenderClients() {
    const q = $('#paSearch').value.trim().toLowerCase(); const box = $('#paClients'); const picked = paEditing.picked;
    box.replaceChildren();
    const cs = state.clients.filter(c => c.active || picked.has(c.id)).sort((a, b) => (picked.has(b.id) - picked.has(a.id)) || a.name.localeCompare(b.name));
    for (const c of cs) {
      if (q && !`${c.name} ${c.code} ${c.ntn}`.toLowerCase().includes(q)) continue;
      const l = el('label'); const i = el('input'); i.type = 'checkbox'; i.checked = picked.has(c.id);
      i.onchange = () => { i.checked ? picked.add(c.id) : picked.delete(c.id); paSelText(); };
      l.append(i, document.createTextNode(' ' + c.name)); if (c.scope === 'intl') { l.append(document.createTextNode(' ')); l.append(el('span', 'chip intl', 'Intl')); }
      box.append(l);
    }
    if (!box.children.length) box.append(el('small', 'muted-line', 'No company matches.'));
    paSelText();
  }
  function paSelText() { const n = [...paEditing.picked].map(clientById).filter(Boolean).map(c => c.name); $('#paSel').textContent = n.length ? 'Ticked: ' + n.join(', ') : 'No company ticked yet.'; }
  function openPortalAccount(a, resetOnly) {
    paEditing = { a, resetOnly, picked: new Set(a ? a.clientIds.filter(id => clientById(id)) : []) };
    $('#paForm').reset(); showErr('#paError');
    $('#paTitle').textContent = resetOnly ? 'Reset password for ' + a.name : a ? 'Edit client login' : 'Add client login';
    $('#paSave').textContent = resetOnly ? 'Reset password' : a ? 'Save changes' : 'Add client login';
    for (const id of ['#paName', '#paLogin', '#paEmail', '#paPhone']) $(id).closest('.row2').hidden = !!resetOnly;
    $('#paSearch').closest('.field').hidden = !!resetOnly;
    $('#paPassWrap').hidden = !!a && !resetOnly; $('#paPass').required = !a || !!resetOnly;
    $('#paHelp').textContent = resetOnly ? 'Give the client this temporary password privately. They will choose their own at next sign-in, and are signed out everywhere now.' : 'They\'ll be asked to choose their own password at first sign-in. They sign in on the same page as your staff.';
    if (a) { $('#paName').value = a.name; $('#paLogin').value = a.username; $('#paEmail').value = a.email; $('#paPhone').value = a.phone; }
    if (!a || resetOnly) $('#paPass').value = tempPassword();
    if (!resetOnly) paRenderClients();
    $('#paDlg').showModal(); (resetOnly ? $('#paPass') : $('#paName')).focus();
  }
  $('#newPortalBtn').onclick = () => openPortalAccount(null);
  $('#paSearch').addEventListener('input', () => paRenderClients());
  $('#paForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('#paError'); const { a, resetOnly, picked } = paEditing; const b = $('#paSave'); b.disabled = true;
    try {
      let body;
      if (resetOnly) body = { password: $('#paPass').value };
      else {
        if (!picked.size && !(a && a.clientIds.some(id => !clientById(id)))) throw new Error('Tick at least one company.');
        body = { name: $('#paName').value.trim(), username: $('#paLogin').value.trim(), email: $('#paEmail').value.trim(), phone: $('#paPhone').value.trim(), clientIds: [...picked] };
        if (!a) body.password = $('#paPass').value;
      }
      const r = a ? await api('PATCH', '/api/portal-accounts/' + a.id, body) : await api('POST', '/api/portal-accounts', body);
      state.portalAccounts = a ? state.portalAccounts.map(x => x.id === r.account.id ? r.account : x) : [...state.portalAccounts, r.account].sort((x, y) => x.name.localeCompare(y.name));
      $('#paDlg').close(); renderPortalAdmin();
      toast(resetOnly ? 'Password reset. Share it privately.' : a ? 'Client login saved' : `Client login added. Login ID: ${r.account.username}`);
    } catch (err) { showErr('#paError', err.message); }
    finally { b.disabled = false; }
  });

  document.querySelectorAll('dialog [data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
  $('#clientDlg').addEventListener('close', () => { afterClientSave = null; });
  boot();
})();

