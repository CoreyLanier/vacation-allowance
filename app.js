const FIREBASE_SDK_BASE = 'https://www.gstatic.com/firebasejs/11.6.1/';

const firebaseConfig = {
  apiKey: "AIzaSyD1wn5hRSpNDG5WEgl2UWxkIXGGDYJMbaI",
  authDomain: "vacation-allowance.firebaseapp.com",
  databaseURL: "https://vacation-allowance-default-rtdb.firebaseio.com",
  projectId: "vacation-allowance",
  storageBucket: "vacation-allowance.firebasestorage.app",
  messagingSenderId: "71166046768",
  appId: "1:71166046768:web:4dfbff8dfead094ef473f5"
};

const RECAPTCHA_SITE_KEY = '6LeVoEMuAAAAAKUP5GDatM0qujUsFGQ3D5taz1ET';
const DEFAULT_FCM_VAPID_KEY = 'BIz_uFi5pDtAuAcCbca8Ad3_mnvnqjgMUltjmwMuSfWacT6SRwLcKgOeKYnB9mb-Q7-ayPMkGNs8bQ_o3iDmkVM';
const RTDB_TIMEOUT_MS = 12000;
const APP_CHECK_WARM_TIMEOUT_MS = 6000;
const MAX_SNAPSHOTS = 10;

let fbSdk = null;
let fbSdkPromise = null;
let firebaseApp = null;
let firebaseAuth = null;
let db = null;

const appCheckState = { status: 'init', error: null, lastVerifiedAt: 0 };
const firebaseAuthState = { status: 'init', uid: null, error: null };
const remoteConfigState = { status: 'defaults', error: null, lastFetchedAt: 0 };
const REMOTE_CONFIG_DEFAULTS = {
  banner_text: '',
  banner_icon: '✨',
  banner_style: 'accent',
  accent_override: '',
  enable_kid_calculator: true,
  enable_borrow_requests: true,
  enable_split_purchases: true,
  enable_cloud_snapshots: true,
  use_server_auth_function: false
};
const remoteFlags = { ...REMOTE_CONFIG_DEFAULTS };
let remoteConfigInstance = null;
let dismissedBannerText = '';
let appCheckInstance = null;
let swRegistration = null;
let fcmMessaging = null;
let fcmRegisteredToken = '';
let firebaseFunctionsInstance = null;

function formatFirebaseError(err, includeAppCheckHint = true) {
  const code = err?.code || err?.name || '';
  const rawMsg = err?.message ? String(err.message) : String(err || 'Unknown error');
  const cleanMsg = rawMsg.replace(/^Firebase:\s*/i, '').trim();
  const base = code && !cleanMsg.includes(code) ? `[${code}] ${cleanMsg}` : cleanMsg;

  const hints = [];
  if (
    includeAppCheckHint &&
    appCheckState.error &&
    !base.toLowerCase().includes('appcheck') &&
    /permission|denied|timeout|offline|network|recaptcha/i.test(base)
  ) {
    hints.push(`App Check: ${appCheckState.error}`);
  }
  if (
    includeAppCheckHint &&
    firebaseAuthState.error &&
    !base.toLowerCase().includes('auth/') &&
    /permission|denied|unauthorized/i.test(base)
  ) {
    hints.push(`Auth: ${firebaseAuthState.error}`);
  }
  return hints.length ? `${base} (${hints.join('; ')})` : base;
}

function isTerminalFirebaseError(err) {
  if (navigator.onLine === false) return false;
  const text = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  // App Check, reCAPTCHA, timeouts, captive portals, and network hiccups are retryable — keep queued!
  if (
    text.includes('appcheck') ||
    text.includes('app-check') ||
    text.includes('recaptcha') ||
    text.includes('timeout') ||
    text.includes('offline') ||
    text.includes('network') ||
    text.includes('failed to fetch') ||
    text.includes('load failed') ||
    text.includes('dynamically imported module')
  ) {
    return false;
  }
  // If App Check failed to mint (e.g. captive portal / Private Relay), a permission_denied may clear once online
  if (appCheckState.status === 'error' && (text.includes('permission_denied') || text.includes('permission-denied'))) {
    return false;
  }
  return (
    text.includes('permission_denied') ||
    text.includes('permission-denied') ||
    text.includes('unauthorized') ||
    text.includes('auth/operation-not-allowed') ||
    text.includes('auth/invalid-api-key')
  );
}

