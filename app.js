import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import { initializeAppCheck, ReCaptchaV3Provider } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app-check.js';
import {
  getDatabase,
  ref,
  get,
  set,
  onValue,
  runTransaction
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-database.js';

const firebaseConfig = {
  apiKey: "AIzaSyD1wn5hRSpNDG5WEgl2UWxkIXGGDYJMbaI",
  authDomain: "vacation-allowance.firebaseapp.com",
  databaseURL: "https://vacation-allowance-default-rtdb.firebaseio.com",
  projectId: "vacation-allowance",
  storageBucket: "vacation-allowance.firebasestorage.app",
  messagingSenderId: "71166046768",
  appId: "1:71166046768:web:4dfbff8dfead094ef473f5"
};

const RECAPTCHA_SITE_KEY = '6LeAmEMuAAAAANz-mgpw9W3y-SfDKNb-Wi5u61dZ';

const firebaseApp = initializeApp(firebaseConfig);
initializeAppCheck(firebaseApp, {
  provider: new ReCaptchaV3Provider(RECAPTCHA_SITE_KEY),
  isTokenAutoRefreshEnabled: true
});
const db = getDatabase(firebaseApp);

const SESSION_KEY = 'disney_allowance_session_v2';
const LEGACY_SESSION_KEY = 'disney_allowance_locked_session_v1';
const QUEUE_KEY = 'disney_allowance_pending_queue_v2';
const UI_KEY = 'disney_allowance_ui_v1';
const PBKDF2_ITERATIONS = 100000;
const MAX_KIDS = 6;

const TRIP_ICONS = ['✈️', '🏰', '🚢', '🏖️', '🏔️', '🎢', '🏕️', '🌴'];
const ACCENTS = {
  sky:     { hex: '#38bdf8', ink: '#082f49', soft: 'rgba(56, 189, 248, 0.16)' },
  emerald: { hex: '#34d399', ink: '#022c22', soft: 'rgba(52, 211, 153, 0.16)' },
  purple:  { hex: '#a78bfa', ink: '#2e1065', soft: 'rgba(167, 139, 250, 0.16)' },
  coral:   { hex: '#fb7185', ink: '#4c0519', soft: 'rgba(251, 113, 133, 0.16)' },
  amber:   { hex: '#fbbf24', ink: '#451a03', soft: 'rgba(251, 191, 36, 0.16)' }
};

let gateMode = 'join';
let session = null; // { roomId, role: 'adult' | 'kid', auth, tracker }
let uiState = { activeTab: 'kid1', entryMode: 'spend' };
let unsubscribeRoom = null;
let isFlushing = false;
let lastUndo = null;
let knownBonusIds = new Set();
let lastRenderedTab = null;
let lastRenderedSig = '';
let summaryOpen = false;
let pendingSplitDelete = null;
let editPartners = [];

let pickerState = {
  create: { icon: '✈️', color: 'sky' },
  settings: { icon: '✈️', color: 'sky' }
};

const toCents = (n) => Math.round((Number(n) || 0) * 100);
const fromCents = (c) => c / 100;
const getCurrency = () => (session && session.tracker && session.tracker.currency) || '$';
const fmt = (n) => getCurrency() + Number(n || 0).toFixed(2);
const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function parseNonNegNumber(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function applyTheme(accentKey) {
  const theme = ACCENTS[accentKey] || ACCENTS.sky;
  const root = document.documentElement.style;
  root.setProperty('--accent', theme.hex);
  root.setProperty('--accent-ink', theme.ink);
  root.setProperty('--accent-soft', theme.soft);
}

function renderPickers(scope) {
  const iconEl = document.getElementById(scope === 'create' ? 'createIconPicker' : 'setIconPicker');
  const colorEl = document.getElementById(scope === 'create' ? 'createColorPicker' : 'setColorPicker');
  if (iconEl) {
    iconEl.innerHTML = TRIP_ICONS.map(ic => `
      <button type="button" class="icon-pick ${pickerState[scope].icon === ic ? 'selected' : ''}"
        data-action="pick-icon" data-scope="${scope}" data-val="${ic}">${ic}</button>
    `).join('');
  }
  if (colorEl) {
    colorEl.innerHTML = Object.entries(ACCENTS).map(([key, val]) => `
      <button type="button" class="swatch-pick ${pickerState[scope].color === key ? 'selected' : ''}"
        style="background:${val.hex};" aria-label="${key}"
        data-action="pick-color" data-scope="${scope}" data-val="${key}"></button>
    `).join('');
  }
}

function makeRosterRowHtml(scope, kidId, name, customDaily, canRemove) {
  const cur = scope === 'create'
    ? (document.getElementById('createCurrency')?.value || '$')
    : (document.getElementById('setCurrency')?.value || getCurrency());
  const dailyVal = (customDaily !== null && customDaily !== undefined && customDaily !== '') ? customDaily : '';
  return `
    <div class="roster-row" data-kid-id="${esc(kidId || '')}">
      <input type="text" class="roster-name" placeholder="Kid name" value="${esc(name || '')}" required />
      <input type="number" class="roster-daily" placeholder="${esc(cur)} default" min="0" step="1" value="${esc(dailyVal)}" />
      <button type="button" class="mini-btn" data-action="remove-roster-row" data-scope="${scope}" ${canRemove ? '' : 'disabled style="opacity:0.35;"'} aria-label="Remove kid">✕</button>
    </div>`;
}

function syncRosterRemoveButtons(scope) {
  const container = document.getElementById(scope === 'create' ? 'createRoster' : 'settingsRoster');
  if (!container) return;
  const rows = container.querySelectorAll('.roster-row');
  rows.forEach(row => {
    const btn = row.querySelector('[data-action="remove-roster-row"]');
    if (btn) {
      btn.disabled = rows.length <= 1;
      btn.style.opacity = rows.length <= 1 ? '0.35' : '1';
    }
  });
}

function populateRoster(scope, entries) {
  const container = document.getElementById(scope === 'create' ? 'createRoster' : 'settingsRoster');
  if (!container) return;
  const canRemove = entries.length > 1;
  container.innerHTML = entries.map(e =>
    makeRosterRowHtml(scope, e.id, e.name, e.dailyAllowance, canRemove)
  ).join('');
  syncRosterRemoveButtons(scope);
}

function readRoster(scope) {
  const container = document.getElementById(scope === 'create' ? 'createRoster' : 'settingsRoster');
  if (!container) return [];
  const rows = [...container.querySelectorAll('.roster-row')];
  return rows.map((row, idx) => {
    const id = row.dataset.kidId || ('kid_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 5));
    const name = row.querySelector('.roster-name')?.value.trim() || `Kid ${idx + 1}`;
    const rawDaily = row.querySelector('.roster-daily')?.value;
    const dailyAllowance = (rawDaily !== '' && rawDaily !== null && rawDaily !== undefined)
      ? parseNonNegNumber(rawDaily, null)
      : null;
    return { id, name, dailyAllowance };
  });
}

function getKidOrder(tracker) {
  const kidsMap = tracker.kids || {};
  const order = Array.isArray(tracker.kidOrder)
    ? tracker.kidOrder.filter(k => kidsMap[k])
    : [];
  Object.keys(kidsMap).forEach(k => {
    if (!order.includes(k)) order.push(k);
  });
  return order;
}

function getKidDailyAllowance(tracker, kidKey) {
  const kid = tracker.kids[kidKey];
  if (kid && kid.dailyAllowance !== null && kid.dailyAllowance !== undefined && kid.dailyAllowance !== '') {
    const n = Number(kid.dailyAllowance);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return parseNonNegNumber(tracker.dailyAllowance, 25);
}

function todayLocalStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`; }  function computeAutoDay(startDateStr, totalDays) { if (!startDateStr) return null; const parts = startDateStr.split('-').map(Number); if (parts.length !== 3) return null; const start = new Date(parts[0], parts[1] - 1, parts[2]); const now = new Date(); const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const diff = Math.floor((today - start) / 86400000) + 1; return Math.min(totalDays, Math.max(1, diff)); }  function applyAutoDayIfNeeded(tracker) { if (!tracker.tripStartDate) return false; const today = todayLocalStr(); if (tracker.dayOverrideDate === today) return false; const autoDay = computeAutoDay(tracker.tripStartDate, tracker.totalDays); if (autoDay && autoDay !== tracker.currentDay) { tracker.currentDay = autoDay; return true; } return false; }  function makeBlankTracker() { return { tripName: 'Vacation Allowance', tripIcon: '✈️', accentColor: 'sky', currency: '$', budgetMode: 'daily', allowBorrow: true, dailyAllowance: 25, totalDays: 6, currentDay: 1, tripStartDate: '', dayOverrideDate: '', kidOrder: ['kid1', 'kid2'], kids: { kid1: { id: 'kid1', name: 'Kid 1', dailyAllowance: null, transactions: [] }, kid2: { id: 'kid2', name: 'Kid 2', dailyAllowance: null, transactions: [] } } }; }  function normalizeTx(t, fallbackDay) { const validTypes = ['spend', 'bonus', 'gift']; const tx = { id: t.id \vert{}\vert{} ('tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)), type: validTypes.includes(t.type) ? t.type : 'spend', amount: Number(t.amount) \vert{}\vert{} 0, note: t.note \vert{}\vert{} '', day: Number(t.day) \vert{}\vert{} fallbackDay \vert{}\vert{} 1, timeLabel: t.timeLabel \vert{}\vert{} t.timestamp \vert{}\vert{} '', createdAt: Number(t.createdAt) \vert{}\vert{} 0, borrowed: Boolean(t.borrowed) }; if (t.splitGroupId) tx.splitGroupId = String(t.splitGroupId); return tx; }  function recomputeBorrowedFlags(tracker, kidKey) { const list = tracker.kids[kidKey]?.transactions; if (!Array.isArray(list)) return; const isLump = tracker.budgetMode === 'lump'; const dailyCents = toCents(getKidDailyAllowance(tracker, kidKey)); const order = list .map((t, idx) => ({ t, idx })) .sort((a, b) => ((a.t.day \vert{}\vert{} 1) - (b.t.day \vert{}\vert{} 1)) \vert{}\vert{} ((a.t.createdAt \vert{}\vert{} 0) - (b.t.createdAt \vert{}\vert{} 0)) \vert{}\vert{} (a.idx - b.idx) );  let spentCents = 0, bonusCents = 0, giftCents = 0; order.forEach(({ t }) => { const amtCents = toCents(t.amount); const unlockedCents = isLump ? dailyCents * tracker.totalDays : dailyCents * (Number(t.day) \vert{}\vert{} 1); if (t.type === 'bonus') { bonusCents += amtCents; t.borrowed = false; } else if (t.type === 'gift') { giftCents += amtCents; t.borrowed = false; } else { spentCents += amtCents; t.borrowed = !isLump && (unlockedCents + bonusCents + giftCents - spentCents) < 0; } }); }  function recomputeAllBorrowed(tracker) { getKidOrder(tracker).forEach(k => recomputeBorrowedFlags(tracker, k)); }  function normalizeTracker(parsed) { if (parsed && parsed.kids && typeof parsed.kids === 'object' && Object.keys(parsed.kids).length) { const totalDays = Math.max(1, Number(parsed.totalDays) \vert{}\vert{} 6); const curDay = Math.min(totalDays, Math.max(1, Number(parsed.currentDay) \vert{}\vert{} 1)); const rawOrder = Array.isArray(parsed.kidOrder) ? parsed.kidOrder.filter(k => parsed.kids[k]) : []; Object.keys(parsed.kids).forEach(k => { if (!rawOrder.includes(k)) rawOrder.push(k); });  const kids = {}; rawOrder.forEach((k, idx) => { const rawKid = parsed.kids[k] \vert{}\vert{} {}; const customDaily = (rawKid.dailyAllowance !== null && rawKid.dailyAllowance !== undefined && rawKid.dailyAllowance !== '') ? parseNonNegNumber(rawKid.dailyAllowance, null) : null; kids[k] = { id: k, name: rawKid.name \vert{}\vert{} `Kid ${idx + 1}`,
        dailyAllowance: customDaily,
        transactions: Array.isArray(rawKid.transactions)
          ? rawKid.transactions.map(t => normalizeTx(t, curDay))
          : []
      };
    });

    return {
      tripName: parsed.tripName || 'Vacation Allowance',
      tripIcon: parsed.tripIcon || '✈️',
      accentColor: ACCENTS[parsed.accentColor] ? parsed.accentColor : 'sky',
      currency: parsed.currency || '$',
      budgetMode: parsed.budgetMode === 'lump' ? 'lump' : 'daily',
      allowBorrow: parsed.allowBorrow !== false,
      dailyAllowance: parseNonNegNumber(parsed.dailyAllowance, 25),
      totalDays,
      currentDay: curDay,
      tripStartDate: parsed.tripStartDate || '',
      dayOverrideDate: parsed.dayOverrideDate || '',
      kidOrder: rawOrder,
      kids
    };
  }
  if (parsed && parsed.settings && Array.isArray(parsed.transactions)) {
    const k1Name = parsed.settings.kid1 || 'Kid 1';
    const k2Name = parsed.settings.kid2 || 'Kid 2';
    const totalDays = Math.max(1, Number(parsed.settings.totalDays) || 6);
    const curDay = Math.min(totalDays, Math.max(1, Number(parsed.settings.currentDay) || 1));
    const k1Tx = [], k2Tx = [];
    [...parsed.transactions].reverse().forEach(t => {
      const item = normalizeTx(t, curDay);
      if (t.kid === k2Name) k2Tx.push(item);
      else k1Tx.push(item);
    });
    return {
      tripName: 'Vacation Allowance',
      tripIcon: '✈️',
      accentColor: 'sky',
      currency: '$',
      budgetMode: 'daily',
      allowBorrow: true,
      dailyAllowance: parseNonNegNumber(parsed.settings.dailyAllowance, 25),
      totalDays,
      currentDay: curDay,
      tripStartDate: '',
      dayOverrideDate: '',
      kidOrder: ['kid1', 'kid2'],
      kids: {
        kid1: { id: 'kid1', name: k1Name, dailyAllowance: null, transactions: k1Tx },
        kid2: { id: 'kid2', name: k2Name, dailyAllowance: null, transactions: k2Tx }
      }
    };
  }
  throw new Error('Unrecognized backup structure');
}

function normalizeRoomId(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

function roomRef(roomId) {
  return ref(db, `rooms/${roomId}`); }  function randomSalt() { const arr = new Uint8Array(16); crypto.getRandomValues(arr); return Array.from(arr, b => b.toString(16).padStart(2, '0')).join(''); }  async function deriveHash(salt, password, kdf) { const enc = new TextEncoder(); if (kdf === 'pbkdf2') { const keyMaterial = await crypto.subtle.importKey( 'raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'] ); const bits = await crypto.subtle.deriveBits( { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, keyMaterial, 256 ); return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join(''); } const buf = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`)); return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join(''); }  function cleanJsonString(raw) { return String(raw \vert{}\vert{} '') .replace(/^\uFEFF/, '') .replace(/[\u201C\u201D]/g, '"') .replace(/[\u2018\u2019]/g, "'") .replace(/,\s*([}\]])/g, '$1') .trim(); }  function saveUiState() { try { localStorage.setItem(UI_KEY, JSON.stringify(uiState)); } catch (_) {} }  function loadUiState() { try { const raw = localStorage.getItem(UI_KEY); if (raw) { const parsed = JSON.parse(raw); if (parsed.activeTab) uiState.activeTab = parsed.activeTab === 'both' ? 'all' : parsed.activeTab; if (parsed.entryMode) uiState.entryMode = parsed.entryMode; } } catch (_) {} }  function ensureValidActiveTab() { if (!session) return; const order = getKidOrder(session.tracker); if (uiState.activeTab === 'both') uiState.activeTab = 'all'; if (uiState.activeTab === 'all' && order.length > 1) return; if (!session.tracker.kids[uiState.activeTab]) { uiState.activeTab = order[0] \vert{}\vert{} 'kid1'; saveUiState(); } }  function saveSession() { try { if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session)); else localStorage.removeItem(SESSION_KEY); } catch (_) {} }  function getQueue() { try { const raw = localStorage.getItem(QUEUE_KEY); return raw ? JSON.parse(raw) : []; } catch (_) { return []; } }  function setQueue(q) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (_) {} }  function setStatus(text, dotClass) { const el = document.getElementById('syncStatus'); const dot = document.getElementById('syncDot'); if (el) el.textContent = text; if (dot) dot.className = 'dot ' + (dotClass \vert{}\vert{} ''); }  function toast(msg, undoAction) { const el = document.getElementById('toast'); if (!el) return; clearTimeout(window._toastTimer); if (undoAction) { lastUndo = undoAction; el.innerHTML = `<span>${esc(msg)}</span><button class="toast-undo" data-action="undo-delete">Undo</button>`;
    window._toastTimer = setTimeout(() => { el.classList.add('hidden'); lastUndo = null; }, 5500);
  } else {
    lastUndo = null;
    el.textContent = msg;
    window._toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }
  el.classList.remove('hidden');
}

function triggerBonusCelebration(kidName, amount) {
  const el = document.createElement('div');
  el.className = 'bonus-banner';
  el.textContent = `⭐ ${kidName} earned +${fmt(amount)} bonus!`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2900);
}

function snapshotBonusIds(tracker) {
  const ids = new Set();
  getKidOrder(tracker).forEach(k => {
    (tracker.kids[k]?.transactions || []).forEach(t => {
      if (t.type === 'bonus') ids.add(t.id);
    });
  });
  return ids;
}

function findSplitPartners(kidKey, tx) {
  if (!tx || !tx.splitGroupId) return [];
  const partners = [];
  getKidOrder(session.tracker).forEach(k => {
    if (k === kidKey) return;
    const match = (session.tracker.kids[k]?.transactions || [])
      .find(t => t.splitGroupId === tx.splitGroupId);
    if (match) partners.push({ kidKey: k, tx: match });
  });
  return partners;
}

function applyMutationToState(state, mut) {
  const tracker = state.tracker;
  if (mut.type === 'ADD_TX') {
    const kid = tracker.kids[mut.kidKey];
    if (kid && !kid.transactions.some(t => t.id === mut.tx.id)) {
      kid.transactions.push({ ...mut.tx });
      recomputeBorrowedFlags(tracker, mut.kidKey);
    }
  } else if (mut.type === 'ADD_SPLIT_TX') {
    const entries = Array.isArray(mut.entries)
      ? mut.entries
      : [
          ...(mut.tx1 ? [{ kidKey: 'kid1', tx: mut.tx1 }] : []),
          ...(mut.tx2 ? [{ kidKey: 'kid2', tx: mut.tx2 }] : [])
        ];
    entries.forEach(({ kidKey, tx }) => {
      const kid = tracker.kids[kidKey];
      if (kid && !kid.transactions.some(t => t.id === tx.id)) {
        kid.transactions.push({ ...tx });
      }
    });
    recomputeAllBorrowed(tracker);
  } else if (mut.type === 'EDIT_TX') {
    const targets = Array.isArray(mut.targets)
      ? mut.targets
      : [{ kidKey: mut.kidKey, txId: mut.txId, updates: mut.updates }];
    targets.forEach(({ kidKey, txId, updates }) => {
      const kid = tracker.kids[kidKey];
      if (!kid) return;
      const idx = kid.transactions.findIndex(t => t.id === txId);
      if (idx !== -1) kid.transactions[idx] = { ...kid.transactions[idx], ...updates };
    });
    recomputeAllBorrowed(tracker);
  } else if (mut.type === 'DELETE_TX') {
    const targets = Array.isArray(mut.targets) ? mut.targets : [{ kidKey: mut.kidKey, txId: mut.txId }];
    targets.forEach(({ kidKey, txId }) => {
      if (tracker.kids[kidKey]) {
        tracker.kids[kidKey].transactions = tracker.kids[kidKey].transactions.filter(t => t.id !== txId);
      }
    });
    recomputeAllBorrowed(tracker);
  } else if (mut.type === 'RESTORE_TX') {
    const items = Array.isArray(mut.items) ? mut.items : [{ kidKey: mut.kidKey, tx: mut.tx }];
    items.forEach(({ kidKey, tx }) => {
      const kid = tracker.kids[kidKey];
      if (kid && !kid.transactions.some(t => t.id === tx.id)) {
        kid.transactions.push({ ...tx });
      }
    });
    recomputeAllBorrowed(tracker);
  } else if (mut.type === 'SET_DAY') {
    tracker.currentDay = mut.currentDay;
    if (mut.dayOverrideDate !== undefined) tracker.dayOverrideDate = mut.dayOverrideDate;
  } else if (mut.type === 'UPDATE_SETTINGS') {
    const s = mut.settings;
    tracker.tripName = s.tripName;
    tracker.tripIcon = s.tripIcon;
    tracker.accentColor = s.accentColor;
    tracker.currency = s.currency;
    tracker.budgetMode = s.budgetMode;
    tracker.allowBorrow = s.allowBorrow;
    tracker.dailyAllowance = s.dailyAllowance;
    tracker.totalDays = s.totalDays;
    tracker.currentDay = s.currentDay;
    tracker.tripStartDate = s.tripStartDate;
    tracker.dayOverrideDate = s.dayOverrideDate;

    if (Array.isArray(s.roster) && s.roster.length) {
      const nextKids = {};
      const nextOrder = [];
      s.roster.forEach(entry => {
        const prev = tracker.kids[entry.id];
        nextOrder.push(entry.id);
        nextKids[entry.id] = {
          id: entry.id,
          name: entry.name,
          dailyAllowance: entry.dailyAllowance,
          transactions: prev ? prev.transactions : []
        };
      });
      tracker.kidOrder = nextOrder;
      tracker.kids = nextKids;
    }

    if (mut.auth) state.auth = mut.auth;
    recomputeAllBorrowed(tracker);
  } else if (mut.type === 'IMPORT_TRACKER') {
    state.tracker = normalizeTracker(mut.tracker);
    recomputeAllBorrowed(state.tracker);
  }
}