function withTimeout(promise, ms, label) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s (check network, Firebase rules, or App Check).`);
      err.code = 'TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId) clearTimeout(timerId);
  });
}

async function ensureFirebaseReady() {
  if (fbSdk && firebaseApp && firebaseAuth && db) return fbSdk;
  if (!fbSdkPromise) {
    fbSdkPromise = (async () => {
      try {
        const [appMod, appCheckMod, authMod, dbMod, rcMod] = await withTimeout(
          Promise.all([
            import(`${FIREBASE_SDK_BASE}firebase-app.js`),
            import(`${FIREBASE_SDK_BASE}firebase-app-check.js`),
            import(`${FIREBASE_SDK_BASE}firebase-auth.js`),
            import(`${FIREBASE_SDK_BASE}firebase-database.js`),
            import(`${FIREBASE_SDK_BASE}firebase-remote-config.js`)
          ]),
          RTDB_TIMEOUT_MS,
          'Loading Firebase SDK'
        );

        fbSdk = {
          initializeApp: appMod.initializeApp,
          initializeAppCheck: appCheckMod.initializeAppCheck,
          ReCaptchaEnterpriseProvider: appCheckMod.ReCaptchaEnterpriseProvider,
          getAppCheckToken: appCheckMod.getToken,
          onAppCheckTokenChanged: appCheckMod.onTokenChanged,
          getAuth: authMod.getAuth,
          signInAnonymously: authMod.signInAnonymously,
          onAuthStateChanged: authMod.onAuthStateChanged,
          getDatabase: dbMod.getDatabase,
          ref: dbMod.ref,
          get: dbMod.get,
          set: dbMod.set,
          update: dbMod.update,
          remove: dbMod.remove,
          onValue: dbMod.onValue,
          runTransaction: dbMod.runTransaction,
          getRemoteConfig: rcMod.getRemoteConfig,
          fetchAndActivate: rcMod.fetchAndActivate,
          getRemoteConfigValue: rcMod.getValue
        };

        firebaseApp = fbSdk.initializeApp(firebaseConfig);

        try {
          appCheckInstance = fbSdk.initializeAppCheck(firebaseApp, {
            provider: new fbSdk.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
            isTokenAutoRefreshEnabled: true
          });
          fbSdk.onAppCheckTokenChanged(
            appCheckInstance,
            (tokenResult) => {
              if (tokenResult && tokenResult.token) {
                appCheckState.status = 'ok';
                appCheckState.error = null;
                appCheckState.lastVerifiedAt = Date.now();
                renderSecurityDiagnostics();
              }
            },
            (err) => {
              appCheckState.status = 'error';
              appCheckState.error = formatFirebaseError(err, false);
              renderSecurityDiagnostics();
            }
          );
          verifyAppCheckToken(false);
        } catch (err) {
          appCheckState.status = 'error';
          appCheckState.error = formatFirebaseError(err, false);
          console.warn('[App Check] Initialization failed:', err);
        }

        firebaseAuth = fbSdk.getAuth(firebaseApp);
        db = fbSdk.getDatabase(firebaseApp);

        fbSdk.onAuthStateChanged(firebaseAuth, (user) => {
          if (user) {
            firebaseAuthState.status = 'ok';
            firebaseAuthState.uid = user.uid;
            firebaseAuthState.error = null;
          } else if (firebaseAuthState.status !== 'error') {
            firebaseAuthState.status = 'signed-out';
            firebaseAuthState.uid = null;
          }
          renderSecurityDiagnostics();
        });

        try {
          remoteConfigInstance = fbSdk.getRemoteConfig(firebaseApp);
          remoteConfigInstance.defaultConfig = { ...REMOTE_CONFIG_DEFAULTS };
          remoteConfigInstance.settings.minimumFetchIntervalMillis = 60000;
          remoteConfigInstance.settings.fetchTimeoutMillis = 8000;
          readRemoteConfigValues();
        } catch (err) {
          console.warn('[Remote Config] Init unavailable:', err);
        }

        return fbSdk;
      } catch (err) {
        fbSdkPromise = null;
        throw err;
      }
    })();
  }
  return fbSdkPromise;
}

async function verifyAppCheckToken(forceRefresh = false) {
  try {
    await ensureFirebaseReady();
  } catch (err) {
    appCheckState.status = 'error';
    appCheckState.error = formatFirebaseError(err, false);
    renderSecurityDiagnostics();
    return null;
  }
  if (!appCheckInstance || !fbSdk) {
    appCheckState.status = 'error';
    appCheckState.error = appCheckState.error || 'App Check not initialized';
    renderSecurityDiagnostics();
    return null;
  }
  try {
    const res = await withTimeout(
      fbSdk.getAppCheckToken(appCheckInstance, forceRefresh),
      APP_CHECK_WARM_TIMEOUT_MS,
      'App Check token'
    );
    appCheckState.status = 'ok';
    appCheckState.error = null;
    appCheckState.lastVerifiedAt = Date.now();
    renderSecurityDiagnostics();
    return res?.token || null;
  } catch (err) {
    appCheckState.status = 'error';
    appCheckState.error = formatFirebaseError(err, false);
    console.warn('[App Check] Token minting failed:', err);
    renderSecurityDiagnostics();
    return null;
  }
}

function readRemoteConfigValues() {
  if (!remoteConfigInstance || !fbSdk) return;
  try {
    remoteFlags.banner_text = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'banner_text').asString().trim();
    remoteFlags.banner_icon = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'banner_icon').asString().trim() || '✨';
    const rawStyle = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'banner_style').asString().trim().toLowerCase();
    remoteFlags.banner_style = ['accent', 'green', 'amber', 'purple'].includes(rawStyle) ? rawStyle : 'accent';
    remoteFlags.accent_override = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'accent_override').asString().trim();
    remoteFlags.enable_kid_calculator = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'enable_kid_calculator').asBoolean();
    remoteFlags.enable_borrow_requests = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'enable_borrow_requests').asBoolean();
    remoteFlags.enable_split_purchases = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'enable_split_purchases').asBoolean();
    remoteFlags.enable_cloud_snapshots = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'enable_cloud_snapshots').asBoolean();
    remoteFlags.use_server_auth_function = fbSdk.getRemoteConfigValue(remoteConfigInstance, 'use_server_auth_function').asBoolean();
  } catch (err) {
    console.warn('[Remote Config] Parse failed:', err);
  }
}

async function refreshRemoteConfig(force = false) {
  if (navigator.onLine === false && !force) return false;
  try {
    await ensureFirebaseReady();
  } catch (_) {
    return false;
  }
  if (!remoteConfigInstance || !fbSdk) return false;
  try {
    remoteConfigInstance.settings.minimumFetchIntervalMillis = force ? 0 : 60000;
    await withTimeout(fbSdk.fetchAndActivate(remoteConfigInstance), 8000, 'Remote Config');
    readRemoteConfigValues();
    remoteConfigState.status = 'ok';
    remoteConfigState.error = null;
    remoteConfigState.lastFetchedAt = Date.now();
    renderSecurityDiagnostics();
    renderRemoteBanner();
    if (session) {
      applyTheme(session.tracker.accentColor);
      render(true);
    } else if (remoteFlags.accent_override) {
      applyTheme('sky');
    }
    return true;
  } catch (err) {
    remoteConfigState.status = 'defaults';
    remoteConfigState.error = formatFirebaseError(err, false);
    console.warn('[Remote Config] Fetch skipped/failed (using defaults):', err);
    renderSecurityDiagnostics();
    return false;
  }
}

async function getCallableFunction(name) {
  await ensureFirebaseReady();
  const mod = await import(`${FIREBASE_SDK_BASE}firebase-functions.js`);
  if (!firebaseFunctionsInstance) {
    firebaseFunctionsInstance = mod.getFunctions(firebaseApp, 'us-central1');
  }
  return mod.httpsCallable(firebaseFunctionsInstance, name);
}

let authSignInPromise = null;
async function ensureFirebaseAuth() {
  try {
    await ensureFirebaseReady();
  } catch (err) {
    firebaseAuthState.status = 'error';
    firebaseAuthState.error = formatFirebaseError(err, false);
    renderSecurityDiagnostics();
    return null;
  }
  if (firebaseAuth.currentUser) {
    firebaseAuthState.status = 'ok';
    firebaseAuthState.uid = firebaseAuth.currentUser.uid;
    firebaseAuthState.error = null;
    return firebaseAuth.currentUser;
  }
  if (!authSignInPromise) {
    authSignInPromise = (async () => {
      try {
        if (typeof firebaseAuth.authStateReady === 'function') {
          await withTimeout(firebaseAuth.authStateReady(), 5000, 'Restoring auth session').catch(() => {});
        }
        if (firebaseAuth.currentUser) {
          firebaseAuthState.status = 'ok';
          firebaseAuthState.uid = firebaseAuth.currentUser.uid;
          firebaseAuthState.error = null;
          renderSecurityDiagnostics();
          return firebaseAuth.currentUser;
        }
        const cred = await withTimeout(fbSdk.signInAnonymously(firebaseAuth), 10000, 'Firebase Anonymous Auth');
        firebaseAuthState.status = 'ok';
        firebaseAuthState.uid = cred.user.uid;
        firebaseAuthState.error = null;
        renderSecurityDiagnostics();
        return cred.user;
      } catch (err) {
        firebaseAuthState.status = 'error';
        firebaseAuthState.error = formatFirebaseError(err, false);
        console.warn('[Auth] Anonymous sign-in unavailable:', err);
        renderSecurityDiagnostics();
        return null;
      } finally {
        authSignInPromise = null;
      }
    })();
  }
  return authSignInPromise;
}

async function syncAdultUidAccess(roomId, adultHash) {
  if (!roomId || !adultHash) return;
  const user = await ensureFirebaseAuth();
  if (!user || !fbSdk || !db) return;
  try {
    await withTimeout(
      fbSdk.set(fbSdk.ref(db, `rooms/${roomId}/adultUids/${user.uid}`), adultHash),
      RTDB_TIMEOUT_MS,
      'Authorizing adult session'
    );
  } catch (err) {
    console.warn('[Auth] Could not register adult UID in room:', err);
  }
}

async function revokeAdultUidAccess(roomId) {
  if (!roomId || !firebaseAuth?.currentUser || !fbSdk || !db) return;
  try {
    await fbSdk.remove(fbSdk.ref(db, `rooms/${roomId}/adultUids/${firebaseAuth.currentUser.uid}`));
  } catch (_) {}
}

async function readRoomOnce(roomId, label, allowLocalFallback = true) {
  await ensureFirebaseAuth();
  if (!fbSdk || !db) throw new Error('Offline — Firebase SDK unavailable.');
  try {
    return await withTimeout(fbSdk.get(roomRef(roomId)), RTDB_TIMEOUT_MS, label);
  } catch (err) {
    if (allowLocalFallback && /client is offline/i.test(err?.message || '') && navigator.onLine !== false) {
      return await withTimeout(
        new Promise((resolve, reject) => {
          fbSdk.onValue(roomRef(roomId), resolve, reject, { onlyOnce: true });
        }),
        RTDB_TIMEOUT_MS,
        label
      );
    }
    throw err;
  }
}

async function confirmRoomTrulyMissing(roomId) {
  if (navigator.onLine === false) return false;
  try {
    const first = await readRoomOnce(roomId, 'Verifying room', false);
    const d1 = first.val();
    if (first.exists() && d1 && (d1.auth || d1.tracker)) return false;
    await new Promise(r => setTimeout(r, 1500));
    if (navigator.onLine === false) return false;
    const second = await readRoomOnce(roomId, 'Verifying room', false);
    const d2 = second.val();
    return !second.exists() || !d2 || (!d2.auth && !d2.tracker);
  } catch (_) {
    // Any network, auth, or timeout issue means we cannot prove the room is gone — keep the user signed in
    return false;
  }
}

const SESSION_KEY = 'disney_allowance_session_v2';
const LEGACY_SESSION_KEY = 'disney_allowance_locked_session_v1';
const QUEUE_KEY = 'disney_allowance_pending_queue_v2';
const UI_KEY = 'disney_allowance_ui_v1';
const NOTIF_PREF_KEY = 'vacation_allowance_notifs_v1';
const NOTIF_KID_KEY = 'vacation_allowance_notif_kid_v1';
const DAILY_SNAP_KEY = 'vacation_allowance_daily_snap_v1';
const INSTALL_DISMISS_KEY = 'vacation_allowance_install_dismissed_v1';
const IDB_NAME = 'vacation_allowance_store_v1';
const IDB_STORE = 'kv';
const PBKDF2_ITERATIONS = 100000;
const MAX_KIDS = 6;

const COMMON_TIMEZONES = [
  ['America/New_York', 'Eastern Time (ET — Orlando / NYC)'],
  ['America/Chicago', 'Central Time (CT — Chicago / Dallas)'],
  ['America/Denver', 'Mountain Time (MT — Denver / Salt Lake)'],
  ['America/Phoenix', 'Arizona (MST — Phoenix)'],
  ['America/Los_Angeles', 'Pacific Time (PT — Anaheim / LA)'],
  ['America/Anchorage', 'Alaska Time (AKT)'],
  ['Pacific/Honolulu', 'Hawaii Time (HST)'],
  ['America/Puerto_Rico', 'Atlantic / Caribbean (AST — San Juan)'],
  ['America/Cancun', 'Cancun / Riviera Maya (EST)'],
  ['Europe/London', 'London (GMT/BST)'],
  ['Europe/Paris', 'Central Europe (CET — Paris / Rome)'],
  ['Asia/Tokyo', 'Tokyo (JST)'],
  ['Australia/Sydney', 'Sydney (AEST/AEDT)'],
  ['Pacific/Auckland', 'Auckland (NZST/NZDT)'],
  ['UTC', 'UTC']
];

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
let queueRetryAttempt = 0;
let queueRetryTimer = null;
let lastUndo = null;
let knownTxIds = new Set();
let knownBannerText = '';
let localSubmittedTxIds = new Set();
let localSubmittedBannerText = '';
let lastRenderedTab = null;
let lastRenderedSig = '';
let summaryOpen = false;
let pendingSplitDelete = null;
let editPartners = [];
let latestRoomSnapshots = {};
let latestRoomAlerts = {};
let knownAlertIds = new Set();
let notifsEnabled = false;
let notifKidByRoom = {};
let pendingKidBorrow = null;
let txRtdbKeys = {}; // { [roomId]: { [kidId]: { [txId]: rtdbKey } } }
let deferredInstallPrompt = null;
let idbPromise = null;

let pickerState = {
  create: { icon: '✈️', color: 'sky' },
  settings: { icon: '✈️', color: 'sky' }
};

const toCents = (n) => Math.round((Number(n) || 0) * 100);
const fromCents = (c) => c / 100;
const getCurrency = () => (session && session.tracker && session.tracker.currency) || '$';
const fmt = (n) => {
  const val = Number(n || 0);
  const absStr = getCurrency() + Math.abs(val).toFixed(2);
  return val < 0 ? `−${absStr}` : absStr;
};
const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function openStoreDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!idbPromise) {
    idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const idb = req.result;
          if (!idb.objectStoreNames.contains(IDB_STORE)) {
            idb.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }
  return idbPromise;
}

async function idbPut(key, value) {
  try {
    const idb = await openStoreDb();
    if (!idb) return;
    await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}

async function idbDelete(key) {
  try {
    const idb = await openStoreDb();
    if (!idb) return;
    await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}

async function idbGet(key) {
  try {
    const idb = await openStoreDb();
    if (!idb) return null;
    return await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch (_) {}
}

function getDeviceTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidTimeZone(tz)) return tz;
  } catch (_) {}
  return 'America/New_York';
}

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    return true;
  } catch (_) {
    return false;
  }
}

function getEffectiveTimeZone(tracker) {
  const tz = tracker && typeof tracker.timeZone === 'string' ? tracker.timeZone.trim() : '';
  return isValidTimeZone(tz) ? tz : getDeviceTimeZone();
}

function populateTimeZoneSelect(selectId, selectedTz) {
  const el = document.getElementById(selectId);
  if (!el) return;
  const deviceTz = getDeviceTimeZone();
  const target = isValidTimeZone(selectedTz) ? selectedTz : deviceTz;
  const options = [...COMMON_TIMEZONES];
  if (!options.some(([val]) => val === deviceTz)) {
    options.unshift([deviceTz, `${deviceTz} (This Device)`]);
  }
  if (!options.some(([val]) => val === target)) {
    options.unshift([target, target]);
  }
  el.innerHTML = options.map(([val, label]) =>
    `<option value="${esc(val)}" ${val === target ? 'selected' : ''}>${esc(label)}</option>`
  ).join('');
  el.value = target;
}

function isStandaloneMode() {
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

function isIOSDevice() {
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');
}

function renderInstallUi() {
  const banner = document.getElementById('pwaInstallBanner');
  const settingsBtn = document.getElementById('settingsInstallBtn');
  const installBtn = document.getElementById('pwaInstallBtn');
  const titleEl = document.getElementById('pwaInstallTitle');
  const subEl = document.getElementById('pwaInstallSub');

  const installed = isStandaloneMode();
  const canPrompt = Boolean(deferredInstallPrompt);
  const ios = isIOSDevice();
  const canOffer = !installed && (canPrompt || ios);

  if (settingsBtn) {
    settingsBtn.classList.toggle('hidden', !canOffer);
    settingsBtn.textContent = ios && !canPrompt
      ? '📲 How to Install on iPhone / iPad'
      : '📲 Install App to Home Screen';
  }

  if (!banner) return;
  let dismissed = false;
  try { dismissed = localStorage.getItem(INSTALL_DISMISS_KEY) === '1'; } catch (_) {}

  if (!canOffer || dismissed) {
    banner.classList.add('hidden');
    return;
  }
  if (titleEl) titleEl.textContent = ios && !canPrompt ? 'Add to iPhone Home Screen' : 'Install for Offline Travel';
  if (subEl) {
    subEl.textContent = ios && !canPrompt
      ? 'Keeps offline data safe from Safari cleanup and enables notifications.'
      : 'Works instantly on flights & cruise Wi-Fi, with automatic sync.';
  }
  if (installBtn) installBtn.textContent = ios && !canPrompt ? 'How to Add' : 'Install';
  banner.classList.remove('hidden');
}

async function triggerPwaInstall() {
  if (deferredInstallPrompt) {
    const promptEv = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice && choice.outcome === 'accepted') {
        toast('App installed for offline travel!');
      }
    } catch (_) {}
    renderInstallUi();
    return;
  }
  if (isIOSDevice()) {
    document.getElementById('iosInstallModal')?.classList.remove('hidden');
  }
}

function updateOfflineBanner() {
  const banner = document.getElementById('offlineBanner');
  const textEl = document.getElementById('offlineBannerText');
  if (!banner) return;
  const offline = navigator.onLine === false;
  const pendingCount = session ? getQueue().filter(i => i.roomId === session.roomId).length : 0;
  if (!offline) {
    banner.classList.add('hidden');
    return;
  }
  if (textEl) {
    textEl.textContent = pendingCount
      ? `Offline Mode — ${pendingCount} change${pendingCount === 1 ? '' : 's'} saved locally and will auto-sync when signal returns.`
      : 'Offline Mode — viewing cached balances; new entries will auto-sync when signal returns.';
  }
  banner.classList.remove('hidden');
}

function parseNonNegNumber(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function isValidHexColor(val) {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

function getEffectiveFeatures() {
  const f = (session && session.tracker && session.tracker.features) || {};
  return {
    enableKidCalculator: f.enableKidCalculator !== false && remoteFlags.enable_kid_calculator !== false,
    enableBorrowRequests: f.enableBorrowRequests !== false && remoteFlags.enable_borrow_requests !== false,
    enableSplitPurchases: f.enableSplitPurchases !== false && remoteFlags.enable_split_purchases !== false,
    enableCloudSnapshots: f.enableCloudSnapshots !== false && remoteFlags.enable_cloud_snapshots !== false
  };
}

function getEffectiveBanner() {
  const t = session && session.tracker;
  const roomText = (t && typeof t.bannerText === 'string' ? t.bannerText : '').trim();
  if (roomText) {
    const rawStyle = String(t.bannerStyle || 'accent').toLowerCase();
    return {
      text: roomText,
      icon: (t.bannerIcon || '✨').trim() || '✨',
      style: ['accent', 'green', 'amber', 'purple'].includes(rawStyle) ? rawStyle : 'accent'
    };
  }
  const remoteText = (remoteFlags.banner_text || '').trim();
  if (remoteText) {
    return {
      text: remoteText,
      icon: remoteFlags.banner_icon || '✨',
      style: remoteFlags.banner_style || 'accent'
    };
  }
  return { text: '', icon: '✨', style: 'accent' };
}

function applyTheme(accentKey) {
  const override = (remoteFlags.accent_override || '').trim();
  const chosen = override || (accentKey || 'sky');
  const root = document.documentElement.style;
  if (isValidHexColor(chosen)) {
    const hex = chosen.trim();
    root.setProperty('--accent', hex);
    root.setProperty('--accent-ink', '#0f172a');
    root.setProperty('--accent-soft', hexToRgba(hex, 0.16));
    return;
  }
  const key = String(chosen).toLowerCase();
  const theme = ACCENTS[key] || ACCENTS.sky;
  root.setProperty('--accent', theme.hex);
  root.setProperty('--accent-ink', theme.ink);
  root.setProperty('--accent-soft', theme.soft);
}

function renderRemoteBanner() {
  const host = document.getElementById('remoteBanner');
  if (!host) return;
  const { text, icon, style } = getEffectiveBanner();
  if (!text || text === dismissedBannerText) {
    host.innerHTML = '';
    return;
  }
  const styleClass = style && style !== 'accent' ? ` style-${style}` : '';
  host.innerHTML = `
    <div class="remote-banner${styleClass}">
      <span>${esc(icon)} ${esc(text)}</span>
      <button type="button" class="remote-banner-close" data-action="dismiss-remote-banner" aria-label="Dismiss announcement">✕</button>
    </div>`;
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
  if (scope === 'settings') {
    const customInput = document.getElementById('setCustomAccent');
    const chip = customInput?.closest('.custom-color-chip');
    const isCustom = isValidHexColor(pickerState.settings.color);
    if (customInput) {
      customInput.value = isCustom
        ? pickerState.settings.color
        : (ACCENTS[pickerState.settings.color]?.hex || '#38bdf8');
    }
    if (chip) chip.classList.toggle('selected', isCustom);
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

function todayLocalStr(timeZone) {
  const tz = isValidTimeZone(timeZone) ? timeZone : getEffectiveTimeZone(session && session.tracker);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch (_) {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

function daysBetweenIso(startIso, endIso) {
  const s = new Date(`${startIso}T00:00:00Z`);
  const e = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.floor((e.getTime() - s.getTime()) / 86400000);
}

function computeAutoDay(startDateStr, totalDays, timeZone) {
  if (!startDateStr) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateStr)) return null;
  const todayIso = todayLocalStr(timeZone);
  const diff = daysBetweenIso(startDateStr, todayIso) + 1;
  return Math.min(totalDays, Math.max(1, diff));
}

function applyAutoDayIfNeeded(tracker) {
  if (!tracker.tripStartDate) return false;
  const tz = getEffectiveTimeZone(tracker);
  const today = todayLocalStr(tz);
  if (tracker.dayOverrideDate === today) return false;
  const autoDay = computeAutoDay(tracker.tripStartDate, tracker.totalDays, tz);
  if (autoDay && autoDay !== tracker.currentDay) {
    tracker.currentDay = autoDay;
    return true;
  }
  return false;
}

function makeBlankTracker() {
  return {
    tripName: 'Vacation Allowance',
    tripIcon: '✈️',
    accentColor: 'sky',
    currency: '$',
    budgetMode: 'daily',
    allowBorrow: true,
    allowNegative: true,
    dailyAllowance: 25,
    totalDays: 6,
    currentDay: 1,
    tripStartDate: '',
    dayOverrideDate: '',
    timeZone: getDeviceTimeZone(),
    kidOrder: ['kid1', 'kid2'],
    kids: {
      kid1: { id: 'kid1', name: 'Kid 1', dailyAllowance: null, transactions: [] },
      kid2: { id: 'kid2', name: 'Kid 2', dailyAllowance: null, transactions: [] }
    }
  };
}

function normalizeTx(t, fallbackDay) {
  const validTypes = ['spend', 'bonus', 'gift'];
  const tx = {
    id: t.id || ('tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
    type: validTypes.includes(t.type) ? t.type : 'spend',
    amount: Number(t.amount) || 0,
    note: t.note || '',
    day: Number(t.day) || fallbackDay || 1,
    timeLabel: t.timeLabel || t.timestamp || '',
    createdAt: Number(t.createdAt) || 0,
    borrowed: Boolean(t.borrowed),
    overBudget: Boolean(t.overBudget)
  };
  if (t.splitGroupId) tx.splitGroupId = String(t.splitGroupId);
  return tx;
}

function recordTxRtdbKeys(roomId, rawTracker) {
  if (!roomId || !rawTracker || !rawTracker.kids || typeof rawTracker.kids !== 'object') return;
  if (!txRtdbKeys[roomId]) txRtdbKeys[roomId] = {};
  Object.entries(rawTracker.kids).forEach(([kidId, rawKid]) => {
    const map = {};
    const rawTx = rawKid && rawKid.transactions;
    if (Array.isArray(rawTx)) {
      rawTx.forEach((t, idx) => {
        if (t && t.id) map[t.id] = String(idx);
      });
    } else if (rawTx && typeof rawTx === 'object') {
      Object.entries(rawTx).forEach(([key, t]) => {
        if (t && t.id) map[t.id] = key;
      });
    }
    txRtdbKeys[roomId][kidId] = map;
  });
}

function extractTxList(rawTx, curDay) {
  if (!rawTx) return [];
  const rawArr = Array.isArray(rawTx) ? rawTx : Object.values(rawTx);
  return rawArr
    .filter(t => t && typeof t === 'object')
    .map(t => normalizeTx(t, curDay))
    .sort((a, b) => ((a.createdAt || 0) - (b.createdAt || 0)) || ((a.day || 1) - (b.day || 1)));
}

function serializeTxForRtdb(tx) {
  const out = {
    id: String(tx.id),
    type: tx.type || 'spend',
    amount: Number(tx.amount) || 0,
    note: String(tx.note || ''),
    day: Math.max(1, Number(tx.day) || 1),
    timeLabel: String(tx.timeLabel || ''),
    createdAt: Number(tx.createdAt) || 0,
    borrowed: Boolean(tx.borrowed),
    overBudget: Boolean(tx.overBudget)
  };
  if (tx.splitGroupId) out.splitGroupId = String(tx.splitGroupId);
  return out;
}

function trackerForRtdb(tracker) {
  const clean = normalizeTracker(JSON.parse(JSON.stringify(tracker)));
  const kidsOut = {};
  getKidOrder(clean).forEach((kidId) => {
    const kid = clean.kids[kidId];
    const txMap = {};
    (kid.transactions || []).forEach((tx) => {
      if (tx && tx.id) txMap[tx.id] = serializeTxForRtdb(tx);
    });
    const kidObj = {
      id: kidId,
      name: kid.name
    };
    if (kid.dailyAllowance !== null && kid.dailyAllowance !== undefined && kid.dailyAllowance !== '') {
      kidObj.dailyAllowance = Number(kid.dailyAllowance);
    }
    if (Object.keys(txMap).length) {
      kidObj.transactions = txMap;
    }
    kidsOut[kidId] = kidObj;
  });
  return {
    ...clean,
    kids: kidsOut
  };
}

function recomputeBorrowedFlags(tracker, kidKey) {
  const list = tracker.kids[kidKey]?.transactions;
  if (!Array.isArray(list)) return;
  const isLump = tracker.budgetMode === 'lump';
  const dailyCents = toCents(getKidDailyAllowance(tracker, kidKey));
  const baseCapCents = dailyCents * tracker.totalDays;
  const order = list
    .map((t, idx) => ({ t, idx }))
    .sort((a, b) =>
      ((a.t.day || 1) - (b.t.day || 1)) ||
      ((a.t.createdAt || 0) - (b.t.createdAt || 0)) ||
      (a.idx - b.idx)
    );

  let spentCents = 0, bonusCents = 0, giftCents = 0;
  order.forEach(({ t }) => {
    const amtCents = toCents(t.amount);
    const unlockedCents = isLump
      ? baseCapCents
      : dailyCents * (Number(t.day) || 1);
    if (t.type === 'bonus') {
      bonusCents += amtCents;
      t.borrowed = false;
      t.overBudget = false;
    } else if (t.type === 'gift') {
      giftCents += amtCents;
      t.borrowed = false;
      t.overBudget = false;
    } else {
      spentCents += amtCents;
      const isOverTrip = (baseCapCents + bonusCents + giftCents - spentCents) < 0;
      t.overBudget = isOverTrip;
      t.borrowed = !isOverTrip && !isLump && (unlockedCents + bonusCents + giftCents - spentCents) < 0;
    }
  });
}

function recomputeAllBorrowed(tracker) {
  getKidOrder(tracker).forEach(k => recomputeBorrowedFlags(tracker, k));
}

function normalizeTracker(parsed) {
  if (parsed && parsed.kids && typeof parsed.kids === 'object' && Object.keys(parsed.kids).length) {
    const totalDays = Math.max(1, Number(parsed.totalDays) || 6);
    const curDay = Math.min(totalDays, Math.max(1, Number(parsed.currentDay) || 1));
    const rawOrder = Array.isArray(parsed.kidOrder)
      ? parsed.kidOrder.filter(k => parsed.kids[k])
      : [];
    Object.keys(parsed.kids).forEach(k => {
      if (!rawOrder.includes(k)) rawOrder.push(k);
    });

    const kids = {};
    rawOrder.forEach((k, idx) => {
      const rawKid = parsed.kids[k] || {};
      const customDaily = (rawKid.dailyAllowance !== null && rawKid.dailyAllowance !== undefined && rawKid.dailyAllowance !== '')
        ? parseNonNegNumber(rawKid.dailyAllowance, null)
        : null;
      kids[k] = {
        id: k,
        name: rawKid.name || `Kid ${idx + 1}`,
        dailyAllowance: customDaily,
        transactions: extractTxList(rawKid.transactions, curDay)
      };
    });

    const rawFeatures = (parsed.features && typeof parsed.features === 'object') ? parsed.features : {};
    const rawAccent = typeof parsed.accentColor === 'string' ? parsed.accentColor.trim() : 'sky';
    const validAccent = ACCENTS[rawAccent] || isValidHexColor(rawAccent) ? rawAccent : 'sky';
    const rawBannerStyle = String(parsed.bannerStyle || 'accent').toLowerCase();
    const rawTz = typeof parsed.timeZone === 'string' ? parsed.timeZone.trim() : '';

    const normalized = {
      tripName: parsed.tripName || 'Vacation Allowance',
      tripIcon: parsed.tripIcon || '✈️',
      accentColor: validAccent,
      currency: parsed.currency || '$',
      budgetMode: parsed.budgetMode === 'lump' ? 'lump' : 'daily',
      allowBorrow: parsed.allowBorrow !== false,
      allowNegative: parsed.allowNegative !== false,
      dailyAllowance: parseNonNegNumber(parsed.dailyAllowance, 25),
      totalDays,
      currentDay: curDay,
      tripStartDate: parsed.tripStartDate || '',
      dayOverrideDate: parsed.dayOverrideDate || '',
      timeZone: isValidTimeZone(rawTz) ? rawTz : '',
      fcmVapidKey: typeof parsed.fcmVapidKey === 'string' ? parsed.fcmVapidKey.trim() : '',
      bannerText: typeof parsed.bannerText === 'string' ? parsed.bannerText.trim().slice(0, 120) : '',
      bannerIcon: typeof parsed.bannerIcon === 'string' && parsed.bannerIcon.trim() ? parsed.bannerIcon.trim().slice(0, 8) : '✨',
      bannerStyle: ['accent', 'green', 'amber', 'purple'].includes(rawBannerStyle) ? rawBannerStyle : 'accent',
      features: {
        enableKidCalculator: rawFeatures.enableKidCalculator !== false,
        enableBorrowRequests: rawFeatures.enableBorrowRequests !== false,
        enableSplitPurchases: rawFeatures.enableSplitPurchases !== false,
        enableCloudSnapshots: rawFeatures.enableCloudSnapshots !== false
      },
      kidOrder: rawOrder,
      kids
    };
    recomputeAllBorrowed(normalized);
    return normalized;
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
    const normalized = {
      tripName: 'Vacation Allowance',
      tripIcon: '✈️',
      accentColor: 'sky',
      currency: '$',
      budgetMode: 'daily',
      allowBorrow: true,
      allowNegative: true,
      dailyAllowance: parseNonNegNumber(parsed.settings.dailyAllowance, 25),
      totalDays,
      currentDay: curDay,
      tripStartDate: '',
      dayOverrideDate: '',
      timeZone: getDeviceTimeZone(),
      kidOrder: ['kid1', 'kid2'],
      kids: {
        kid1: { id: 'kid1', name: k1Name, dailyAllowance: null, transactions: k1Tx },
        kid2: { id: 'kid2', name: k2Name, dailyAllowance: null, transactions: k2Tx }
      }
    };
    recomputeAllBorrowed(normalized);
    return normalized;
  }
  throw new Error('Unrecognized backup structure');
}

function normalizeRoomId(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

function roomRef(roomId) {
  return fbSdk.ref(db, `rooms/${roomId}`);
}

function randomSalt() {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

async function deriveHash(salt, password, kdf) {
  const enc = new TextEncoder();
  if (kdf === 'pbkdf2') {
    const keyMaterial = await crypto.subtle.importKey(
      'raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
  }
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

function cleanJsonString(raw) {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

function saveUiState() {
  try { localStorage.setItem(UI_KEY, JSON.stringify(uiState)); } catch (_) {}
  idbPut(UI_KEY, uiState);
}

function loadUiState() {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.activeTab) uiState.activeTab = parsed.activeTab === 'both' ? 'all' : parsed.activeTab;
      if (parsed.entryMode) uiState.entryMode = parsed.entryMode;
    }
  } catch (_) {}
}

function ensureValidActiveTab() {
  if (!session) return;
  const order = getKidOrder(session.tracker);
  if (uiState.activeTab === 'both') uiState.activeTab = 'all';
  if (uiState.activeTab === 'all' && order.length > 1) return;
  if (!session.tracker.kids[uiState.activeTab]) {
    uiState.activeTab = order[0] || 'kid1';
    saveUiState();
  }
}

function saveSession() {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch (_) {}
  if (session) idbPut(SESSION_KEY, session);
  else idbDelete(SESSION_KEY);
}

function getQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) { return []; }
}

function setQueue(q) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (_) {}
  idbPut(QUEUE_KEY, q);
  updateOfflineBanner();
}

function setStatus(text, dotClass) {
  const el = document.getElementById('syncStatus');
  const dot = document.getElementById('syncDot');
  if (el) el.textContent = text;
  if (dot) dot.className = 'dot ' + (dotClass || '');
}

function toast(msg, undoAction) {
  const el = document.getElementById('toast');
  if (!el) return;
  clearTimeout(window._toastTimer);
  if (undoAction) {
    lastUndo = undoAction;
    el.innerHTML = `<span>${esc(msg)}</span><button class="toast-undo" data-action="undo-delete">Undo</button>`;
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

function snapshotAllTxIds(tracker) {
  const ids = new Set();
  getKidOrder(tracker).forEach(k => {
    (tracker.kids[k]?.transactions || []).forEach(t => {
      if (t && t.id) ids.add(t.id);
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
    tracker.allowNegative = s.allowNegative !== false;
    tracker.dailyAllowance = s.dailyAllowance;
    tracker.totalDays = s.totalDays;
    tracker.currentDay = s.currentDay;
    tracker.tripStartDate = s.tripStartDate;
    tracker.dayOverrideDate = s.dayOverrideDate;
    if (s.timeZone !== undefined) tracker.timeZone = s.timeZone;
    if (s.fcmVapidKey !== undefined) tracker.fcmVapidKey = s.fcmVapidKey;
    if (s.bannerText !== undefined) tracker.bannerText = s.bannerText;
    if (s.bannerIcon !== undefined) tracker.bannerIcon = s.bannerIcon;
    if (s.bannerStyle !== undefined) tracker.bannerStyle = s.bannerStyle;
    if (s.features && typeof s.features === 'object') tracker.features = { ...s.features };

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
  queueRetryAttempt = 0;
  clearQueueRetry();
  await flushQueue();
}

function renderSecurityDiagnostics() {
  const acEl = document.getElementById('diagAppCheck');
  const authEl = document.getElementById('diagAuth');
  const rcEl = document.getElementById('diagRemoteConfig');
  const errEl = document.getElementById('diagErrorText');
  if (!acEl || !authEl) return;

  if (appCheckState.status === 'ok') {
    acEl.textContent = 'Verified ✓';
    acEl.className = 'diag-pill ok';
  } else if (appCheckState.status === 'error') {
    acEl.textContent = 'Failed';
    acEl.className = 'diag-pill err';
  } else {
    acEl.textContent = 'Pending...';
    acEl.className = 'diag-pill warn';
  }

  if (firebaseAuthState.status === 'ok' && firebaseAuthState.uid) {
    const shortUid = firebaseAuthState.uid.slice(0, 6);
    authEl.textContent = `Signed in (${shortUid}…)`;
    authEl.className = 'diag-pill ok';
  } else if (firebaseAuthState.status === 'error') {
    authEl.textContent = 'Unavailable';
    authEl.className = 'diag-pill err';
  } else {
    authEl.textContent = 'Pending...';
    authEl.className = 'diag-pill warn';
  }

  if (rcEl) {
    if (remoteConfigState.status === 'ok') {
      const extras = [];
      if (remoteFlags.banner_text) extras.push('Banner');
      if (remoteFlags.accent_override) extras.push('Theme');
      if (remoteFlags.use_server_auth_function) extras.push('Server Auth');
      rcEl.textContent = extras.length ? `Live (${extras.join(', ')})` : 'Live ✓';
      rcEl.className = 'diag-pill ok';
    } else {
      rcEl.textContent = 'Defaults';
      rcEl.className = 'diag-pill warn';
    }
  }

  const snapSection = document.getElementById('cloudSnapshotsSection');
  if (snapSection) {
    snapSection.classList.toggle('hidden', !getEffectiveFeatures().enableCloudSnapshots);
  }

  if (errEl) {
    const msgs = [];
    if (appCheckState.error) msgs.push(`App Check: ${appCheckState.error}`);
    if (firebaseAuthState.error) msgs.push(`Anonymous Auth: ${firebaseAuthState.error}`);
    if (msgs.length) {
      errEl.textContent = msgs.join(' | ');
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }
}

function loadNotifPref() {
  try {
    notifsEnabled = localStorage.getItem(NOTIF_PREF_KEY) === '1';
  } catch (_) {
    notifsEnabled = false;
  }
  try {
    const raw = localStorage.getItem(NOTIF_KID_KEY);
    notifKidByRoom = raw ? (JSON.parse(raw) || {}) : {};
  } catch (_) {
    notifKidByRoom = {};
  }
}

function saveNotifPref(val) {
  notifsEnabled = Boolean(val);
  try {
    localStorage.setItem(NOTIF_PREF_KEY, notifsEnabled ? '1' : '0');
  } catch (_) {}
}

function getNotifKidKey() {
  if (!session || session.role !== 'kid') return '';
  const raw = notifKidByRoom[session.roomId] || '';
  if (raw && session.tracker && session.tracker.kids && session.tracker.kids[raw]) return raw;
  return '';
}

function saveNotifKidKey(kidKey) {
  if (!session) return;
  notifKidByRoom[session.roomId] = kidKey || '';
  try {
    localStorage.setItem(NOTIF_KID_KEY, JSON.stringify(notifKidByRoom));
  } catch (_) {}
}

function getNotifTargetLabel() {
  if (!session) return '';
  if (session.role === 'adult') return 'All kids + borrow requests + banners';
  const k = getNotifKidKey();
  if (k && session.tracker?.kids?.[k]?.name) {
    return `${session.tracker.kids[k].name} only + announcements`;
  }
  return 'All kids + announcements';
}

function getActiveVapidKey() {
  return (session && session.tracker && session.tracker.fcmVapidKey) || DEFAULT_FCM_VAPID_KEY || '';
}

function renderNotifModal() {
  if (!session) return;
  const roleEl = document.getElementById('notifRoleSummary');
  const kidSection = document.getElementById('notifKidSection');
  const chipsEl = document.getElementById('notifKidChips');
  const isKid = session.role === 'kid';

  if (roleEl) {
    roleEl.textContent = isKid
      ? 'Kid View: choose your name below so this phone only alerts you for your own purchases, bonuses, gifts, and room announcements.'
      : 'Parent View: this device receives all notifications—every kid’s purchases, bonuses, gifts, borrow requests, and room announcements.';
  }
  if (kidSection) {
    kidSection.classList.toggle('hidden', !isKid);
  }
  if (isKid && chipsEl) {
    const selected = getNotifKidKey();
    const order = getKidOrder(session.tracker);
    chipsEl.innerHTML = order.map(k => `
      <button type="button" class="notif-kid-btn ${selected === k ? 'selected' : ''}" data-action="pick-notif-kid" data-kid="${esc(k)}">
        ${esc(session.tracker.kids[k].name)}
      </button>
    `).join('') + `
      <button type="button" class="notif-kid-btn ${!selected ? 'selected' : ''}" data-action="pick-notif-kid" data-kid="">
        All Kids
      </button>`;
  }
  updateNotifUi();
}

function updateNotifUi(customNote) {
  const supported = 'Notification' in window;
  const perm = supported ? Notification.permission : 'unsupported';
  const active = supported && perm === 'granted' && notifsEnabled;

  const topBtn = document.getElementById('notifTopBtn');
  if (topBtn) {
    topBtn.classList.toggle('active-notif', active);
    topBtn.textContent = active ? '🔔' : '🔕';
    topBtn.title = active
      ? `Notifications On (${getNotifTargetLabel()})`
      : 'Notifications Off (tap to configure)';
  }

  const copyTokenBtn = document.getElementById('copyFcmTokenBtn');
  if (copyTokenBtn) {
    copyTokenBtn.classList.toggle('hidden', !(active && fcmRegisteredToken));
  }

  let statusMsg = '';
  let btnLabel = active ? '🔕 Mute Notifications on This Device' : '🔔 Enable Notifications on This Device';
  let btnDisabled = false;

  if (customNote) {
    statusMsg = customNote;
  } else if (!supported) {
    statusMsg = 'Browser notifications are unavailable here (on iOS, Add to Home Screen first).';
    btnLabel = 'Notifications Unavailable';
    btnDisabled = true;
  } else if (perm === 'denied') {
    statusMsg = 'Blocked by browser/OS (permission: denied). On Android: long-press the app icon → App info → Notifications → Allow (or Chrome site settings → Notifications).';
    btnLabel = '🔔 Retry Notification Permission';
  } else if (active) {
    const fcmNote = fcmRegisteredToken ? ' • FCM Push active' : ' • Live alerts active';
    const targetNote = session ? ` • ${getNotifTargetLabel()}` : '';
    statusMsg = `Enabled on this device${fcmNote}${targetNote}.`;
  } else {
    statusMsg = session && session.role === 'kid'
      ? `Off right now. Enable to get alerts for ${getNotifTargetLabel()}.`
      : 'Receive alerts for purchases, ⭐ Bonuses, 🎁 Gifts, borrow requests, and room banners.';
  }

  [
    [document.getElementById('notifStatusText'), document.getElementById('settingsNotifBtn')],
    [document.getElementById('notifModalStatusText'), document.getElementById('notifModalToggleBtn')]
  ].forEach(([sEl, bEl]) => {
    if (sEl) sEl.textContent = statusMsg;
    if (bEl) {
      bEl.disabled = btnDisabled;
      bEl.textContent = btnLabel;
    }
  });
}

async function showLocalNotification(title, body, tag) {
  if (!notifsEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = swRegistration || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration());
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, { body, tag: tag || 'vacation-allowance', renotify: true });
      return;
    }
    new Notification(title, { body, tag: tag || 'vacation-allowance' });
  } catch (_) {}
}

async function syncFcmTokenRecord() {
  if (!session || !fcmRegisteredToken) return;
  const user = await ensureFirebaseAuth();
  if (!user || !fbSdk || !db) return;
  try {
    await fbSdk.set(fbSdk.ref(db, `rooms/${session.roomId}/fcmTokens/${user.uid}`), {
      token: fcmRegisteredToken,
      role: session.role,
      kidKey: session.role === 'kid' ? getNotifKidKey() : '',
      updatedAt: Date.now()
    });
  } catch (err) {
    console.warn('[FCM] Failed to update token record:', err);
  }
}

async function registerFcmIfConfigured(showFeedback = false) {
  if (!session || !notifsEnabled || !('Notification' in window) || Notification.permission !== 'granted') return false;
  if (navigator.onLine === false) return false;
  const vapidKey = getActiveVapidKey().trim();
  if (!vapidKey) {
    updateNotifUi();
    return false;
  }
  try {
    await ensureFirebaseReady();
    const mod = await import(`${FIREBASE_SDK_BASE}firebase-messaging.js`);
    const supported = await mod.isSupported();
    if (!supported) {
      if (showFeedback) toast('FCM Web Push is not supported in this browser; live alerts remain active');
      return false;
    }
    if (!fcmMessaging) {
      fcmMessaging = mod.getMessaging(firebaseApp);
      mod.onMessage(fcmMessaging, (payload) => {
        const n = payload?.notification || payload?.data || {};
        const tag = payload?.data?.tag || 'fcm-fg';
        if (n.title || n.body) {
          toast(`${n.title || 'Alert'}${n.body ? ': ' + n.body : ''}`);
          showLocalNotification(n.title || 'Vacation Allowance', n.body || '', tag);
        }
      });
    }
    const reg = swRegistration || (navigator.serviceWorker && await navigator.serviceWorker.ready);
    const token = await withTimeout(
      mod.getToken(fcmMessaging, { vapidKey, serviceWorkerRegistration: reg }),
      10000,
      'FCM Push token'
    );
    if (token) {
      fcmRegisteredToken = token;
      await syncFcmTokenRecord();
      updateNotifUi();
      if (showFeedback) toast('FCM Web Push registered for this device!');
      return true;
    }
  } catch (err) {
    console.warn('[FCM] Push registration failed:', err);
    if (showFeedback) toast('FCM setup note: ' + formatFirebaseError(err, false));
  }
  return false;
}

async function toggleDeviceNotifications(fromSettings = false) {
  if (!('Notification' in window)) {
    const msg = 'Notifications require a supported browser (or Home Screen PWA on iOS).';
    toast(msg);
    updateNotifUi(msg);
    return;
  }
  if (Notification.permission === 'granted' && notifsEnabled) {
    saveNotifPref(false);
    fcmRegisteredToken = '';
    if (session && firebaseAuth?.currentUser && fbSdk && db) {
      fbSdk.remove(fbSdk.ref(db, `rooms/${session.roomId}/fcmTokens/${firebaseAuth.currentUser.uid}`)).catch(() => {});
    }
    updateNotifUi();
    toast('Notifications muted on this device');
    return;
  }
  let perm = Notification.permission;
  if (perm !== 'granted') {
    try {
      perm = await Notification.requestPermission();
    } catch (err) {
      const msg = 'Notification request failed: ' + (err?.message || String(err));
      saveNotifPref(false);
      updateNotifUi(msg);
      toast(msg);
      return;
    }
  }
  if (perm !== 'granted') {
    saveNotifPref(false);
    const msg = perm === 'denied'
      ? 'Blocked (permission: denied). Enable Notifications in your phone App Info or Chrome Site Settings for coreylanier.github.io.'
      : 'Prompt dismissed (permission: default). Tap again or allow Notifications in Chrome Site Settings.';
    updateNotifUi(msg);
    toast(msg);
    return;
  }
  saveNotifPref(true);
  updateNotifUi();
  toast('Notifications enabled on this device!');
  await registerFcmIfConfigured(fromSettings);
}

function renderAlertsBanner() {
  const host = document.getElementById('alertsBanner');
  if (!host) return;
  if (!session || session.role !== 'adult') {
    host.innerHTML = '';
    return;
  }
  const alerts = Object.values(latestRoomAlerts || {})
    .filter(a => a && a.type === 'borrow_request')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (!alerts.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = alerts.map(a => {
    const isOver = /over trip budget/i.test(a.note || '');
    const heading = isOver
      ? `🙋 ${esc(a.kidName)} wants to go over trip budget`
      : `🙋 ${esc(a.kidName)} wants to borrow ahead`;
    const detail = isOver
      ? `Item: ${fmt(a.amount)} (${fmt(a.borrowAmount || a.amount)} over remaining trip total)`
      : `Item: ${fmt(a.amount)}${a.borrowAmount > 0 ? ` (borrows ${fmt(a.borrowAmount)} from future days)` : ''}${a.note ? ` — ${esc(a.note)}` : ''}`;
    return `
      <div class="alert-card">
        <div>
          <strong>${heading}</strong><br/>
          <span>${detail}</span>
        </div>
        <button type="button" class="alert-dismiss" data-action="dismiss-alert" data-id="${esc(a.id)}">Dismiss</button>
      </div>`;
  }).join('');
}

async function sendBorrowRequestAlert() {
  if (!session || session.role !== 'kid' || !pendingKidBorrow) return;
  const user = await ensureFirebaseAuth();
  if (!fbSdk || !db) {
    toast('You are offline — try again when connected.');
    return;
  }
  if (!user && firebaseAuthState.error) {
    toast('Could not send request: ' + firebaseAuthState.error);
    return;
  }
  const id = 'al_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const payload = {
    id,
    type: 'borrow_request',
    kidKey: pendingKidBorrow.kidKey,
    kidName: pendingKidBorrow.kidName,
    amount: pendingKidBorrow.amount,
    borrowAmount: pendingKidBorrow.borrowAmount,
    note: String(pendingKidBorrow.note || '').slice(0, 200),
    createdAt: Date.now(),
    fromUid: user ? user.uid : 'kid'
  };
  try {
    await withTimeout(fbSdk.set(fbSdk.ref(db, `rooms/${session.roomId}/alerts/${id}`), payload), RTDB_TIMEOUT_MS, 'Sending request');
    toast(pendingKidBorrow.isOverBudget ? 'Sent over-budget request to parents!' : 'Sent borrow request to parents!');
  } catch (err) {
    console.error('[RTDB] sendBorrowRequestAlert failed:', err);
    toast('Request failed: ' + formatFirebaseError(err));
  }
}

async function dismissRoomAlert(alertId) {
  if (!session || session.role !== 'adult' || !alertId) return;
  try {
    await ensureFirebaseReady();
    await fbSdk.remove(fbSdk.ref(db, `rooms/${session.roomId}/alerts/${alertId}`));
    delete latestRoomAlerts[alertId];
    renderAlertsBanner();
  } catch (err) {
    toast('Dismiss failed: ' + formatFirebaseError(err));
  }
}

function buildSnapshotSummary(tracker) {
  const order = getKidOrder(tracker);
  let spentCents = 0;
  let txCount = 0;
  order.forEach(k => {
    (tracker.kids[k]?.transactions || []).forEach(t => {
      txCount++;
      if (t.type !== 'bonus' && t.type !== 'gift') spentCents += toCents(t.amount);
    });
  });
  const cur = tracker.currency || '$';
  return `Day ${tracker.currentDay}/${tracker.totalDays} • ${order.length} kid${order.length === 1 ? '' : 's'} • ${txCount} entr${txCount === 1 ? 'y' : 'ies'} • ${cur}${fromCents(spentCents).toFixed(2)} spent`;
}

async function saveCloudSnapshot(label, trigger = 'manual', silent = false) {
  if (!session || session.role !== 'adult') return false;
  if (navigator.onLine === false) {
    if (!silent) toast('Offline — cloud snapshots require a connection');
    return false;
  }
  const btn = !silent ? document.querySelector('[data-action="save-snapshot"]') : null;
  const statusEl = document.getElementById('snapshotStatus');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Saving Snapshot...';
  }
  if (!silent && statusEl) {
    statusEl.textContent = '';
    statusEl.classList.add('hidden');
  }
  try {
    await ensureFirebaseAuth();
    if (!fbSdk || !db) throw new Error('Offline — Firebase unavailable');
    if (session.auth && session.auth.adultHash) {
      await syncAdultUidAccess(session.roomId, session.auth.adultHash);
    }
    const cleanTracker = trackerForRtdb(session.tracker);
    const snapId = 'snap_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    const snapshotObj = {
      id: snapId,
      createdAt: Date.now(),
      label: String(label || 'Manual Snapshot').slice(0, 120),
      trigger: String(trigger || 'manual').slice(0, 40),
      summary: buildSnapshotSummary(session.tracker).slice(0, 160),
      tracker: cleanTracker
    };
    const snapRef = fbSdk.ref(db, `rooms/${session.roomId}/snapshots/${snapId}`);
    try {
      await withTimeout(fbSdk.set(snapRef, snapshotObj), RTDB_TIMEOUT_MS, 'Saving cloud snapshot');
    } catch (firstErr) {
      if (
        /permission_denied|permission-denied/i.test(`${firstErr?.code || ''} ${firstErr?.message || ''}`) &&
        session.auth &&
        session.auth.adultHash
      ) {
        await syncAdultUidAccess(session.roomId, session.auth.adultHash);
        await withTimeout(fbSdk.set(snapRef, snapshotObj), RTDB_TIMEOUT_MS, 'Saving cloud snapshot');
      } else {
        throw firstErr;
      }
    }
    latestRoomSnapshots[snapId] = snapshotObj;

    // Prune oldest snapshots beyond MAX_SNAPSHOTS
    const sorted = Object.values(latestRoomSnapshots)
      .filter(s => s && s.id)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (sorted.length > MAX_SNAPSHOTS) {
      const toRemove = sorted.slice(MAX_SNAPSHOTS);
      await Promise.all(
        toRemove.map(s => {
          delete latestRoomSnapshots[s.id];
          return fbSdk.remove(fbSdk.ref(db, `rooms/${session.roomId}/snapshots/${s.id}`)).catch(() => {});
        })
      );
    }
    renderSnapshotList();
    if (!silent) toast('Cloud snapshot saved!');
    return true;
  } catch (err) {
    console.warn('[Snapshot] Failed to save snapshot:', err);
    const detail = formatFirebaseError(err);
    if (!silent) {
      if (statusEl) {
        statusEl.textContent = 'Snapshot failed: ' + detail;
        statusEl.classList.remove('hidden');
      }
      toast('Snapshot error: ' + detail);
    }
    return false;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '📸 Save Cloud Snapshot Now';
    }
  }
}

async function maybeCreateDailySnapshot() {
  if (!session || session.role !== 'adult' || !getEffectiveFeatures().enableCloudSnapshots) return;
  const key = `${session.roomId}:${todayLocalStr()}`;
  try {
    if (localStorage.getItem(DAILY_SNAP_KEY) === key) return;
  } catch (_) {}
  const ok = await saveCloudSnapshot(`Daily Backup (${todayLocalStr()})`, 'auto-daily', true);
  if (ok) {
    try { localStorage.setItem(DAILY_SNAP_KEY, key); } catch (_) {}
  }
}

function renderSnapshotList() {
  const host = document.getElementById('snapshotList');
  if (!host) return;
  const items = Object.values(latestRoomSnapshots || {})
    .filter(s => s && s.id && s.tracker)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (!items.length) {
    host.innerHTML = '<div style="font-size:0.76rem; color:var(--muted); padding:6px 0;">No cloud snapshots yet. Tap above to save one.</div>';
    return;
  }
  host.innerHTML = items.map(s => {
    const dt = new Date(s.createdAt || Date.now());
    const stamp = dt.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const badge = (s.trigger || '').startsWith('auto') ? 'Auto' : 'Manual';
    return `
      <div class="snapshot-row">
        <div class="snapshot-meta">
          <div class="snapshot-title">${esc(s.label || 'Snapshot')} <span class="badge badge-split">${badge}</span></div>
          <div class="snapshot-sub">${esc(stamp)} • ${esc(s.summary || '')}</div>
        </div>
        <button type="button" class="mini-btn" data-action="restore-snapshot" data-id="${esc(s.id)}" style="font-size:0.74rem; padding:4px 9px;">Restore</button>
      </div>
    `;
  }).join('');
}

async function restoreCloudSnapshot(snapId) {
  if (!session || session.role !== 'adult') return;
  const snap = latestRoomSnapshots[snapId];
  if (!snap || !snap.tracker) {
    toast('Snapshot not found');
    return;
  }
  if (!confirm(`Restore "${snap.label}"? A safety snapshot of your current room will be saved first.`)) return;
  await saveCloudSnapshot(`Before Restore (${todayLocalStr()})`, 'auto-pre-restore', true);
  const normalized = normalizeTracker(snap.tracker);
  await enqueueMutation({ type: 'IMPORT_TRACKER', tracker: normalized });
  document.getElementById('settingsModal').classList.add('hidden');
  toast('Restored snapshot: ' + snap.label);
}

function clearQueueRetry() {
  if (queueRetryTimer) {
    clearTimeout(queueRetryTimer);
    queueRetryTimer = null;
  }
}

function scheduleQueueRetry() {
  clearQueueRetry();
  if (!session || session.role !== 'adult') return;
  const pending = getQueue().filter(i => i.roomId === session.roomId);
  if (!pending.length) return;
  queueRetryAttempt = Math.min(queueRetryAttempt + 1, 5);
  const baseMs = Math.min(45000, 3000 * Math.pow(2, queueRetryAttempt - 1));
  const jitter = Math.floor(Math.random() * 1000);
  queueRetryTimer = setTimeout(() => {
    queueRetryTimer = null;
    if (session && navigator.onLine !== false) {
      flushQueue();
    }
  }, baseMs + jitter);
}

function getKnownRtdbTxKey(roomId, kidKey, txId) {
  return txRtdbKeys[roomId]?.[kidKey]?.[txId] || null;
}

function setKnownRtdbTxKey(roomId, kidKey, txId, rtdbKey) {
  if (!txRtdbKeys[roomId]) txRtdbKeys[roomId] = {};
  if (!txRtdbKeys[roomId][kidKey]) txRtdbKeys[roomId][kidKey] = {};
  txRtdbKeys[roomId][kidKey][txId] = rtdbKey;
}

function buildPartialRoomUpdates(roomId, roomQ) {
  const updates = {};
  const addedKeys = [];
  const touchedTx = new Set();
  const markTouched = (kidKey, key) => {
    const token = `${kidKey}:${key}`;
    if (touchedTx.has(token)) return false;
    touchedTx.add(token);
    return true;
  };
  for (const item of roomQ) {
    const mut = item.mut;
    if (mut.type === 'ADD_TX') {
      const tx = serializeTxForRtdb(mut.tx);
      if (!markTouched(mut.kidKey, tx.id)) return null;
      updates[`tracker/kids/${mut.kidKey}/transactions/${tx.id}`] = tx;
      addedKeys.push([mut.kidKey, tx.id, tx.id]);
    } else if (mut.type === 'ADD_SPLIT_TX') {
      const entries = Array.isArray(mut.entries) ? mut.entries : [];
      if (!entries.length) return null;
      for (const { kidKey, tx: rawTx } of entries) {
        const tx = serializeTxForRtdb(rawTx);
        if (!markTouched(kidKey, tx.id)) return null;
        updates[`tracker/kids/${kidKey}/transactions/${tx.id}`] = tx;
        addedKeys.push([kidKey, tx.id, tx.id]);
      }
    } else if (mut.type === 'RESTORE_TX') {
      const items = Array.isArray(mut.items) ? mut.items : [{ kidKey: mut.kidKey, tx: mut.tx }];
      for (const { kidKey, tx: rawTx } of items) {
        const tx = serializeTxForRtdb(rawTx);
        const key = getKnownRtdbTxKey(roomId, kidKey, tx.id) || tx.id;
        if (!markTouched(kidKey, key)) return null;
        updates[`tracker/kids/${kidKey}/transactions/${key}`] = tx;
        addedKeys.push([kidKey, tx.id, key]);
      }
    } else if (mut.type === 'EDIT_TX') {
      const targets = Array.isArray(mut.targets)
        ? mut.targets
        : [{ kidKey: mut.kidKey, txId: mut.txId, updates: mut.updates }];
      for (const { kidKey, txId, updates: u } of targets) {
        const key = getKnownRtdbTxKey(roomId, kidKey, txId);
        if (!key || !markTouched(kidKey, key)) return null; // Fall back to transaction if legacy key isn't loaded or tx was already touched
        const base = `tracker/kids/${kidKey}/transactions/${key}`;
        if (u.type !== undefined) updates[`${base}/type`] = u.type;
        if (u.day !== undefined) updates[`${base}/day`] = Math.max(1, Number(u.day) || 1);
        if (u.amount !== undefined) updates[`${base}/amount`] = Number(u.amount) || 0;
        if (u.note !== undefined) updates[`${base}/note`] = String(u.note || '');
      }
    } else if (mut.type === 'DELETE_TX') {
      const targets = Array.isArray(mut.targets) ? mut.targets : [{ kidKey: mut.kidKey, txId: mut.txId }];
      for (const { kidKey, txId } of targets) {
        const key = getKnownRtdbTxKey(roomId, kidKey, txId);
        if (!key || !markTouched(kidKey, key)) return null; // Fall back to transaction if legacy key isn't loaded or tx was already touched
        updates[`tracker/kids/${kidKey}/transactions/${key}`] = null;
      }
    } else if (mut.type === 'SET_DAY') {
      updates['tracker/currentDay'] = mut.currentDay;
      if (mut.dayOverrideDate !== undefined) updates['tracker/dayOverrideDate'] = mut.dayOverrideDate;
    } else {
      return null; // UPDATE_SETTINGS and IMPORT_TRACKER use full transaction
    }
  }
  updates['updatedAt'] = Date.now();
  return { updates, addedKeys };
}

async function flushQueue() {
  if (!session || session.role !== 'adult' || isFlushing) return;
  const roomQ = getQueue().filter(item => item.roomId === session.roomId);
  if (!roomQ.length) {
    clearQueueRetry();
    queueRetryAttempt = 0;
    return;
  }

  if (navigator.onLine === false) {
    setStatus(`Room ${session.roomId} • Offline (${roomQ.length} queued)`, 'warn');
    updateOfflineBanner();
    return;
  }

  isFlushing = true;
  let succeeded = false;
  setStatus(`Saving ${session.roomId}...`, 'warn');

  try {
    const user = await ensureFirebaseAuth();
    if (!fbSdk || !db) throw new Error('Offline — Firebase SDK unavailable');
    const uid = user ? user.uid : null;
    const flushedIds = new Set(roomQ.map(item => item.mutId));
    const partial = buildPartialRoomUpdates(session.roomId, roomQ);

    if (partial) {
      // Conflict-free multi-path update for transactions & day changes (zero full-room contention)
      try {
        await withTimeout(
          fbSdk.update(roomRef(session.roomId), partial.updates),
          RTDB_TIMEOUT_MS,
          'Syncing changes'
        );
      } catch (firstErr) {
        if (
          /permission_denied|permission-denied/i.test(`${firstErr?.code || ''} ${firstErr?.message || ''}`) &&
          session.auth &&
          session.auth.adultHash
        ) {
          await syncAdultUidAccess(session.roomId, session.auth.adultHash);
          await withTimeout(
            fbSdk.update(roomRef(session.roomId), partial.updates),
            RTDB_TIMEOUT_MS,
            'Syncing changes'
          );
        } else {
          throw firstErr;
        }
      }

      partial.addedKeys.forEach(([kidKey, txId, key]) => setKnownRtdbTxKey(session.roomId, kidKey, txId, key));
      succeeded = true;
      queueRetryAttempt = 0;
      clearQueueRetry();

      const remainingAll = getQueue().filter(item => !flushedIds.has(item.mutId));
      setQueue(remainingAll);
      saveSession();
      render();

      const newlyQueuedForRoom = remainingAll.filter(item => item.roomId === session.roomId);
      if (!newlyQueuedForRoom.length) {
        setStatus(`Room ${session.roomId} • Adult View (Live)`, 'live');
        maybeCreateDailySnapshot();
      }
    } else {
      const hasDayMut = roomQ.some(i => i.mut.type === 'SET_DAY' || i.mut.type === 'UPDATE_SETTINGS');

      const txResult = await withTimeout(
        fbSdk.runTransaction(
          roomRef(session.roomId),
          (remote) => {
            if (remote === null) return remote;
            if (!remote.auth && !remote.tracker) return; // abort

            const merged = {
              auth: remote.auth || session.auth,
              tracker: normalizeTracker(remote.tracker || makeBlankTracker())
            };
            if (!hasDayMut) applyAutoDayIfNeeded(merged.tracker);
            roomQ.forEach(item => applyMutationToState(merged, item.mut));

            const nextRoom = {
              ...remote,
              updatedAt: Date.now(),
              tracker: trackerForRtdb(merged.tracker)
            };
            if (remote.auth) {
              const adultPasswordChanged = merged.auth && merged.auth.adultHash !== remote.auth.adultHash;
              let nextAdultUids = adultPasswordChanged ? {} : { ...(remote.adultUids || {}) };
              if (uid && merged.auth && merged.auth.adultHash) {
                nextAdultUids[uid] = merged.auth.adultHash;
              }
              nextRoom.auth = merged.auth;
              if (Object.keys(nextAdultUids).length) {
                nextRoom.adultUids = nextAdultUids;
              }
            }
            return nextRoom;
          },
          { applyLocally: false }
        ),
        RTDB_TIMEOUT_MS,
        'Saving room changes'
      );

      const finalVal = txResult.snapshot.val();
      if (!txResult.committed || !finalVal || (!finalVal.auth && !finalVal.tracker)) {
        throw new Error('Room missing or transaction aborted');
      }

      succeeded = true;
      queueRetryAttempt = 0;
      clearQueueRetry();

      const remainingAll = getQueue().filter(item => !flushedIds.has(item.mutId));
      setQueue(remainingAll);

      recordTxRtdbKeys(session.roomId, finalVal.tracker);
      const committedState = {
        auth: finalVal.auth || session.auth,
        tracker: normalizeTracker(finalVal.tracker || makeBlankTracker())
      };
      const newlyQueuedForRoom = remainingAll.filter(item => item.roomId === session.roomId);
      newlyQueuedForRoom.forEach(item => applyMutationToState(committedState, item.mut));

      session.auth = committedState.auth;
      session.tracker = committedState.tracker;
      latestRoomSnapshots = finalVal.snapshots || latestRoomSnapshots;
      latestRoomAlerts = finalVal.alerts || latestRoomAlerts;
      saveSession();
      render();

      if (!newlyQueuedForRoom.length) {
        setStatus(`Room ${session.roomId} • Adult View (Live)`, 'live');
        maybeCreateDailySnapshot();
      }
    }
  } catch (err) {
    console.error('[RTDB] flushQueue failed:', err);
    const detail = formatFirebaseError(err);
    const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
    const terminal = isTerminalFirebaseError(err);
    setStatus(
      terminal
        ? `Room ${session.roomId} • Save blocked: ${detail}`
        : `Room ${session.roomId} • Offline/Retrying (${pendingCount} queued)`,
      terminal ? 'err' : 'warn'
    );
    if (terminal) {
      toast('Save error: ' + detail);
    } else {
      scheduleQueueRetry();
    }
  } finally {
    isFlushing = false;
    if (succeeded && session && getQueue().some(i => i.roomId === session.roomId)) {
      flushQueue();
    }
  }
}

async function persistAutoDayIfAdult(changed) {
  if (changed && session && session.role === 'adult') {
    await enqueueMutation({
      type: 'SET_DAY',
      currentDay: session.tracker.currentDay,
      dayOverrideDate: ''
    });
  }
}

function stopRealtimeSync() {
  if (typeof unsubscribeRoom === 'function') {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }
}

function startRealtimeSync() {
  stopRealtimeSync();
  if (!session) return;
  const activeRoomId = session.roomId;

  ensureFirebaseAuth().finally(() => {
    if (!session || session.roomId !== activeRoomId || !fbSdk || !db) return;
    stopRealtimeSync();

    unsubscribeRoom = fbSdk.onValue(
      roomRef(activeRoomId),
      (snapshot) => {
        if (!session || session.roomId !== activeRoomId) return;
        const data = snapshot.val();
        if (!data || (!data.auth && !data.tracker)) {
          // Verify directly against Firebase twice (bypassing local cache) before ever locking out
          confirmRoomTrulyMissing(activeRoomId).then((trulyMissing) => {
            if (!trulyMissing || !session || session.roomId !== activeRoomId) return;
            lockApp(
              activeRoomId,
              `Room "${activeRoomId}" was not found in the vacation-allowance database. Create a new room or double-check the Room ID.`
            );
          });
          return;
        }

        const prevTxIds = knownTxIds;
        const prevBannerText = knownBannerText;
        const prevAlerts = knownAlertIds;
        recordTxRtdbKeys(activeRoomId, data.tracker);
        const incomingTracker = normalizeTracker(data.tracker || makeBlankTracker());
        const autoChanged = applyAutoDayIfNeeded(incomingTracker);

        const pending = getQueue().filter(i => i.roomId === activeRoomId);
        const merged = { auth: data.auth || session.auth, tracker: incomingTracker };
        pending.forEach(item => applyMutationToState(merged, item.mut));

        const isKid = session.role === 'kid';
        const targetKidKey = isKid ? getNotifKidKey() : '';

        getKidOrder(merged.tracker).forEach(k => {
          const kidName = merged.tracker.kids[k]?.name || 'Kid';
          const shouldNotifyKid = !isKid || !targetKidKey || targetKidKey === k;
          (merged.tracker.kids[k]?.transactions || []).forEach(t => {
            if (!t || !t.id || prevTxIds.has(t.id) || localSubmittedTxIds.has(t.id)) return;
            if (!shouldNotifyKid) return;

            const notePart = t.note ? ` (${t.note})` : '';
            if (t.type === 'bonus') {
              if (isKid) triggerBonusCelebration(kidName, t.amount);
              showLocalNotification(
                '⭐ Bonus Earned!',
                `${kidName} earned +${fmt(t.amount)}${notePart}!`,
                `tx-${t.id}`
              );
            } else if (t.type === 'gift') {
              showLocalNotification(
                '🎁 Gift Money Added!',
                `${kidName} received +${fmt(t.amount)}${notePart}!`,
                `tx-${t.id}`
              );
            } else {
              showLocalNotification(
                '🛍️ Purchase Logged',
                `${kidName} spent ${fmt(t.amount)}${notePart}`,
                `tx-${t.id}`
              );
            }
          });
        });
        knownTxIds = snapshotAllTxIds(merged.tracker);

        const incomingBanner = (merged.tracker.bannerText || '').trim();
        if (incomingBanner && incomingBanner !== prevBannerText && incomingBanner !== localSubmittedBannerText) {
          const bIcon = merged.tracker.bannerIcon || '✨';
          const bTitle = `${bIcon} ${merged.tracker.tripName || 'Room Announcement'}`;
          toast(`${bIcon} ${incomingBanner}`);
          showLocalNotification(bTitle, incomingBanner, `banner-${Date.now()}`);
        }
        knownBannerText = incomingBanner;
        if (incomingBanner === localSubmittedBannerText) localSubmittedBannerText = '';

        latestRoomSnapshots = data.snapshots || {};
        latestRoomAlerts = data.alerts || {};
        const nextAlertIds = new Set(Object.keys(latestRoomAlerts));
        if (session.role === 'adult') {
          Object.values(latestRoomAlerts).forEach(al => {
            if (al && al.type === 'borrow_request' && !prevAlerts.has(al.id)) {
              const msg = `${al.kidName} asked to borrow ${fmt(al.borrowAmount || al.amount)} ahead!`;
              toast('🙋 ' + msg);
              showLocalNotification('🙋 Borrow-Ahead Request', msg, `alert-${al.id}`);
            }
          });
        }
        knownAlertIds = nextAlertIds;

        session.auth = merged.auth;
        session.tracker = merged.tracker;
        saveSession();
        render();
        renderAlertsBanner();
        renderSnapshotList();

        const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View';
        if (pending.length) {
          setStatus(`Room ${activeRoomId} • Offline (${pending.length} queued)`, 'warn');
        } else {
          setStatus(`Room ${activeRoomId} • ${roleLabel} (Live)`, 'live');
        }

        if (autoChanged && !pending.length) persistAutoDayIfAdult(true);
      },
      (err) => {
        console.error('[RTDB] startRealtimeSync failed:', err);
        if (!session || session.roomId !== activeRoomId) return;
        const detail = formatFirebaseError(err);
        const pendingCount = getQueue().filter(i => i.roomId === activeRoomId).length;
        const terminal = isTerminalFirebaseError(err);
        setStatus(
          pendingCount
            ? `Room ${activeRoomId} • Offline/Retrying (${pendingCount} queued)`
            : (terminal ? `Room ${activeRoomId} • Sync error: ${detail}` : `Room ${activeRoomId} • Reconnecting...`),
          terminal ? 'err' : 'warn'
        );
        if (terminal) toast('Live sync error: ' + detail);
      }
    );
  });
}

async function pullTrackerFromCloud(showMsg) {
  if (!session) return;
  if (navigator.onLine === false) {
    const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
    setStatus(
      pendingCount
        ? `Room ${session.roomId} • Offline (${pendingCount} queued)`
        : `Room ${session.roomId} • Offline (Cached)`,
      'warn'
    );
    updateOfflineBanner();
    if (showMsg) toast('You are offline — showing cached trip data');
    return;
  }
  setStatus(`Syncing ${session.roomId}...`, 'warn');
  try {
    if (session.role === 'adult') await flushQueue();
    const snap = await readRoomOnce(session.roomId, 'Loading room');
    const data = snap.val();
    if (!data || (!data.auth && !data.tracker)) {
      const trulyMissing = await confirmRoomTrulyMissing(session.roomId);
      if (!trulyMissing) {
        setStatus(`Room ${session.roomId} • Reconnecting...`, 'warn');
        return;
      }
      lockApp(
        session.roomId,
        `Room "${session.roomId}" was not found in the vacation-allowance database. Create a new room or double-check the Room ID.`
      );
      return;
    }
    recordTxRtdbKeys(session.roomId, data.tracker);
    const incomingTracker = normalizeTracker(data.tracker || makeBlankTracker());
    const autoChanged = applyAutoDayIfNeeded(incomingTracker);

    const pending = getQueue().filter(i => i.roomId === session.roomId);
    const merged = { auth: data.auth || session.auth, tracker: incomingTracker };
    pending.forEach(item => applyMutationToState(merged, item.mut));

    session.auth = merged.auth;
    session.tracker = merged.tracker;
    latestRoomSnapshots = data.snapshots || {};
    latestRoomAlerts = data.alerts || {};
    knownAlertIds = new Set(Object.keys(latestRoomAlerts));
    knownTxIds = snapshotAllTxIds(session.tracker);
    knownBannerText = (session.tracker.bannerText || '').trim();
    saveSession();
    render();
    renderAlertsBanner();
    renderSnapshotList();

    const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View';
    if (pending.length) {
      setStatus(`Room ${session.roomId} • Offline (${pending.length} queued)`, 'warn');
    } else {
      setStatus(`Room ${session.roomId} • ${roleLabel} (Live)`, 'live');
      if (autoChanged) await persistAutoDayIfAdult(true);
    }
    if (showMsg) toast('Synced room ' + session.roomId);
  } catch (err) {
    console.error('[RTDB] pullTrackerFromCloud failed:', err);
    const detail = formatFirebaseError(err);
    const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
    const terminal = isTerminalFirebaseError(err);
    setStatus(
      pendingCount
        ? `Room ${session.roomId} • Offline/Retrying (${pendingCount} queued)`
        : (terminal ? `Room ${session.roomId} • Error: ${detail}` : `Room ${session.roomId} • Offline (Cached)`),
      terminal ? 'err' : 'warn'
    );
    if (showMsg || terminal) {
      toast('Sync error: ' + detail);
    }
  }
}

function lockApp(prefillRoom, reason) {
  const prevRoomId = session ? session.roomId : null;
  const wasAdult = session && session.role === 'adult';
  clearQueueRetry();
  stopRealtimeSync();
  if (wasAdult && prevRoomId) {
    revokeAdultUidAccess(prevRoomId);
  }
  session = null;
  latestRoomSnapshots = {};
  latestRoomAlerts = {};
  knownAlertIds = new Set();
  pendingKidBorrow = null;
  lastRenderedSig = '';
  lastRenderedTab = null;
  applyTheme('sky');
  document.title = 'Vacation Allowance Tracker';
  saveSession();
  try { sessionStorage.removeItem(LEGACY_SESSION_KEY); } catch (_) {}
  const alertsEl = document.getElementById('alertsBanner');
  if (alertsEl) alertsEl.innerHTML = '';
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('settingsModal').classList.add('hidden');
  document.getElementById('editTxModal').classList.add('hidden');
  document.getElementById('splitDelModal').classList.add('hidden');
  document.getElementById('authGate').classList.remove('hidden');
  document.getElementById('gatePassword').value = '';
  document.getElementById('createAdultPass').value = '';
  document.getElementById('createKidPass').value = '';
  if (reason) {
    showGateError(reason);
  } else {
    document.getElementById('gateError').classList.add('hidden');
  }
  if (prefillRoom) document.getElementById('gateRoomId').value = prefillRoom;
}

function showGateError(msg) {
  const el = document.getElementById('gateError');
  el.textContent = msg;
  el.classList.remove('hidden');
}

async function handleJoinRoomViaServer(roomId, password) {
  await ensureFirebaseAuth();
  const verifyFn = await getCallableFunction('verifyRoomPassword');
  let res;
  try {
    res = await withTimeout(verifyFn({ roomId, password }), RTDB_TIMEOUT_MS, 'Server password verification');
  } catch (err) {
    console.error('[Functions] verifyRoomPassword failed:', err);
    throw new Error(formatFirebaseError(err));
  }
  const payload = res?.data;
  if (!payload || !payload.role || !payload.tracker) {
    throw new Error('Unexpected response from server verification.');
  }
  recordTxRtdbKeys(roomId, payload.tracker);
  const tracker = normalizeTracker(payload.tracker);
  const autoChanged = applyAutoDayIfNeeded(tracker);
  session = {
    roomId,
    role: payload.role,
    auth: { serverVerified: true },
    tracker
  };
  latestRoomSnapshots = payload.snapshots || {};
  latestRoomAlerts = payload.alerts || {};
  knownAlertIds = new Set(Object.keys(latestRoomAlerts));
  knownTxIds = snapshotAllTxIds(tracker);
  knownBannerText = (tracker.bannerText || '').trim();
  saveSession();
  enterUnlockedApp();
  if (autoChanged) await persistAutoDayIfAdult(true);
  toast(`Unlocked ${roomId} (${payload.role === 'adult' ? 'Adult View' : 'Kid View'} • Server Auth)`);
}

async function handleJoinRoom(roomId, password) {
  if (remoteFlags.use_server_auth_function) {
    return handleJoinRoomViaServer(roomId, password);
  }

  let snap;
  try {
    snap = await readRoomOnce(roomId, 'Connecting to room');
  } catch (err) {
    console.error('[RTDB] handleJoinRoom read failed:', err);
    throw new Error('Could not load room: ' + formatFirebaseError(err));
  }
  const data = snap.val();
  if (!data || (!data.auth && !data.tracker)) {
    throw new Error('Room not found. Switch to "Create New Room" to start one.');
  }
  if (!data.auth || (!data.auth.salt && !data.auth.adultSalt)) {
    return handleJoinRoomViaServer(roomId, password);
  }

  const adultSalt = data.auth.adultSalt || data.auth.salt;
  const adultKdf = data.auth.adultKdf || 'sha256';
  const kidSalt = data.auth.kidSalt || data.auth.salt;
  const kidKdf = data.auth.kidKdf || 'sha256';

  let role = null;
  if (data.auth.adultHash && (await deriveHash(adultSalt, password, adultKdf)) === data.auth.adultHash) role = 'adult';
  else if (data.auth.kidHash && (await deriveHash(kidSalt, password, kidKdf)) === data.auth.kidHash) role = 'kid';
  if (!role) throw new Error('Incorrect password for room ' + roomId);

  if (role === 'adult') {
    await syncAdultUidAccess(roomId, data.auth.adultHash);
  } else {
    await revokeAdultUidAccess(roomId);
  }

  recordTxRtdbKeys(roomId, data.tracker);
  const tracker = normalizeTracker(data.tracker || makeBlankTracker());
  const autoChanged = applyAutoDayIfNeeded(tracker);
  session = { roomId, role, auth: data.auth, tracker };
  latestRoomSnapshots = data.snapshots || {};
  latestRoomAlerts = data.alerts || {};
  knownAlertIds = new Set(Object.keys(latestRoomAlerts));
  knownTxIds = snapshotAllTxIds(tracker);
  knownBannerText = (tracker.bannerText || '').trim();
  saveSession();
  enterUnlockedApp();
  if (autoChanged) await persistAutoDayIfAdult(true);
  toast(`Unlocked ${roomId} (${role === 'adult' ? 'Adult View' : 'Kid View'})`);
}

async function handleCreateRoom(roomId, adultPass, kidPass) {
  if (adultPass.length < 4 || kidPass.length < 4) {
    throw new Error('Both Adult and Kid passwords must be at least 4 characters.');
  }
  if (adultPass === kidPass) {
    throw new Error('Adult and Kid passwords must be different.');
  }

  const roster = readRoster('create');
  if (!roster.length) throw new Error('Add at least one kid.');

  const user = await ensureFirebaseAuth();
  if (!fbSdk || !db) throw new Error('Connect to the internet to create a new room.');

  let checkSnap;
  try {
    checkSnap = await readRoomOnce(roomId, 'Checking room availability');
  } catch (err) {
    console.error('[RTDB] handleCreateRoom check failed:', err);
    throw new Error('Could not check room: ' + formatFirebaseError(err));
  }
  const existing = checkSnap.val();
  if (existing && existing.auth) {
    throw new Error('Room ' + roomId + ' already exists. Use "Join Existing Room".');
  }

  const adultSalt = randomSalt();
  const kidSalt = randomSalt();
  const auth = {
    salt: adultSalt,
    adultSalt,
    adultKdf: 'pbkdf2',
    kidSalt,
    kidKdf: 'pbkdf2',
    adultHash: await deriveHash(adultSalt, adultPass, 'pbkdf2'),
    kidHash: await deriveHash(kidSalt, kidPass, 'pbkdf2')
  };

  const totalDays = Math.max(1, Number(document.getElementById('createDays').value) || 6);
  const dailyAllowance = parseNonNegNumber(document.getElementById('createDaily').value, 25);
  const tripStartDate = document.getElementById('createStartDate').value || '';
  const selectedTz = document.getElementById('createTimeZone')?.value || getDeviceTimeZone();
  const timeZone = isValidTimeZone(selectedTz) ? selectedTz : getDeviceTimeZone();
  const kids = {};
  const kidOrder = [];
  roster.forEach((entry, idx) => {
    const id = 'kid' + (idx + 1);
    kidOrder.push(id);
    kids[id] = { id, name: entry.name, dailyAllowance: entry.dailyAllowance, transactions: [] };
  });

  const tracker = normalizeTracker({
    tripName: document.getElementById('createTripName').value.trim() || 'Vacation Allowance',
    tripIcon: pickerState.create.icon || '✈️',
    accentColor: pickerState.create.color || 'sky',
    currency: document.getElementById('createCurrency').value || '$',
    budgetMode: document.getElementById('createBudgetMode').value === 'lump' ? 'lump' : 'daily',
    allowBorrow: document.getElementById('createAllowBorrow').checked,
    allowNegative: document.getElementById('createAllowNegative')?.checked !== false,
    dailyAllowance,
    totalDays,
    currentDay: computeAutoDay(tripStartDate, totalDays, timeZone) || 1,
    tripStartDate,
    dayOverrideDate: '',
    timeZone,
    fcmVapidKey: '',
    kidOrder,
    kids
  });

  const initialPayload = { updatedAt: Date.now(), auth, tracker: trackerForRtdb(tracker) };
  if (user) {
    initialPayload.adultUids = { [user.uid]: auth.adultHash };
  }

  try {
    await withTimeout(fbSdk.set(roomRef(roomId), initialPayload), RTDB_TIMEOUT_MS, 'Creating room');
  } catch (err) {
    console.error('[RTDB] handleCreateRoom write failed:', err);
    throw new Error('Could not create room: ' + formatFirebaseError(err));
  }

  session = { roomId, role: 'adult', auth, tracker };
  latestRoomSnapshots = {};
  latestRoomAlerts = {};
  knownAlertIds = new Set();
  uiState.activeTab = kidOrder[0];
  saveUiState();
  knownTxIds = new Set();
  knownBannerText = '';
  saveSession();
  enterUnlockedApp();
  saveCloudSnapshot('Initial Room Setup', 'auto-init', true);
  toast('Created & unlocked room ' + roomId);
}

function enterUnlockedApp() {
  document.getElementById('authGate').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  const roleLabel = session.role === 'adult' ? 'Adult View' : 'Kid View';
  const offline = navigator.onLine === false;
  const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
  if (offline) {
    setStatus(
      pendingCount
        ? `Room ${session.roomId} • Offline (${pendingCount} queued)`
        : `Room ${session.roomId} • Offline (Cached)`,
      'warn'
    );
  } else {
    setStatus(`Room ${session.roomId} • ${roleLabel}`, 'live');
  }
  requestPersistentStorage();
  updateOfflineBanner();
  renderInstallUi();
  updateNotifUi();
  renderRemoteBanner();
  renderAlertsBanner();
  render(true);
  if (!offline) {
    startRealtimeSync();
    if (session.role === 'adult') flushQueue();
    registerFcmIfConfigured(false);
  }
}

function calcStats(kidKey) {
  const { totalDays, currentDay, budgetMode } = session.tracker;
  const kidDaily = getKidDailyAllowance(session.tracker, kidKey);
  const dailyCents = toCents(kidDaily);
  const baseCapCents = dailyCents * totalDays;
  const unlockedCents = budgetMode === 'lump' ? baseCapCents : dailyCents * currentDay;
  let spentCents = 0, bonusCents = 0, giftCents = 0;

  (session.tracker.kids[kidKey]?.transactions || []).forEach(t => {
    const c = toCents(t.amount);
    if (t.type === 'bonus') bonusCents += c;
    else if (t.type === 'gift') giftCents += c;
    else spentCents += c;
  });

  const availableTodayCents = (unlockedCents + bonusCents + giftCents) - spentCents;
  const borrowedCents = Math.max(0, -availableTodayCents);
  const totalRemainingCents = (baseCapCents + bonusCents + giftCents) - spentCents;

  return {
    kidDaily,
    unlocked: fromCents(unlockedCents),
    baseCap: fromCents(baseCapCents),
    spent: fromCents(spentCents),
    bonus: fromCents(bonusCents),
    gift: fromCents(giftCents),
    availableToday: fromCents(availableTodayCents),
    borrowed: fromCents(borrowedCents),
    totalRemaining: fromCents(totalRemainingCents)
  };
}

function calcProgressPct(st) {
  const pool = st.baseCap + st.bonus + st.gift;
  if (pool <= 0) return 0;
  return Math.max(0, Math.min(100, (st.totalRemaining / pool) * 100));
}

function progressClass(pct) {
  if (pct <= 20) return 'low';
  if (pct <= 50) return 'mid';
  return '';
}

function getSelectedSplitKids() {
  const boxes = [...document.querySelectorAll('.split-kid-cb')];
  if (!boxes.length) return getKidOrder(session.tracker);
  return boxes.filter(b => b.checked).map(b => b.value);
}

function getSplitShares(totalCents, kidKeys) {
  const n = kidKeys.length;
  if (!n) return [];
  const existingGroups = new Set();
  getKidOrder(session.tracker).forEach(k => {
    (session.tracker.kids[k]?.transactions || []).forEach(t => {
      if (t.splitGroupId) existingGroups.add(t.splitGroupId);
    });
  });
  const base = Math.floor(totalCents / n);
  const rem = totalCents % n;
  const offset = existingGroups.size % n;
  const shares = new Array(n).fill(base);
  for (let i = 0; i < rem; i++) {
    shares[(offset + i) % n] += 1;
  }
  return shares;
}

function checkSplitValidation(totalCents, selectedKids) {
  if (!selectedKids.length) {
    return { valid: false, status: 'nokids', shares: [], message: 'Select at least one kid to split with.' };
  }
  if (totalCents <= 0) return { valid: false, status: 'empty', shares: [], message: '' };

  const shares = getSplitShares(totalCents, selectedKids);
  const isLump = session.tracker.budgetMode === 'lump';
  const allowBorrow = session.tracker.allowBorrow !== false;
  const allowNegative = session.tracker.allowNegative !== false;
  const nextDay = session.tracker.currentDay + 1;

  const overBlocked = [];
  const overApprove = [];
  const blocked = [];
  const borrows = [];

  selectedKids.forEach((kKey, i) => {
    const share = shares[i];
    const st = calcStats(kKey);
    const name = session.tracker.kids[kKey].name;
    const availCents = toCents(st.availableToday);
    const remCents = toCents(st.totalRemaining);

    if (share > remCents) {
      if (!allowNegative) {
        overBlocked.push(`${name} (${fmt(st.totalRemaining)} left)`);
      } else {
        const newBal = fromCents(remCents - share);
        overApprove.push(`${name} goes to ${fmt(newBal)}`);
      }
    } else if (!isLump && share > availCents) {
      if (!allowBorrow) {
        blocked.push(`${name} (${fmt(Math.max(0, st.availableToday))} today)`);
      } else {
        const borrowAmt = share - Math.max(0, availCents);
        const dailyCents = toCents(st.kidDaily);
        const newBorrowed = toCents(st.borrowed) + borrowAmt;
        const nextStart = Math.max(0, dailyCents - newBorrowed);
        const nextPart = nextDay <= session.tracker.totalDays
          ? ` (Day ${nextDay} starts at ${fmt(fromCents(nextStart))})`
          : '';
        borrows.push(`${name} borrows ${fmt(fromCents(borrowAmt))}${nextPart}`);
      }
    }
  });

  if (overBlocked.length) {
    return { valid: false, status: 'exceeds', shares, message: `Negative balances are turned off. Exceeds trip total for ${overBlocked.join(', ')}.` };
  }
  if (blocked.length) {
    return { valid: false, status: 'exceeds', shares, message: `Borrowing ahead is turned off. Exceeds today's balance for ${blocked.join(', ')}.` };
  }
  if (overApprove.length) {
    const parts = [...overApprove, ...borrows];
    return { valid: true, status: 'over_approve', shares, message: `Over trip budget: ${parts.join('; ')}. Adult approve?` };
  }
  if (borrows.length) {
    return { valid: true, status: 'borrow', shares, message: `${borrows.join('; ')}. Adult approve?` };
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
        <div class="stat-box"><div class="stat-label">${totalLeft < 0 ? 'Over Budget' : 'Carry-Home Left'}</div><div class="stat-val ${totalLeft < 0 ? 'over' : 'pos'}" style="font-size:1.1rem;">${fmt(fromCents(totalLeft))}</div></div>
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
                ${t.overBudget ? '<span class="badge badge-over">Over Budget</span>' : ''}
                ${!t.overBudget && t.borrowed ? '<span class="badge badge-borrow">Borrowed</span>' : ''}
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
  alertEl.classList.remove('over-box');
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
  const allowNegative = session.tracker.allowNegative !== false;
  const needsBorrow = !isLump && amtCents > 0 && amtCents > availCents;
  const exceedsCap = amtCents > 0 && amtCents > remCents;

  if (exceedsCap) {
    alertEl.classList.remove('hidden');
    alertEl.classList.add('over-box');
    if (!allowNegative) {
      document.getElementById('borrowMsg').textContent = `Exceeds total trip remaining (${fmt(st.totalRemaining)}). Enable negative balances in Room settings to allow.`;
      checkEl.classList.add('hidden');
      btnEl.disabled = true;
    } else {
      const newBal = fromCents(remCents - amtCents);
      const overBy = fromCents(amtCents - Math.max(0, remCents));
      const msg = remCents > 0
        ? `Exceeds remaining ${fmt(st.totalRemaining)} by ${fmt(overBy)} → balance goes to ${fmt(newBal)}. Adult approve?`
        : `Already over budget → balance will go to ${fmt(newBal)}. Adult approve?`;
      document.getElementById('borrowMsg').textContent = msg;
      checkEl.classList.remove('hidden');
      btnEl.disabled = !checkEl.checked;
    }
  } else if (needsBorrow && !allowBorrow) {
    alertEl.classList.remove('hidden');
    document.getElementById('borrowMsg').textContent = `Borrowing ahead is turned off. Available today: ${fmt(Math.max(0, st.availableToday))}.`;
    checkEl.classList.add('hidden');
    btnEl.disabled = true;
  } else if (needsBorrow) {
    alertEl.classList.remove('hidden');
    checkEl.classList.remove('hidden');
    const borrowCents = amtCents - Math.max(0, availCents);
    const nextDay = session.tracker.currentDay + 1;
    const dailyCents = toCents(st.kidDaily);
    const newBorrowedTotal = toCents(st.borrowed) + borrowCents;
    const nextDayStart = Math.max(0, dailyCents - newBorrowedTotal);
    const impactText = nextDay <= session.tracker.totalDays
      ? ` → Day ${nextDay} starts with ${fmt(fromCents(nextDayStart))} (instead of ${fmt(st.kidDaily)}).`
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
  alertEl.classList.remove('over-box');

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
    .map((k, i) => `${session.tracker.kids[k].name}: ${fmt(fromCents(check.shares[i]))}`)
    .join(' • ');

  if (check.status === 'exceeds') {
    alertEl.classList.remove('hidden');
    alertEl.classList.add('over-box');
    msgEl.textContent = check.message;
    checkEl.classList.add('hidden');
    btnEl.disabled = true;
  } else if (check.status === 'over_approve') {
    alertEl.classList.remove('hidden');
    alertEl.classList.add('over-box');
    msgEl.textContent = check.message;
    checkEl.classList.remove('hidden');
    btnEl.disabled = !checkEl.checked;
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
  const reqBtn = document.getElementById('kidBorrowReqBtn');
  if (!input || !out || uiState.activeTab === 'all') return;

  pendingKidBorrow = null;
  if (reqBtn) {
    reqBtn.classList.add('hidden');
    reqBtn.textContent = '🙋 Ask Parent to Borrow Ahead';
  }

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
  const allowNegative = session.tracker.allowNegative !== false;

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
      ? ` Day ${nextDay} would start with ${fmt(fromCents(nextStart))}.`
      : '';
    out.className = 'calc-result borrow';
    out.textContent = `You'd need to borrow ${fmt(fromCents(borrowCents))} from future days.${dayNote} Ask a parent first!`;
    pendingKidBorrow = {
      kidKey: uiState.activeTab,
      kidName: session.tracker.kids[uiState.activeTab]?.name || 'Kid',
      amount: fromCents(priceCents),
      borrowAmount: fromCents(borrowCents),
      note: '',
      isOverBudget: false
    };
    if (reqBtn && getEffectiveFeatures().enableBorrowRequests) reqBtn.classList.remove('hidden');
  } else {
    const shortByCents = priceCents - Math.max(0, remCents);
    const newBal = fromCents(remCents - priceCents);
    out.className = 'calc-result over';
    if (allowNegative) {
      out.textContent = `That's ${fmt(fromCents(shortByCents))} over your trip total (balance would be ${fmt(newBal)}). Ask a parent if you can go over!`;
      pendingKidBorrow = {
        kidKey: uiState.activeTab,
        kidName: session.tracker.kids[uiState.activeTab]?.name || 'Kid',
        amount: fromCents(priceCents),
        borrowAmount: fromCents(shortByCents),
        note: 'Over trip budget',
        isOverBudget: true
      };
      if (reqBtn && getEffectiveFeatures().enableBorrowRequests) {
        reqBtn.textContent = '🙋 Ask Parent to Go Over Budget';
        reqBtn.classList.remove('hidden');
      }
    } else {
      out.textContent = `Not enough left—that's ${fmt(fromCents(shortByCents))} over your remaining trip total (${fmt(st.totalRemaining)}).`;
    }
  }
}

function buildRenderSignature() {
  return JSON.stringify({
    role: session.role,
    tab: uiState.activeTab,
    mode: uiState.entryMode,
    tracker: session.tracker,
    remoteFlags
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
  renderRemoteBanner();
  const effFeatures = getEffectiveFeatures();
  const headerText = `${t.tripIcon || '✈️'} ${t.tripName || 'Vacation Allowance'}`;
  document.getElementById('appTitle').textContent = headerText;
  document.title = t.tripName || 'Vacation Allowance Tracker';

  document.querySelector('[data-action="open-settings"]').classList.toggle('hidden', !isAdult);
  document.getElementById('dayControls').classList.toggle('hidden', !isAdult);
  document.getElementById('dayLabel').textContent = `Trip Day ${t.currentDay} of ${t.totalDays}`;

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

    const splitCard = (!isAdult || !effFeatures.enableSplitPurchases) ? '' : `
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
      const isOver = st.totalRemaining < 0;
      const availLabel = isOver ? 'Over Budget' : (isLump ? 'Available Now' : (st.availableToday < 0 ? 'Borrowed Ahead' : 'Available Today'));
      const availCls = isOver ? 'over' : (st.availableToday < 0 ? 'neg' : 'pos');
      const availText = isOver ? fmt(st.totalRemaining) : fmt(Math.abs(st.availableToday));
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
              <div class="stat-label">${availLabel}</div>
              <div class="stat-val ${availCls}">${availText}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">${isOver ? 'Trip Balance' : 'Total Trip Left'}</div>
              <div class="stat-val ${isOver ? 'over' : ''}">${fmt(st.totalRemaining)}</div>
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
    const isOver = st.totalRemaining < 0;

    const kidCalcCardHtml = !effFeatures.enableKidCalculator ? '' : `
      <div class="card">
        <div style="font-weight:700; font-size:0.9rem; margin-bottom:8px;">🛍️ Can I Afford It?</div>
        <input type="number" id="kidCalcInput" placeholder="Enter price tag (${esc(getCurrency())}0.00)" step="0.01" min="0" inputmode="decimal" />
        <div id="kidCalcResult" class="calc-result">Type a price to check if you can afford it.</div>
        <button type="button" id="kidBorrowReqBtn" class="secondary-btn hidden" data-action="send-borrow-req" style="margin-top:8px;">🙋 Ask Parent to Borrow Ahead</button>
      </div>`;

    const heroClass = isOver ? 'over' : (st.availableToday < 0 ? 'borrowed' : '');
    const heroLabel = isOver
      ? `${esc(activeName)}, you are over your trip budget`
      : (st.availableToday < 0 ? 'Borrowed from future days' : `${esc(activeName)}, you have this much to spend${isLump ? '' : ' today'}!`);
    const heroColor = isOver ? 'var(--red)' : (st.availableToday < 0 ? 'var(--amber)' : 'var(--green)');
    const heroVal = isOver ? fmt(st.totalRemaining) : fmt(Math.abs(st.availableToday));

    const kidHeroHtml = isAdult ? '' : `
      <div class="kid-hero ${heroClass}">
        <div class="kid-hero-label">${heroLabel}</div>
        <div class="kid-hero-val" style="color:${heroColor};">${heroVal}</div>
        <div style="font-size:0.78rem; color:var(--muted);">${isOver ? 'Trip balance:' : 'Total left for the trip:'} <strong style="color:${isOver ? 'var(--red)' : 'var(--text)'};">${fmt(st.totalRemaining)}</strong></div>
      </div>
      ${kidCalcCardHtml}`;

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
          <div id="borrowAlert" class="borrow-box hidden">
            <span id="borrowMsg">Exceeds today's balance. Adult approval required:</span>
            <input type="checkbox" id="borrowCheck" style="width:22px; height:22px; flex-shrink:0;" />
          </div>
          <button type="submit" id="submitBtn" class="submit-btn ${btnClass}">${submitLabel}</button>
        </form>
      </div>`;

    const walletAvailLabel = isOver ? 'Over Budget' : (isLump ? 'Available Now' : (st.availableToday < 0 ? 'Borrowed Ahead' : 'Available Today'));
    const walletAvailCls = isOver ? 'over' : (st.availableToday < 0 ? 'neg' : 'pos');
    const walletAvailText = isOver ? fmt(st.totalRemaining) : fmt(Math.abs(st.availableToday));

    view.innerHTML = `
      ${kidHeroHtml}
      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
          <strong style="font-size:1.1rem;">${esc(activeName)}'s Wallet</strong>
          <div>
            ${st.bonus > 0 ? `<span class="badge badge-bonus">⭐ +${fmt(st.bonus)}</span>` : ''}
            ${st.gift > 0 ? `<span class="badge badge-gift">🎁 +${fmt(st.gift)}</span>` : ''}
          </div>
        </div>
        <div class="hero-grid">
          <div class="stat-box">
            <div class="stat-label">${walletAvailLabel}</div>
            <div class="stat-val ${walletAvailCls}">${walletAvailText}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${isOver ? 'Trip Balance' : 'Total Trip Left'}</div>
            <div class="stat-val ${isOver ? 'over' : ''}">${fmt(st.totalRemaining)}</div>
          </div>
        </div>
        <div class="progress-wrap"><div class="progress-fill ${progressClass(pct)}" style="width:${pct}%"></div></div>
      </div>
      ${adultFormHtml}
      ${renderSummary(activeKey)}
      ${renderHistory(activeKey, isAdult)}
    `;

    if (isAdult) {
      const amtInput = document.getElementById('amtInput');
      const noteInput = document.getElementById('noteInput');
      const borrowCheck = document.getElementById('borrowCheck');
      if (amtInput && savedInputs.amt !== null && savedInputs.amt !== undefined) amtInput.value = savedInputs.amt;
      if (noteInput && savedInputs.note !== null && savedInputs.note !== undefined) noteInput.value = savedInputs.note;
      if (borrowCheck && savedInputs.borrow) borrowCheck.checked = true;
      if (amtInput) amtInput.addEventListener('input', evaluateForm);
      if (borrowCheck) borrowCheck.addEventListener('change', evaluateForm);
      document.getElementById('txForm')?.addEventListener('submit', handleTxSubmit);
      evaluateForm();
    } else {
      const calcInput = document.getElementById('kidCalcInput');
      if (calcInput && savedInputs.kidCalc !== null && savedInputs.kidCalc !== undefined) calcInput.value = savedInputs.kidCalc;
      if (calcInput) calcInput.addEventListener('input', evaluateKidCalc);
      evaluateKidCalc();
    }
  }

  const detailsEl = document.getElementById('summaryDetails');
  if (detailsEl) {
    detailsEl.addEventListener('toggle', () => {
      summaryOpen = detailsEl.open;
      const hint = detailsEl.querySelector('summary span:last-child');
      if (hint) hint.textContent = `Tap to ${summaryOpen ? 'collapse ▴' : 'expand ▾'}`;
    });
  }

  if (savedInputs.activeId) {
    const el = document.getElementById(savedInputs.activeId);
    if (el) el.focus();
  }
}

async function handleTxSubmit(e) {
  e.preventDefault();
  if (!session || session.role !== 'adult') return;
  const amtEl = document.getElementById('amtInput');
  const noteEl = document.getElementById('noteInput');
  const borrowCheck = document.getElementById('borrowCheck');
  const amtCents = toCents(amtEl.value);
  if (amtCents <= 0) return;

  const kKey = uiState.activeTab;
  const st = calcStats(kKey);
  const isLump = session.tracker.budgetMode === 'lump';
  const allowBorrow = session.tracker.allowBorrow !== false;
  const allowNegative = session.tracker.allowNegative !== false;
  const exceedsCap = amtCents > toCents(st.totalRemaining);

  if (uiState.entryMode === 'spend') {
    if (exceedsCap) {
      if (!allowNegative) {
        toast(`Exceeds remaining trip budget (${fmt(st.totalRemaining)})`);
        return;
      }
      if (!borrowCheck || !borrowCheck.checked) {
        toast('Check adult approval to allow negative balance');
        return;
      }
    } else if (!isLump && amtCents > toCents(st.availableToday)) {
      if (!allowBorrow) {
        toast('Borrowing ahead is turned off for this room');
        return;
      }
      if (!borrowCheck || !borrowCheck.checked) {
        toast('Check adult approval to borrow from future days');
        return;
      }
    }
  }

  const amt = fromCents(amtCents);
  const note = noteEl.value.trim();
  const overBudget = uiState.entryMode === 'spend' && exceedsCap;
  const borrowed = !overBudget && !isLump && uiState.entryMode === 'spend' && amtCents > toCents(st.availableToday);
  const now = new Date();
  const tx = {
    id: 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    type: uiState.entryMode,
    amount: amt,
    note,
    day: session.tracker.currentDay,
    timeLabel: now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    createdAt: Date.now(),
    borrowed,
    overBudget
  };

  amtEl.value = '';
  noteEl.value = '';
  if (borrowCheck) borrowCheck.checked = false;

  localSubmittedTxIds.add(tx.id);
  await enqueueMutation({ type: 'ADD_TX', kidKey: kKey, tx });
  toast(tx.type === 'bonus' ? 'Bonus added!' : (tx.type === 'gift' ? 'Gift added!' : 'Purchase logged!'));
}

async function handleSplitSubmit(e) {
  e.preventDefault();
  if (!session || session.role !== 'adult') return;
  const amtEl = document.getElementById('splitAmtInput');
  const noteEl = document.getElementById('splitNoteInput');
  const borrowCheck = document.getElementById('splitBorrowCheck');
  const selectedKids = getSelectedSplitKids();
  const totalCents = toCents(amtEl.value);
  const check = checkSplitValidation(totalCents, selectedKids);

  if (check.status === 'empty' || check.status === 'nokids') return;
  if (check.status === 'exceeds') {
    toast(check.message);
    return;
  }
  if ((check.status === 'borrow' || check.status === 'over_approve') && (!borrowCheck || !borrowCheck.checked)) {
    toast(check.status === 'over_approve' ? 'Check adult approval to go over trip budget' : 'Check adult approval to borrow from future days');
    return;
  }

  const isLump = session.tracker.budgetMode === 'lump';
  const note = noteEl.value.trim() || 'Shared purchase';
  const now = new Date();
  const timeLabel = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const ts = Date.now();
  const splitGroupId = selectedKids.length > 1
    ? ('sp_' + ts + '_' + Math.random().toString(36).slice(2, 6))
    : '';

  const entries = selectedKids.map((kKey, idx) => {
    const shareCents = check.shares[idx];
    const st = calcStats(kKey);
    const overBudget = shareCents > toCents(st.totalRemaining);
    const tx = {
      id: `tx_${ts}_s${idx}`,
      type: 'spend',
      amount: fromCents(shareCents),
      note,
      day: session.tracker.currentDay,
      timeLabel,
      createdAt: ts + idx,
      borrowed: !overBudget && !isLump && shareCents > toCents(st.availableToday),
      overBudget
    };
    if (splitGroupId) tx.splitGroupId = splitGroupId;
    return { kidKey: kKey, tx };
  });

  amtEl.value = '';
  noteEl.value = '';
  if (borrowCheck) borrowCheck.checked = false;
  entries.forEach(({ tx }) => localSubmittedTxIds.add(tx.id));
  await enqueueMutation({ type: 'ADD_SPLIT_TX', entries });
  toast('Split purchase logged!');
}

async function applyJsonText(rawText) {
  if (!session || session.role !== 'adult') throw new Error('Adult access required');
  const parsed = normalizeTracker(JSON.parse(cleanJsonString(rawText)));
  await saveCloudSnapshot(`Before JSON Import (${todayLocalStr()})`, 'auto-pre-import', true);
  await enqueueMutation({ type: 'IMPORT_TRACKER', tracker: parsed });
  document.getElementById('settingsModal').classList.add('hidden');
  toast('Backup imported & synced!');
}

document.getElementById('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const roomId = normalizeRoomId(document.getElementById('gateRoomId').value);
  document.getElementById('gateError').classList.add('hidden');
  if (!roomId || roomId.length < 2) {
    showGateError('Enter a valid Room ID (letters/numbers).');
    return;
  }
  const submitBtn = document.getElementById('gateSubmitBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = gateMode === 'join' ? 'Connecting...' : 'Creating...';
  try {
    if (gateMode === 'join') {
      await handleJoinRoom(roomId, document.getElementById('gatePassword').value);
    } else {
      await handleCreateRoom(
        roomId,
        document.getElementById('createAdultPass').value,
        document.getElementById('createKidPass').value
      );
    }
  } catch (err) {
    showGateError(err?.message || formatFirebaseError(err));
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = gateMode === 'join' ? 'Unlock Room' : 'Create & Unlock Room';
  }
});

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session || session.role !== 'adult') return;

  const roster = readRoster('settings');
  if (!roster.length) {
    toast('At least one kid is required');
    return;
  }

  const keptIds = new Set(roster.map(r => r.id));
  const removedWithTx = getKidOrder(session.tracker)
    .filter(k => !keptIds.has(k) && (session.tracker.kids[k]?.transactions || []).length > 0)
    .map(k => session.tracker.kids[k].name);
  if (removedWithTx.length) {
    if (!confirm(`Remove ${removedWithTx.join(', ')} and permanently delete their logged history?`)) return;
  }

  const totalDays = Math.max(1, Number(document.getElementById('setDays').value) || 6);
  const currentDay = Math.min(totalDays, Math.max(1, Number(document.getElementById('setCurrDay').value) || 1));
  const dailyAllowance = parseNonNegNumber(document.getElementById('setDaily').value, session.tracker.dailyAllowance);
  const tripStartDate = document.getElementById('setStartDate').value || '';
  const selectedTz = document.getElementById('setTimeZone')?.value || getEffectiveTimeZone(session.tracker);
  const timeZone = isValidTimeZone(selectedTz) ? selectedTz : getEffectiveTimeZone(session.tracker);
  const dayOverrideDate = currentDay !== session.tracker.currentDay ? todayLocalStr(timeZone) : session.tracker.dayOverrideDate;

  const fcmVapidKey = document.getElementById('setFcmVapidKey')
    ? document.getElementById('setFcmVapidKey').value.trim()
    : (session.tracker.fcmVapidKey || '');
  const bannerText = (document.getElementById('setBannerText')?.value || '').trim().slice(0, 120);
  const bannerIcon = (document.getElementById('setBannerIcon')?.value || '✨').trim() || '✨';
  const rawBannerStyle = (document.getElementById('setBannerStyle')?.value || 'accent').toLowerCase();
  const bannerStyle = ['accent', 'green', 'amber', 'purple'].includes(rawBannerStyle) ? rawBannerStyle : 'accent';
  const features = {
    enableKidCalculator: document.getElementById('setFeatCalc')?.checked !== false,
    enableBorrowRequests: document.getElementById('setFeatBorrowReq')?.checked !== false,
    enableSplitPurchases: document.getElementById('setFeatSplit')?.checked !== false,
    enableCloudSnapshots: document.getElementById('setFeatSnapshots')?.checked !== false
  };
  const settings = {
    tripName: document.getElementById('setTripName').value.trim() || 'Vacation Allowance',
    tripIcon: pickerState.settings.icon || '✈️',
    accentColor: pickerState.settings.color || 'sky',
    currency: document.getElementById('setCurrency').value || '$',
    budgetMode: document.getElementById('setBudgetMode').value === 'lump' ? 'lump' : 'daily',
    allowBorrow: document.getElementById('setAllowBorrow').checked,
    allowNegative: document.getElementById('setAllowNegative')?.checked !== false,
    dailyAllowance,
    totalDays,
    currentDay,
    tripStartDate,
    dayOverrideDate,
    timeZone,
    fcmVapidKey,
    bannerText,
    bannerIcon,
    bannerStyle,
    features,
    roster
  };

  let newAuth = null;
  const newAdult = document.getElementById('setNewAdultPass').value;
  const newKid = document.getElementById('setNewKidPass').value;
  if (newAdult || newKid) {
    if ((newAdult && newAdult.length < 4) || (newKid && newKid.length < 4)) {
      toast('Passwords must be at least 4 characters');
      return;
    }
    if (newAdult && newKid && newAdult === newKid) {
      toast('Adult and Kid passwords must be different');
      return;
    }

    if (session.auth && session.auth.serverVerified) {
      try {
        const updatePwFn = await getCallableFunction('updateRoomPasswords');
        await withTimeout(
          updatePwFn({ roomId: session.roomId, newAdultPass: newAdult || '', newKidPass: newKid || '' }),
          RTDB_TIMEOUT_MS,
          'Updating passwords on server'
        );
      } catch (err) {
        toast('Password update failed: ' + formatFirebaseError(err));
        return;
      }
    } else {
      const curAdultSalt = session.auth.adultSalt || session.auth.salt;
      const curAdultKdf = session.auth.adultKdf || 'sha256';
      const curKidSalt = session.auth.kidSalt || session.auth.salt;
      const curKidKdf = session.auth.kidKdf || 'sha256';

      if (newAdult && !newKid && session.auth.kidHash) {
        if ((await deriveHash(curKidSalt, newAdult, curKidKdf)) === session.auth.kidHash) {
          toast('Adult password cannot match Kid password');
          return;
        }
      }
      if (newKid && !newAdult && session.auth.adultHash) {
        if ((await deriveHash(curAdultSalt, newKid, curAdultKdf)) === session.auth.adultHash) {
          toast('Kid password cannot match Adult password');
          return;
        }
      }

      newAuth = {
        ...session.auth,
        adultSalt: curAdultSalt,
        adultKdf: curAdultKdf,
        kidSalt: curKidSalt,
        kidKdf: curKidKdf
      };
      if (newAdult) {
        newAuth.adultSalt = randomSalt();
        newAuth.adultKdf = 'pbkdf2';
        newAuth.adultHash = await deriveHash(newAuth.adultSalt, newAdult, 'pbkdf2');
      }
      if (newKid) {
        newAuth.kidSalt = randomSalt();
        newAuth.kidKdf = 'pbkdf2';
        newAuth.kidHash = await deriveHash(newAuth.kidSalt, newKid, 'pbkdf2');
      }
    }
  }

  const budgetChanged =
    removedWithTx.length > 0 ||
    settings.budgetMode !== session.tracker.budgetMode ||
    settings.dailyAllowance !== session.tracker.dailyAllowance ||
    settings.totalDays !== session.tracker.totalDays;
  if (budgetChanged) {
    await saveCloudSnapshot(`Before Settings Change (${todayLocalStr()})`, 'auto-pre-settings', true);
  }

  if (bannerText && bannerText !== (session.tracker.bannerText || '').trim()) {
    localSubmittedBannerText = bannerText;
    dismissedBannerText = '';
  }
  await enqueueMutation({ type: 'UPDATE_SETTINGS', settings, auth: newAuth });
  document.getElementById('settingsModal').classList.add('hidden');
  toast('Settings saved & synced');
  if (fcmVapidKey && notifsEnabled) {
    registerFcmIfConfigured(false);
  }
});