async function enqueueMutation(mut) {
  if (!session || session.role !== 'adult') return;
  const mutId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  applyMutationToState(session, mut);
  saveSession();
  render(true);

  const q = getQueue();
  q.push({ mutId, roomId: session.roomId, mut });
  setQueue(q);
  await flushQueue();
}

async function flushQueue() {
  if (!session || session.role !== 'adult' || isFlushing) return;
  const roomQ = getQueue().filter(item => item.roomId === session.roomId);
  if (!roomQ.length) return;

  isFlushing = true;
  let succeeded = false;
  setStatus(`Saving ${session.roomId}...`, 'warn');  try { const flushedIds = new Set(roomQ.map(item => item.mutId)); const hasDayMut = roomQ.some(i => i.mut.type === 'SET_DAY' \vert{}\vert{} i.mut.type === 'UPDATE_SETTINGS');  const txResult = await runTransaction(roomRef(session.roomId), (remote) => { if (remote === null) return remote; if (!remote.auth) return; // abort  const merged = { auth: remote.auth, tracker: normalizeTracker(remote.tracker \vert{}\vert{} makeBlankTracker()) }; if (!hasDayMut) applyAutoDayIfNeeded(merged.tracker); roomQ.forEach(item => applyMutationToState(merged, item.mut));  return { updatedAt: Date.now(), auth: merged.auth, tracker: merged.tracker }; });  const finalVal = txResult.snapshot.val(); if (!txResult.committed \vert{}\vert{} !finalVal \vert{}\vert{} !finalVal.auth) { throw new Error('Room missing or transaction aborted'); }  succeeded = true;  const remainingAll = getQueue().filter(item => !flushedIds.has(item.mutId)); setQueue(remainingAll);  const committedState = { auth: finalVal.auth, tracker: normalizeTracker(finalVal.tracker \vert{}\vert{} makeBlankTracker()) }; const newlyQueuedForRoom = remainingAll.filter(item => item.roomId === session.roomId); newlyQueuedForRoom.forEach(item => applyMutationToState(committedState, item.mut));  session.auth = committedState.auth; session.tracker = committedState.tracker; saveSession(); render();  if (!newlyQueuedForRoom.length) { setStatus(`Room ${session.roomId} • Adult View (Live)`, 'live');
    }
  } catch (_) {
    const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
    setStatus(`Room ${session.roomId} • Offline (${pendingCount} queued)`, 'warn'); } finally { isFlushing = false; if (succeeded && session && getQueue().some(i => i.roomId === session.roomId)) { flushQueue(); } } }  async function persistAutoDayIfAdult(changed) { if (changed && session && session.role === 'adult') { await enqueueMutation({ type: 'SET_DAY', currentDay: session.tracker.currentDay, dayOverrideDate: '' }); } }  function stopRealtimeSync() { if (typeof unsubscribeRoom === 'function') { unsubscribeRoom(); unsubscribeRoom = null; } }  function startRealtimeSync() { stopRealtimeSync(); if (!session) return; const activeRoomId = session.roomId;  unsubscribeRoom = onValue( roomRef(activeRoomId), (snapshot) => { if (!session \vert{}\vert{} session.roomId !== activeRoomId) return; const data = snapshot.val(); if (!data \vert{}\vert{} !data.auth) { lockApp(activeRoomId); return; }  const prevBonus = knownBonusIds; const incomingTracker = normalizeTracker(data.tracker \vert{}\vert{} makeBlankTracker()); const autoChanged = applyAutoDayIfNeeded(incomingTracker);  const pending = getQueue().filter(i => i.roomId === activeRoomId); const merged = { auth: data.auth, tracker: incomingTracker }; pending.forEach(item => applyMutationToState(merged, item.mut));  if (session.role === 'kid') { getKidOrder(merged.tracker).forEach(k => { (merged.tracker.kids[k]?.transactions \vert{}\vert{} []).forEach(t => { if (t.type === 'bonus' && !prevBonus.has(t.id)) { triggerBonusCelebration(merged.tracker.kids[k].name, t.amount); } }); }); } knownBonusIds = snapshotBonusIds(merged.tracker);  session.auth = merged.auth; session.tracker = merged.tracker; saveSession(); render();  const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View'; if (pending.length) { setStatus(`Room ${activeRoomId} • Offline (${pending.length} queued)`, 'warn'); } else { setStatus(`Room ${activeRoomId} • ${roleLabel} (Live)`, 'live'); }  if (autoChanged && !pending.length) persistAutoDayIfAdult(true); }, () => { if (!session \vert{}\vert{} session.roomId !== activeRoomId) return; const pendingCount = getQueue().filter(i => i.roomId === activeRoomId).length; setStatus( pendingCount ? `Room ${activeRoomId} • Offline (${pendingCount} queued)` : `Room ${activeRoomId} • Reconnecting...`,
        'warn'
      );
    }
  );
}

async function pullTrackerFromCloud(showMsg) {
  if (!session) return;
  setStatus(`Syncing ${session.roomId}...`, 'warn'); try { if (session.role === 'adult') await flushQueue(); const snap = await get(roomRef(session.roomId)); const data = snap.val(); if (!data \vert{}\vert{} !data.auth) { lockApp(session.roomId); return; } const incomingTracker = normalizeTracker(data.tracker \vert{}\vert{} makeBlankTracker()); const autoChanged = applyAutoDayIfNeeded(incomingTracker);  const pending = getQueue().filter(i => i.roomId === session.roomId); const merged = { auth: data.auth, tracker: incomingTracker }; pending.forEach(item => applyMutationToState(merged, item.mut));  session.auth = merged.auth; session.tracker = merged.tracker; knownBonusIds = snapshotBonusIds(session.tracker); saveSession(); render();  const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View'; if (pending.length) { setStatus(`Room ${session.roomId} • Offline (${pending.length} queued)`, 'warn'); } else { setStatus(`Room ${session.roomId} • ${roleLabel} (Live)`, 'live'); if (autoChanged) await persistAutoDayIfAdult(true); } if (showMsg) toast('Synced room ' + session.roomId); } catch (err) { const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length; setStatus( pendingCount ? `Room ${session.roomId} • Offline (${pendingCount} queued)` : `Room ${session.roomId} • Offline cache`,
      'err'
    );
    if (showMsg) toast('Sync error: ' + (err?.message || 'Could not reach database'));
  }
}

function lockApp(prefillRoom) {
  stopRealtimeSync();
  session = null;
  lastRenderedSig = '';
  lastRenderedTab = null;
  applyTheme('sky');
  document.title = 'Vacation Allowance Tracker';
  saveSession();
  try { sessionStorage.removeItem(LEGACY_SESSION_KEY); } catch (_) {}
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('settingsModal').classList.add('hidden');
  document.getElementById('editTxModal').classList.add('hidden');
  document.getElementById('splitDelModal').classList.add('hidden');
  document.getElementById('authGate').classList.remove('hidden');
  document.getElementById('gatePassword').value = '';
  document.getElementById('createAdultPass').value = '';
  document.getElementById('createKidPass').value = '';
  document.getElementById('gateError').classList.add('hidden');
  if (prefillRoom) document.getElementById('gateRoomId').value = prefillRoom;
}

function showGateError(msg) {
  const el = document.getElementById('gateError');
  el.textContent = msg;
  el.classList.remove('hidden');
}