document.getElementById('editTxForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session || session.role !== 'adult') return;
  const kidKey = document.getElementById('editTxKid').value;
  const txId = document.getElementById('editTxId').value;
  const syncPartners = editPartners.length > 0 && document.getElementById('editSplitSync').checked;

  const updates = {
    type: document.getElementById('editTxType').value,
    day: Math.max(1, Number(document.getElementById('editTxDay').value) || 1),
    amount: fromCents(toCents(document.getElementById('editTxAmt').value)),
    note: document.getElementById('editTxNote').value.trim()
  };
  if (updates.amount <= 0) return;

  const targets = [{ kidKey, txId, updates }];
  if (syncPartners) {
    editPartners.forEach(p => targets.push({ kidKey: p.kidKey, txId: p.tx.id, updates: { ...updates } }));
  }

  editPartners = [];
  document.getElementById('editTxModal').classList.add('hidden');
  await enqueueMutation({ type: 'EDIT_TX', targets });
  toast(syncPartners ? 'Linked split entries updated' : 'Entry updated');
});

const fileInput = document.getElementById('jsonFileInput');
if (fileInput) {
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const text = await file.text();
    try { await applyJsonText(text); } catch (err) { toast('File error: ' + err.message); }
    e.target.value = '';
  });
}

const customAccentInput = document.getElementById('setCustomAccent');
if (customAccentInput) {
  customAccentInput.addEventListener('input', (e) => {
    const val = (e.target.value || '').trim();
    if (isValidHexColor(val)) {
      pickerState.settings.color = val;
      renderPickers('settings');
      applyTheme(val);
    }
  });
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'toggle-pass') {
    const target = document.getElementById(btn.dataset.target);
    if (target) {
      const show = target.type === 'password';
      target.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    }
    return;
  }

  if (action === 'pick-icon') {
    const scope = btn.dataset.scope;
    pickerState[scope].icon = btn.dataset.val;
    renderPickers(scope);
    return;
  }

  if (action === 'pick-color') {
    const scope = btn.dataset.scope;
    pickerState[scope].color = btn.dataset.val;
    renderPickers(scope);
    applyTheme(btn.dataset.val);
    return;
  }

  if (action === 'add-roster-row') {
    const scope = btn.dataset.scope;
    const container = document.getElementById(scope === 'create' ? 'createRoster' : 'settingsRoster');
    if (!container) return;
    if (container.querySelectorAll('.roster-row').length >= MAX_KIDS) {
      toast(`Maximum of ${MAX_KIDS} kids per room`);
      return;
    }
    container.insertAdjacentHTML('beforeend', makeRosterRowHtml(scope, '', '', '', true));
    syncRosterRemoveButtons(scope);
    return;
  }

  if (action === 'remove-roster-row') {
    const scope = btn.dataset.scope;
    const row = btn.closest('.roster-row');
    const container = document.getElementById(scope === 'create' ? 'createRoster' : 'settingsRoster');
    if (row && container && container.querySelectorAll('.roster-row').length > 1) {
      row.remove();
      syncRosterRemoveButtons(scope);
    }
    return;
  }

  if (action === 'gate-tab') {
    gateMode = btn.dataset.mode;
    document.getElementById('gateTabJoin').classList.toggle('spend-active', gateMode === 'join');
    document.getElementById('gateTabCreate').classList.toggle('spend-active', gateMode === 'create');
    document.getElementById('joinFields').classList.toggle('hidden', gateMode !== 'join');
    document.getElementById('createFields').classList.toggle('hidden', gateMode !== 'create');
    document.getElementById('gateSubmitBtn').textContent = gateMode === 'join' ? 'Unlock Room' : 'Create & Unlock Room';
    document.getElementById('gateError').classList.add('hidden');
    if (gateMode === 'create') {
      renderPickers('create');
      populateTimeZoneSelect('createTimeZone', getDeviceTimeZone());
      const cRoster = document.getElementById('createRoster');
      if (cRoster && !cRoster.children.length) {
        populateRoster('create', [
          { id: 'kid1', name: '', dailyAllowance: null },
          { id: 'kid2', name: '', dailyAllowance: null }
        ]);
      }
    }
    return;
  }

  if (action === 'pwa-install') {
    await triggerPwaInstall();
    return;
  }
  if (action === 'dismiss-pwa-install') {
    try { localStorage.setItem(INSTALL_DISMISS_KEY, '1'); } catch (_) {}
    renderInstallUi();
    return;
  }
  if (action === 'close-ios-install') {
    document.getElementById('iosInstallModal')?.classList.add('hidden');
    return;
  }

  if (action === 'undo-delete' && lastUndo) {
    const fn = lastUndo;
    lastUndo = null;
    document.getElementById('toast').classList.add('hidden');
    await fn();
    return;
  }

  if (!session) return;

  if (action === 'lock-room') { lockApp(session.roomId); return; }
  if (action === 'sync-now') { await pullTrackerFromCloud(true); return; }
  if (action === 'toggle-notifs') {
    renderNotifModal();
    document.getElementById('notifModal').classList.remove('hidden');
    return;
  }
  if (action === 'close-notifs') {
    document.getElementById('notifModal').classList.add('hidden');
    return;
  }
  if (action === 'toggle-notif-state') {
    await toggleDeviceNotifications(true);
    renderNotifModal();
    return;
  }
  if (action === 'pick-notif-kid') {
    saveNotifKidKey(btn.dataset.kid || '');
    renderNotifModal();
    await syncFcmTokenRecord();
    toast(`Alerts set to: ${getNotifTargetLabel()}`);
    return;
  }
  if (action === 'dismiss-remote-banner') {
    dismissedBannerText = getEffectiveBanner().text || '';
    try { sessionStorage.setItem('va_dismissed_banner', dismissedBannerText); } catch (_) {}
    renderRemoteBanner();
    return;
  }
  if (action === 'send-borrow-req') { await sendBorrowRequestAlert(); return; }

  if (action === 'tab') {
    uiState.activeTab = btn.dataset.tab;
    saveUiState();
    render(true);
    return;
  }

  if (session.role !== 'adult') return;

  if (action === 'mode') {
    uiState.entryMode = btn.dataset.mode;
    saveUiState();
    render(true);
  } else if (action === 'day-dec' || action === 'day-inc') {
    const delta = action === 'day-inc' ? 1 : -1;
    const nextDay = Math.min(session.tracker.totalDays, Math.max(1, session.tracker.currentDay + delta));
    await enqueueMutation({ type: 'SET_DAY', currentDay: nextDay, dayOverrideDate: todayLocalStr() });
    toast('Trip Day ' + nextDay);
  } else if (action === 'del-tx') {
    const kKey = btn.dataset.kid;
    const txId = btn.dataset.id;
    const removed = session.tracker.kids[kKey]?.transactions.find(t => t.id === txId);
    if (!removed) return;

    const partners = findSplitPartners(kKey, removed);
    if (partners.length) {
      pendingSplitDelete = { primary: { kidKey: kKey, tx: removed }, partners };
      const kName = session.tracker.kids[kKey].name;
      const pNames = partners.map(p => `${session.tracker.kids[p.kidKey].name} (${fmt(p.tx.amount)})`).join(', ');
      document.getElementById('splitDelMsg').textContent =
        `"${removed.note || 'Shared purchase'}" is linked to ${pNames}. Delete all linked entries?`;
      document.getElementById('splitDelSingleBtn').textContent = `Delete ${kName}'s Entry Only`;
      document.getElementById('splitDelModal').classList.remove('hidden');
      return;
    }

    await enqueueMutation({ type: 'DELETE_TX', targets: [{ kidKey: kKey, txId }] });
    toast('Entry deleted', async () => {
      await enqueueMutation({ type: 'RESTORE_TX', items: [{ kidKey: kKey, tx: removed }] });
      toast('Entry restored');
    });
  } else if (action === 'close-split-del') {
    pendingSplitDelete = null;
    document.getElementById('splitDelModal').classList.add('hidden');
  } else if (action === 'confirm-del-split' && pendingSplitDelete) {
    const scope = btn.dataset.scope;
    const { primary, partners } = pendingSplitDelete;
    pendingSplitDelete = null;
    document.getElementById('splitDelModal').classList.add('hidden');

    const items = scope === 'all' ? [primary, ...partners] : [primary];
    const targets = items.map(i => ({ kidKey: i.kidKey, txId: i.tx.id }));
    await enqueueMutation({ type: 'DELETE_TX', targets });
    toast(scope === 'all' ? 'All linked split entries deleted' : 'Entry deleted', async () => {
      await enqueueMutation({ type: 'RESTORE_TX', items });
      toast(scope === 'all' ? 'Split purchase restored' : 'Entry restored');
    });
  } else if (action === 'edit-tx') {
    const kKey = btn.dataset.kid;
    const txId = btn.dataset.id;
    const tx = session.tracker.kids[kKey]?.transactions.find(t => t.id === txId);
    if (!tx) return;
    editPartners = findSplitPartners(kKey, tx);

    document.getElementById('editTxKid').value = kKey;
    document.getElementById('editTxId').value = txId;
    document.getElementById('editTxType').value = tx.type || 'spend';
    document.getElementById('editTxDay').value = tx.day || session.tracker.currentDay;
    document.getElementById('editTxAmt').value = Number(tx.amount || 0).toFixed(2);
    document.getElementById('editTxNote').value = tx.note || '';

    const splitWrap = document.getElementById('editSplitWrap');
    if (editPartners.length) {
      const names = editPartners.map(p => session.tracker.kids[p.kidKey].name).join(', ');
      document.getElementById('editSplitLabel').textContent = `Also apply to ${names}'s linked entry`;
      document.getElementById('editSplitSync').checked = true;
      splitWrap.classList.remove('hidden');
    } else {
      splitWrap.classList.add('hidden');
    }
    document.getElementById('editTxModal').classList.remove('hidden');
  } else if (action === 'close-edit-tx') {
    editPartners = [];
    document.getElementById('editTxModal').classList.add('hidden');
  } else if (action === 'dismiss-alert') {
    await dismissRoomAlert(btn.dataset.id);
  } else if (action === 'clear-banner') {
    const bInput = document.getElementById('setBannerText');
    if (bInput) bInput.value = '';
    toast('Banner cleared — tap Save & Sync to apply');
  } else if (action === 'refresh-remote-config') {
    const ok = await refreshRemoteConfig(true);
    toast(ok ? 'Remote Config refreshed ✓' : 'Using default config (no live Remote Config values yet)');
  } else if (action === 'copy-fcm-token') {
    if (!fcmRegisteredToken) {
      toast('Enable notifications with a VAPID key first');
    } else {
      try {
        await navigator.clipboard.writeText(fcmRegisteredToken);
        toast('Device push token copied!');
      } catch (_) {
        prompt('Copy device push token:', fcmRegisteredToken);
      }
    }
  } else if (action === 'test-app-check') {
    const token = await verifyAppCheckToken(true);
    if (token) {
      toast('App Check token verified ✓');
    } else {
      toast('App Check failed: ' + (appCheckState.error || 'Unknown error'));
    }
  } else if (action === 'enable-notifs') {
    const inputKey = (document.getElementById('setFcmVapidKey')?.value || '').trim();
    if (inputKey !== (session.tracker.fcmVapidKey || '')) {
      session.tracker.fcmVapidKey = inputKey;
    }
    await toggleDeviceNotifications(true);
  } else if (action === 'save-snapshot') {
    await saveCloudSnapshot(`Manual Backup (${todayLocalStr()})`, 'manual', false);
  } else if (action === 'restore-snapshot') {
    await restoreCloudSnapshot(btn.dataset.id);
  } else if (action === 'open-settings') {
    const t = session.tracker;
    const f = t.features || {};
    document.getElementById('setTripName').value = t.tripName || 'Vacation Allowance';
    document.getElementById('setCurrency').value = t.currency || '$';
    document.getElementById('setBudgetMode').value = t.budgetMode || 'daily';
    document.getElementById('setAllowBorrow').checked = t.allowBorrow !== false;
    const negCb = document.getElementById('setAllowNegative');
    if (negCb) negCb.checked = t.allowNegative !== false;
    document.getElementById('setDaily').value = t.dailyAllowance;
    document.getElementById('setDays').value = t.totalDays;
    document.getElementById('setCurrDay').value = t.currentDay;
    document.getElementById('setStartDate').value = t.tripStartDate || '';
    populateTimeZoneSelect('setTimeZone', getEffectiveTimeZone(t));
    document.getElementById('setNewAdultPass').value = '';
    document.getElementById('setNewKidPass').value = '';
    document.getElementById('backupBox').value = '';
    const vapidInput = document.getElementById('setFcmVapidKey');
    if (vapidInput) vapidInput.value = t.fcmVapidKey || '';
    const bannerInput = document.getElementById('setBannerText');
    if (bannerInput) bannerInput.value = t.bannerText || '';
    const bannerIconSel = document.getElementById('setBannerIcon');
    if (bannerIconSel) bannerIconSel.value = t.bannerIcon || '✨';
    const bannerStyleSel = document.getElementById('setBannerStyle');
    if (bannerStyleSel) bannerStyleSel.value = t.bannerStyle || 'accent';
    const calcCb = document.getElementById('setFeatCalc');
    if (calcCb) calcCb.checked = f.enableKidCalculator !== false;
    const borrowCb = document.getElementById('setFeatBorrowReq');
    if (borrowCb) borrowCb.checked = f.enableBorrowRequests !== false;
    const splitCb = document.getElementById('setFeatSplit');
    if (splitCb) splitCb.checked = f.enableSplitPurchases !== false;
    const snapCb = document.getElementById('setFeatSnapshots');
    if (snapCb) snapCb.checked = f.enableCloudSnapshots !== false;

    pickerState.settings.icon = t.tripIcon || '✈️';
    pickerState.settings.color = t.accentColor || 'sky';
    renderPickers('settings');
    populateRoster('settings', getKidOrder(t).map(k => ({
      id: k,
      name: t.kids[k].name,
      dailyAllowance: t.kids[k].dailyAllowance
    })));
    renderSecurityDiagnostics();
    updateNotifUi();
    renderInstallUi();
    renderSnapshotList();
    document.getElementById('settingsModal').classList.remove('hidden');
  } else if (action === 'close-settings') {
    applyTheme(session.tracker.accentColor);
    document.getElementById('settingsModal').classList.add('hidden');
  } else if (action === 'copy-invite') {
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(session.roomId)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast('Invite link copied!');
    } catch (_) {
      prompt('Copy this invite link:', url);
    }
  } else if (action === 'export-json') {
    document.getElementById('backupBox').value = JSON.stringify(session.tracker, null, 2);
    toast('Backup JSON ready to copy');
  } else if (action === 'import-json') {
    try { await applyJsonText(document.getElementById('backupBox').value); }
    catch (err) { toast('Invalid JSON: ' + err.message); }
  }
});

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  renderInstallUi();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  renderInstallUi();
});