async function handleJoinRoom(roomId, password) {
  const snap = await get(roomRef(roomId));
  const data = snap.val();
  if (!data || !data.auth || (!data.auth.salt && !data.auth.adultSalt)) {
    throw new Error('Room not found. Switch to "Create New Room" to start one.');
  }

  const adultSalt = data.auth.adultSalt || data.auth.salt;
  const adultKdf = data.auth.adultKdf || 'sha256';
  const kidSalt = data.auth.kidSalt || data.auth.salt;
  const kidKdf = data.auth.kidKdf || 'sha256';

  let role = null;
  if (data.auth.adultHash && (await deriveHash(adultSalt, password, adultKdf)) === data.auth.adultHash) role = 'adult';
  else if (data.auth.kidHash && (await deriveHash(kidSalt, password, kidKdf)) === data.auth.kidHash) role = 'kid';

  if (!role) throw new Error('Incorrect password for room ' + roomId);

  const tracker = normalizeTracker(data.tracker || makeBlankTracker());
  const autoChanged = applyAutoDayIfNeeded(tracker);
  session = { roomId, role, auth: data.auth, tracker };
  knownBonusIds = snapshotBonusIds(tracker);
  saveSession();
  enterUnlockedApp();
  if (autoChanged) await persistAutoDayIfAdult(true);
  toast(`Unlocked ${roomId} (${role === 'adult' ? 'Adult View' : 'Kid View'})`); }  async function handleCreateRoom(roomId, adultPass, kidPass) { if (adultPass.length < 4 \vert{}\vert{} kidPass.length < 4) { throw new Error('Both Adult and Kid passwords must be at least 4 characters.'); } if (adultPass === kidPass) { throw new Error('Adult and Kid passwords must be different.'); }  const roster = readRoster('create'); if (!roster.length) throw new Error('Add at least one kid.');  const checkSnap = await get(roomRef(roomId)); const existing = checkSnap.val(); if (existing && existing.auth) { throw new Error('Room ' + roomId + ' already exists. Use "Join Existing Room".'); }  const adultSalt = randomSalt(); const kidSalt = randomSalt(); const auth = { salt: adultSalt, adultSalt, adultKdf: 'pbkdf2', kidSalt, kidKdf: 'pbkdf2', adultHash: await deriveHash(adultSalt, adultPass, 'pbkdf2'), kidHash: await deriveHash(kidSalt, kidPass, 'pbkdf2') };  const totalDays = Math.max(1, Number(document.getElementById('createDays').value) \vert{}\vert{} 6); const dailyAllowance = parseNonNegNumber(document.getElementById('createDaily').value, 25); const tripStartDate = document.getElementById('createStartDate').value \vert{}\vert{} ''; const kids = {}; const kidOrder = []; roster.forEach((entry, idx) => { const id = 'kid' + (idx + 1); kidOrder.push(id); kids[id] = { id, name: entry.name, dailyAllowance: entry.dailyAllowance, transactions: [] }; });  const tracker = { tripName: document.getElementById('createTripName').value.trim() \vert{}\vert{} 'Vacation Allowance', tripIcon: pickerState.create.icon \vert{}\vert{} '✈️', accentColor: pickerState.create.color \vert{}\vert{} 'sky', currency: document.getElementById('createCurrency').value \vert{}\vert{} '$', budgetMode: document.getElementById('createBudgetMode').value === 'lump' ? 'lump' : 'daily', allowBorrow: document.getElementById('createAllowBorrow').checked, dailyAllowance, totalDays, currentDay: computeAutoDay(tripStartDate, totalDays) \vert{}\vert{} 1, tripStartDate, dayOverrideDate: '', kidOrder, kids };  await set(roomRef(roomId), { updatedAt: Date.now(), auth, tracker });  session = { roomId, role: 'adult', auth, tracker }; uiState.activeTab = kidOrder[0]; saveUiState(); knownBonusIds = new Set(); saveSession(); enterUnlockedApp(); toast('Created & unlocked room ' + roomId); }  function enterUnlockedApp() { document.getElementById('authGate').classList.add('hidden'); document.getElementById('appShell').classList.remove('hidden'); const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View'; setStatus(`Room ${session.roomId} • ${roleLabel}`, 'live'); render(true); startRealtimeSync(); if (session.role === 'adult') flushQueue(); }  function calcStats(kidKey) { const { totalDays, currentDay, budgetMode } = session.tracker; const kidDaily = getKidDailyAllowance(session.tracker, kidKey); const dailyCents = toCents(kidDaily); const baseCapCents = dailyCents * totalDays; const unlockedCents = budgetMode === 'lump' ? baseCapCents : dailyCents * currentDay; let spentCents = 0, bonusCents = 0, giftCents = 0;  (session.tracker.kids[kidKey]?.transactions \vert{}\vert{} []).forEach(t => { const c = toCents(t.amount); if (t.type === 'bonus') bonusCents += c; else if (t.type === 'gift') giftCents += c; else spentCents += c; });  const availableTodayCents = (unlockedCents + bonusCents + giftCents) - spentCents; const borrowedCents = Math.max(0, -availableTodayCents); const totalRemainingCents = (baseCapCents + bonusCents + giftCents) - spentCents;  return { kidDaily, unlocked: fromCents(unlockedCents), baseCap: fromCents(baseCapCents), spent: fromCents(spentCents), bonus: fromCents(bonusCents), gift: fromCents(giftCents), availableToday: fromCents(availableTodayCents), borrowed: fromCents(borrowedCents), totalRemaining: fromCents(totalRemainingCents) }; }  function calcProgressPct(st) { const pool = st.baseCap + st.bonus + st.gift; if (pool <= 0) return 0; return Math.max(0, Math.min(100, (st.totalRemaining / pool) * 100)); }  function progressClass(pct) { if (pct <= 20) return 'low'; if (pct <= 50) return 'mid'; return ''; }  function getSelectedSplitKids() { const boxes = [...document.querySelectorAll('.split-kid-cb')]; if (!boxes.length) return getKidOrder(session.tracker); return boxes.filter(b => b.checked).map(b => b.value); }  function getSplitShares(totalCents, kidKeys) { const n = kidKeys.length; if (!n) return []; const existingGroups = new Set(); getKidOrder(session.tracker).forEach(k => { (session.tracker.kids[k]?.transactions \vert{}\vert{} []).forEach(t => { if (t.splitGroupId) existingGroups.add(t.splitGroupId); }); }); const base = Math.floor(totalCents / n); const rem = totalCents \% n; const offset = existingGroups.size \% n; const shares = new Array(n).fill(base); for (let i = 0; i < rem; i++) { shares[(offset + i) \% n] += 1; } return shares; }  function checkSplitValidation(totalCents, selectedKids) { if (!selectedKids.length) { return { valid: false, status: 'nokids', shares: [], message: 'Select at least one kid to split with.' }; } if (totalCents <= 0) return { valid: false, status: 'empty', shares: [], message: '' };  const shares = getSplitShares(totalCents, selectedKids); const isLump = session.tracker.budgetMode === 'lump'; const allowBorrow = session.tracker.allowBorrow !== false; const nextDay = session.tracker.currentDay + 1;  const over = []; const blocked = []; const borrows = [];  selectedKids.forEach((kKey, i) => { const share = shares[i]; const st = calcStats(kKey); const name = session.tracker.kids[kKey].name; const availCents = toCents(st.availableToday);  if (share > toCents(st.totalRemaining)) { over.push(`${name} (${fmt(st.totalRemaining)} left)`); } else if (!isLump && share > availCents) { if (!allowBorrow) { blocked.push(`${name} (${fmt(Math.max(0, st.availableToday))} today)`); } else { const borrowAmt = share - Math.max(0, availCents); const dailyCents = toCents(st.kidDaily); const newBorrowed = toCents(st.borrowed) + borrowAmt; const nextStart = Math.max(0, dailyCents - newBorrowed); const nextPart = nextDay <= session.tracker.totalDays ? ` (Day ${nextDay} starts at ${fmt(fromCents(nextStart))})` : ''; borrows.push(`${name} borrows ${fmt(fromCents(borrowAmt))}${nextPart}`);
      }
    }
  });

  if (over.length) {
    return { valid: false, status: 'exceeds', shares, message: `Exceeds total trip remaining for ${over.join(', ')}.` };
  }
  if (blocked.length) {
    return { valid: false, status: 'exceeds', shares, message: `Borrowing ahead is turned off. Exceeds today's balance for ${blocked.join(', ')}.` }; } if (borrows.length) { return { valid: true, status: 'borrow', shares, message: `${borrows.join('; ')}. Adult approve?` };
  }
  return { valid: true, status: 'ok', shares, message: '' };
}