window.addEventListener('online', () => {
  updateOfflineBanner();
  queueRetryAttempt = 0;
  clearQueueRetry();
  if (session) {
    flushQueue();
    startRealtimeSync();
    pullTrackerFromCloud(false);
  }
});

window.addEventListener('offline', () => {
  clearQueueRetry();
  updateOfflineBanner();
  if (session) {
    const pendingCount = getQueue().filter(i => i.roomId === session.roomId).length;
    setStatus(
      pendingCount
        ? `Room ${session.roomId} • Offline (${pendingCount} queued)`
        : `Room ${session.roomId} • Offline (Cached)`,
      'warn'
    );
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    updateOfflineBanner();
    if (navigator.onLine !== false) {
      refreshRemoteConfig(false);
    }
    if (session) {
      const autoChanged = applyAutoDayIfNeeded(session.tracker);
      if (autoChanged) persistAutoDayIfAdult(true);
      if (navigator.onLine !== false) {
        pullTrackerFromCloud(false);
        if (!unsubscribeRoom) startRealtimeSync();
      }
    }
  }
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !swReloaded) {
      swReloaded = true;
      window.location.reload();
    }
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      swRegistration = reg;
    })
    .catch(() => {});
}

function hydrateBootSession(parsed) {
  if (!parsed || !parsed.roomId || !parsed.role || !parsed.tracker) return false;
  const tracker = normalizeTracker(parsed.tracker);
  const autoChanged = applyAutoDayIfNeeded(tracker);
  session = { roomId: parsed.roomId, role: parsed.role, auth: parsed.auth, tracker };
  knownTxIds = snapshotAllTxIds(tracker);
  knownBannerText = (tracker.bannerText || '').trim();
  saveSession();
  enterUnlockedApp();
  if (navigator.onLine !== false) {
    if (session.role === 'adult' && session.auth && session.auth.adultHash) {
      syncAdultUidAccess(session.roomId, session.auth.adultHash);
    }
    if (autoChanged) persistAutoDayIfAdult(true);
    pullTrackerFromCloud(false);
  }
  return true;
}

loadUiState();
loadNotifPref();
populateTimeZoneSelect('createTimeZone', getDeviceTimeZone());
try { dismissedBannerText = sessionStorage.getItem('va_dismissed_banner') || ''; } catch (_) {}
const params = new URLSearchParams(location.search);
const urlRoom = normalizeRoomId(params.get('room'));
if (urlRoom) document.getElementById('gateRoomId').value = urlRoom;

let bootedFromLocal = false;
try {
  const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(LEGACY_SESSION_KEY);
  if (raw) {
    bootedFromLocal = hydrateBootSession(JSON.parse(raw));
  }
} catch (_) {
  lockApp(urlRoom || '');
}

// Recover session or offline queue from IndexedDB if iOS Safari evicted localStorage
(async () => {
  try {
    const idbQueue = await idbGet(QUEUE_KEY);
    if (Array.isArray(idbQueue) && idbQueue.length && !getQueue().length) {
      setQueue(idbQueue);
      if (session && session.role === 'adult' && navigator.onLine !== false) {
        flushQueue();
      }
    }
    if (!bootedFromLocal && !session) {
      const idbSession = await idbGet(SESSION_KEY);
      if (idbSession) {
        hydrateBootSession(idbSession);
      }
    }
  } catch (_) {}
})();

updateOfflineBanner();
renderInstallUi();
if (navigator.onLine !== false) {
  refreshRemoteConfig(false);
}