function renderSummary(filterKey) {
  const keys = filterKey ? [filterKey] : getKidOrder(session.tracker);
  let totalSpent = 0, totalBonus = 0, totalGift = 0, totalLeft = 0;
  const byDay = {};

  keys.forEach(k => {
    const st = calcStats(k);
    totalSpent += toCents(st.spent);
    totalBonus += toCents(st.bonus);
    totalGift += toCents(st.gift);
    totalLeft += toCents(st.totalRemaining);
    (session.tracker.kids[k]?.transactions || []).forEach(t => {
      if (t.type === 'spend') {
        const d = t.day || 1;
        byDay[d] = (byDay[d] || 0) + toCents(t.amount);
      }
    });
  });

  const dayEntries = Object.keys(byDay).map(Number).sort((a, b) => a - b);
  return `
    <details class="card summary-card" id="summaryDetails" ${summaryOpen ? 'open' : ''}>
      <summary>
        <span>📊 Trip Summary</span>
        <span style="font-size:0.78rem; color:var(--muted);">Tap to ${summaryOpen ? 'collapse ▴' : 'expand ▾'}</span>
      </summary>
      <div class="summary-grid">
        <div class="stat-box"><div class="stat-label">Total Spent</div><div class="stat-val" style="font-size:1.1rem;">${fmt(fromCents(totalSpent))}</div></div>
        <div class="stat-box"><div class="stat-label">Carry-Home Left</div><div class="stat-val pos" style="font-size:1.1rem;">${fmt(fromCents(totalLeft))}</div></div>
        <div class="stat-box"><div class="stat-label">⭐ Bonuses</div><div class="stat-val" style="font-size:1.1rem; color:var(--green);">+${fmt(fromCents(totalBonus))}</div></div>
        <div class="stat-box"><div class="stat-label">🎁 Gifts / Cash</div><div class="stat-val" style="font-size:1.1rem; color:var(--purple);">+${fmt(fromCents(totalGift))}</div></div>
      </div>
      ${dayEntries.length ? `
        <div style="margin-top:12px;">
          <div style="font-size:0.74rem; color:var(--muted); text-transform:uppercase; margin-bottom:4px;">Spending by Day</div>
          ${dayEntries.map(d => `<div class="day-row"><span>Day ${d}</span><strong>${fmt(fromCents(byDay[d]))}</strong></div>`).join('')}
        </div>` : ''}
    </details>`;
}

function renderHistory(filterKey, isAdult) {
  const order = getKidOrder(session.tracker);
  const items = filterKey
    ? (session.tracker.kids[filterKey]?.transactions || []).map((t, idx) => ({ ...t, _idx: idx, kidKey: filterKey, kidName: session.tracker.kids[filterKey].name }))
    : order.flatMap(k => (session.tracker.kids[k]?.transactions || []).map((t, idx) => ({ ...t, _idx: idx, kidKey: k, kidName: session.tracker.kids[k].name })));

  if (!items.length) {
    return `<div class="card" style="text-align:center; color:var(--muted); font-size:0.88rem;">No transactions logged yet.</div>`;
  }

  const sorted = [...items].sort((a, b) => {
    if (a.createdAt && b.createdAt) return b.createdAt - a.createdAt;
    if (a.createdAt !== b.createdAt) return (b.createdAt || 0) - (a.createdAt || 0);
    if ((b.day || 0) !== (a.day || 0)) return (b.day || 0) - (a.day || 0);
    return b._idx - a._idx;
  });

  return `
    <div class="card">
      <div style="font-weight:700; font-size:0.9rem; margin-bottom:6px;">Recent Activity</div>
      ${sorted.map(t => {
        const isPos = t.type === 'bonus' || t.type === 'gift';
        const amtColor = t.type === 'bonus' ? 'var(--green)' : (t.type === 'gift' ? 'var(--purple)' : 'var(--text)');
        const defaultLabel = t.type === 'bonus' ? 'Good behavior bonus' : (t.type === 'gift' ? 'Gift / Cash' : 'Trip purchase');
        return `
          <div class="tx-item">
            <div style="min-width:0;">
              <div style="font-weight:600; font-size:0.92rem; word-break:break-word;">
                ${!filterKey ? `<strong>${esc(t.kidName)}:</strong> ` : ''}${esc(t.note || defaultLabel)}
                ${t.type === 'bonus' ? '<span class="badge badge-bonus">⭐ Bonus</span>' : ''}
                ${t.type === 'gift' ? '<span class="badge badge-gift">🎁 Gift</span>' : ''}
                ${t.splitGroupId ? '<span class="badge badge-split">Split</span>' : ''}
                ${t.borrowed ? '<span class="badge badge-borrow">Borrowed</span>' : ''}
              </div>
              <div style="font-size:0.74rem; color:var(--muted);">Day ${esc(t.day || session.tracker.currentDay)}${t.timeLabel ? ' • ' + esc(t.timeLabel) : ''}</div>
            </div>
            <div class="tx-actions">
              <strong style="color:${amtColor}; white-space:nowrap;">
                ${isPos ? '+' : '−'}${fmt(t.amount)}
              </strong>
              ${isAdult ? `
                <button class="mini-btn" data-action="edit-tx" data-kid="${esc(t.kidKey)}" data-id="${esc(t.id)}" aria-label="Edit">✎</button>
                <button class="mini-btn" data-action="del-tx" data-kid="${esc(t.kidKey)}" data-id="${esc(t.id)}" aria-label="Delete">✕</button>
              ` : ''}
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

function evaluateForm() {
  const amtEl = document.getElementById('amtInput');
  const alertEl = document.getElementById('borrowAlert');
  const checkEl = document.getElementById('borrowCheck');
  const btnEl = document.getElementById('submitBtn');
  if (!amtEl || !btnEl || !alertEl || !checkEl) return;

  const amtCents = toCents(amtEl.value);
  if (uiState.entryMode !== 'spend') {
    alertEl.classList.add('hidden');
    btnEl.disabled = amtCents <= 0;
    return;
  }

  const st = calcStats(uiState.activeTab);
  const availCents = toCents(st.availableToday);
  const remCents = toCents(st.totalRemaining);
  const isLump = session.tracker.budgetMode === 'lump';
  const allowBorrow = session.tracker.allowBorrow !== false;
  const needsBorrow = !isLump && amtCents > 0 && amtCents > availCents;
  const exceedsCap = amtCents > remCents;

  if (exceedsCap) {
    alertEl.classList.remove('hidden');
    document.getElementById('borrowMsg').textContent = `Exceeds total trip remaining (${fmt(st.totalRemaining)}).`;
    checkEl.classList.add('hidden');
    btnEl.disabled = true;
  } else if (needsBorrow && !allowBorrow) {
    alertEl.classList.remove('hidden');
    document.getElementById('borrowMsg').textContent = `Borrowing ahead is turned off. Available today: ${fmt(Math.max(0, st.availableToday))}.`; checkEl.classList.add('hidden'); btnEl.disabled = true; } else if (needsBorrow) { alertEl.classList.remove('hidden'); checkEl.classList.remove('hidden'); const borrowCents = amtCents - Math.max(0, availCents); const nextDay = session.tracker.currentDay + 1; const dailyCents = toCents(st.kidDaily); const newBorrowedTotal = toCents(st.borrowed) + borrowCents; const nextDayStart = Math.max(0, dailyCents - newBorrowedTotal); const impactText = nextDay <= session.tracker.totalDays ? ` → Day ${nextDay} starts with ${fmt(fromCents(nextDayStart))} (instead of${fmt(st.kidDaily)}).`
      : '';
    document.getElementById('borrowMsg').textContent = `Borrows ${fmt(fromCents(borrowCents))} from future days${impactText} Adult approve?`;
    btnEl.disabled = !checkEl.checked;
  } else {
    alertEl.classList.add('hidden');
    btnEl.disabled = amtCents <= 0;
  }
}

function evaluateSplitForm() {
  const amtEl = document.getElementById('splitAmtInput');
  const btnEl = document.getElementById('splitSubmitBtn');
  const hintEl = document.getElementById('splitHint');
  const alertEl = document.getElementById('splitBorrowAlert');
  const msgEl = document.getElementById('splitBorrowMsg');
  const checkEl = document.getElementById('splitBorrowCheck');
  if (!amtEl || !btnEl || !hintEl || !alertEl || !checkEl) return;

  const selectedKids = getSelectedSplitKids();
  const totalCents = toCents(amtEl.value);
  const check = checkSplitValidation(totalCents, selectedKids);

  if (check.status === 'nokids') {
    hintEl.textContent = check.message;
    alertEl.classList.add('hidden');
    btnEl.disabled = true;
    return;
  }
  if (check.status === 'empty') {
    hintEl.textContent = `Splits evenly across ${selectedKids.length} selected kid${selectedKids.length === 1 ? '' : 's'}.`;
    alertEl.classList.add('hidden');
    btnEl.disabled = true;
    return;
  }

  hintEl.textContent = selectedKids
    .map((k, i) => `${session.tracker.kids[k].name}:${fmt(fromCents(check.shares[i]))}`)
    .join(' • ');

  if (check.status === 'exceeds') {
    alertEl.classList.remove('hidden');
    msgEl.textContent = check.message;
    checkEl.classList.add('hidden');
    btnEl.disabled = true;
  } else if (check.status === 'borrow') {
    alertEl.classList.remove('hidden');
    msgEl.textContent = check.message;
    checkEl.classList.remove('hidden');
    btnEl.disabled = !checkEl.checked;
  } else {
    alertEl.classList.add('hidden');
    btnEl.disabled = false;
  }
}

function evaluateKidCalc() {
  const input = document.getElementById('kidCalcInput');
  const out = document.getElementById('kidCalcResult');
  if (!input || !out || uiState.activeTab === 'all') return;

  const priceCents = toCents(input.value);
  if (priceCents <= 0) {
    out.className = 'calc-result';
    out.textContent = 'Type a price to check if you can afford it.';
    return;
  }

  const st = calcStats(uiState.activeTab);
  const availCents = toCents(st.availableToday);
  const remCents = toCents(st.totalRemaining);
  const isLump = session.tracker.budgetMode === 'lump';
  const allowBorrow = session.tracker.allowBorrow !== false;

  if (priceCents <= availCents) {
    const leftToday = fromCents(availCents - priceCents);
    const leftTrip = fromCents(remCents - priceCents);
    out.className = 'calc-result ok';
    out.textContent = isLump
      ? `Yes! You'll still have ${fmt(leftTrip)} left for the trip.`
      : `Yes! You'll still have ${fmt(leftToday)} left today (${fmt(leftTrip)} left for the trip).`;
  } else if (!isLump && priceCents <= remCents) {
    const borrowCents = priceCents - Math.max(0, availCents);
    if (!allowBorrow) {
      out.className = 'calc-result over';
      out.textContent = `Not enough unlocked today—you're ${fmt(fromCents(borrowCents))} short of today's limit, and borrowing ahead is off.`;
      return;
    }
    const nextDay = session.tracker.currentDay + 1;
    const dailyCents = toCents(st.kidDaily);
    const newBorrowed = toCents(st.borrowed) + borrowCents;
    const nextStart = Math.max(0, dailyCents - newBorrowed);
    const dayNote = nextDay <= session.tracker.totalDays
      ? ` Day ${nextDay} would start with${fmt(fromCents(nextStart))}.`
      : '';
    out.className = 'calc-result borrow';
    out.textContent = `You'd need to borrow ${fmt(fromCents(borrowCents))} from future days.${dayNote} Ask a parent first!`;
  } else {
    const shortBy = fromCents(priceCents - Math.max(0, remCents));
    out.className = 'calc-result over';
    out.textContent = `Not enough left—that's ${fmt(shortBy)} over your remaining trip total (${fmt(st.totalRemaining)}).`;
  }
}

function buildRenderSignature() {
  return JSON.stringify({
    role: session.role,
    tab: uiState.activeTab,
    mode: uiState.entryMode,
    tracker: session.tracker
  });
}

function render(force) {
  if (!session) return;
  ensureValidActiveTab();

  const sig = buildRenderSignature();
  if (!force && sig === lastRenderedSig) return;
  lastRenderedSig = sig;

  const sameTab = lastRenderedTab === uiState.activeTab;
  const savedInputs = sameTab ? {
    activeId: document.activeElement?.id || '',
    amt: document.getElementById('amtInput')?.value ?? null,
    note: document.getElementById('noteInput')?.value ?? null,
    borrow: document.getElementById('borrowCheck')?.checked ?? false,
    splitAmt: document.getElementById('splitAmtInput')?.value ?? null,
    splitNote: document.getElementById('splitNoteInput')?.value ?? null,
    splitBorrow: document.getElementById('splitBorrowCheck')?.checked ?? false,
    splitChecked: [...document.querySelectorAll('.split-kid-cb')].map(b => b.checked ? b.value : null).filter(Boolean),
    kidCalc: document.getElementById('kidCalcInput')?.value ?? null
  } : {};
  lastRenderedTab = uiState.activeTab;

  const isAdult = session.role === 'adult';
  const t = session.tracker;
  const order = getKidOrder(t);
  const isLump = t.budgetMode === 'lump';

  applyTheme(t.accentColor);
  const headerText = `${t.tripIcon \vert{}\vert{} '✈️'} ${t.tripName || 'Vacation Allowance'}`;
  document.getElementById('appTitle').textContent = headerText;
  document.title = t.tripName || 'Vacation Allowance Tracker';

  document.querySelector('[data-action="open-settings"]').classList.toggle('hidden', !isAdult);
  document.getElementById('dayControls').classList.toggle('hidden', !isAdult);
  document.getElementById('dayLabel').textContent = `Trip Day ${t.currentDay} of${t.totalDays}`;

  const hasCustomRates = order.some(k => t.kids[k].dailyAllowance !== null && t.kids[k].dailyAllowance !== undefined);
  if (isLump) {
    document.getElementById('unlockSub').textContent = t.dailyAllowance === 0 && !hasCustomRates
      ? 'Gift / bonus budget mode'
      : (hasCustomRates ? 'Lump-sum mode (full budget unlocked)' : `Lump sum: ${fmt(t.dailyAllowance * t.totalDays)} unlocked Day 1`);
  } else {
    document.getElementById('unlockSub').textContent = t.dailyAllowance === 0 && !hasCustomRates
      ? 'Gift / bonus budget mode'
      : (hasCustomRates
        ? `${fmt(t.dailyAllowance * t.currentDay)} default unlocked (custom rates active)`
        : `${fmt(t.dailyAllowance * t.currentDay)} base unlocked so far`);
  }

  const tabsBar = document.getElementById('tabsBar');
  const tabHtml = order.map(k => `
    <button class="tab ${uiState.activeTab === k ? 'active' : ''}" data-action="tab" data-tab="${esc(k)}">${esc(t.kids[k].name)}</button>
  `).join('') + (order.length > 1
    ? `<button class="tab ${uiState.activeTab === 'all' ? 'active' : ''}" data-action="tab" data-tab="all">${order.length === 2 ? 'Both Kids' : 'All Kids'}</button>`
    : '');
  tabsBar.innerHTML = tabHtml;

  const view = document.getElementById('mainView');
  if (uiState.activeTab === 'all' && order.length > 1) {
    const splitCheckedSet = savedInputs.splitChecked && savedInputs.splitChecked.length
      ? new Set(savedInputs.splitChecked)
      : new Set(order);

    const splitCard = !isAdult ? '' : `
      <div class="card">
        <div style="font-weight:700; font-size:0.92rem; margin-bottom:8px;">Split Shared Purchase</div>
        <form id="splitTxForm">
          <div class="split-kid-chips">
            ${order.map(k => `
              <label class="split-chip">
                <input type="checkbox" class="split-kid-cb" value="${esc(k)}" ${splitCheckedSet.has(k) ? 'checked' : ''} />
                <span>${esc(t.kids[k].name)}</span>
              </label>
            `).join('')}
          </div>
          <div class="input-row">
            <input type="number" id="splitAmtInput" placeholder="Total ${esc(getCurrency())}" step="0.01" min="0.01" inputmode="decimal" />
            <input type="text" id="splitNoteInput" placeholder="Shared item (e.g. Snacks, souvenir)" />
          </div>
          <div id="splitHint" style="font-size:0.78rem; color:var(--muted); margin-bottom:8px;">Splits evenly across selected kids.</div>
          <div id="splitBorrowAlert" class="borrow-box hidden">
            <span id="splitBorrowMsg"></span>
            <input type="checkbox" id="splitBorrowCheck" style="width:22px; height:22px; flex-shrink:0;" />
          </div>
          <button type="submit" id="splitSubmitBtn" class="submit-btn" disabled>Log Split Purchase</button>
        </form>
      </div>`;

    view.innerHTML = order.map(kKey => {
      const st = calcStats(kKey);
      const pct = calcProgressPct(st);
      return `
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
            <strong style="font-size:1.05rem;">${esc(t.kids[kKey].name)}</strong>
            <div>
              ${st.bonus > 0 ? `<span class="badge badge-bonus">⭐ +${fmt(st.bonus)}</span>` : ''}
              ${st.gift > 0 ? `<span class="badge badge-gift">🎁 +${fmt(st.gift)}</span>` : ''}
            </div>
          </div>
          <div class="hero-grid">
            <div class="stat-box">
              <div class="stat-label">${isLump ? 'Available Now' : (st.availableToday < 0 ? 'Borrowed Ahead' : 'Available Today')}</div>
              <div class="stat-val ${st.availableToday < 0 ? 'neg' : 'pos'}">${fmt(Math.abs(st.availableToday))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Total Trip Left</div>
              <div class="stat-val">${fmt(st.totalRemaining)}</div>
            </div>
          </div>
          <div class="progress-wrap"><div class="progress-fill ${progressClass(pct)}" style="width:${pct}%"></div></div>
        </div>`;
    }).join('') + splitCard + renderSummary(null) + renderHistory(null, isAdult);

    if (isAdult) {
      const splitAmt = document.getElementById('splitAmtInput');
      const splitNote = document.getElementById('splitNoteInput');
      const splitBorrow = document.getElementById('splitBorrowCheck');
      if (splitAmt && savedInputs.splitAmt !== null && savedInputs.splitAmt !== undefined) splitAmt.value = savedInputs.splitAmt;
      if (splitNote && savedInputs.splitNote !== null && savedInputs.splitNote !== undefined) splitNote.value = savedInputs.splitNote;
      if (splitBorrow && savedInputs.splitBorrow) splitBorrow.checked = true;
      if (splitAmt) splitAmt.addEventListener('input', evaluateSplitForm);
      if (splitBorrow) splitBorrow.addEventListener('change', evaluateSplitForm);
      document.querySelectorAll('.split-kid-cb').forEach(cb => cb.addEventListener('change', evaluateSplitForm));
      document.getElementById('splitTxForm')?.addEventListener('submit', handleSplitSubmit);
      evaluateSplitForm();
    }
  } else {
    const activeKey = uiState.activeTab;
    const activeName = t.kids[activeKey].name;
    const st = calcStats(activeKey);
    const pct = calcProgressPct(st);
    const mode = uiState.entryMode;

    const kidHeroHtml = isAdult ? '' : `
      <div class="kid-hero ${st.availableToday < 0 ? 'borrowed' : ''}">
        <div class="kid-hero-label">${st.availableToday < 0 ? 'Borrowed from future days' : `${esc(activeName)}, you have this much to spend${isLump ? '' : ' today'}!`}</div>
        <div class="kid-hero-val" style="color:${st.availableToday < 0 ? 'var(--amber)' : 'var(--green)'};">${fmt(Math.abs(st.availableToday))}</div>
        <div style="font-size:0.78rem; color:var(--muted);">Total left for the trip: <strong style="color:var(--text);">${fmt(st.totalRemaining)}</strong></div>
      </div>
      <div class="card">
        <div style="font-weight:700; font-size:0.9rem; margin-bottom:8px;">🛍️ Can I Afford It?</div>
        <input type="number" id="kidCalcInput" placeholder="Enter price tag (${esc(getCurrency())}0.00)" step="0.01" min="0" inputmode="decimal" />
        <div id="kidCalcResult" class="calc-result">Type a price to check if you can afford it.</div>
      </div>`;

    const notePlaceholder = mode === 'bonus'
      ? 'Reason (e.g. Great listening)'
      : (mode === 'gift' ? 'Source (e.g. Gift card, cash)' : 'Item (e.g. Souvenir, treat)');
    const submitLabel = mode === 'bonus'
      ? `Add Bonus to ${esc(activeName)}`
      : (mode === 'gift' ? `Add Gift / Cash to ${esc(activeName)}` : `Log Purchase for ${esc(activeName)}`);
    const btnClass = mode === 'bonus' ? 'bonus' : (mode === 'gift' ? 'gift' : '');

    const adultFormHtml = !isAdult ? '' : `
      <div class="card">
        <div class="mode-row">
          <button type="button" class="mode-btn ${mode === 'spend' ? 'spend-active' : ''}" data-action="mode" data-mode="spend">Purchase (−)</button>
          <button type="button" class="mode-btn ${mode === 'bonus' ? 'bonus-active' : ''}" data-action="mode" data-mode="bonus">⭐ Bonus (+)</button>
          <button type="button" class="mode-btn ${mode === 'gift' ? 'gift-active' : ''}" data-action="mode" data-mode="gift">🎁 Gift (+)</button>
        </div>
        <form id="txForm">
          <div class="input-row">
            <input type="number" id="amtInput" placeholder="${esc(getCurrency())}0.00" step="0.01" min="0.01" inputmode="decimal" />
            <input type="text" id="noteInput" placeholder="${notePlaceholder}" />
          </div>
