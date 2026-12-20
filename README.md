# ✈️ Vacation Allowance Tracker

A lightweight, zero-build, mobile-first Progressive Web App (PWA) for tracking kids' vacation allowances, purchases, good behavior bonuses, and gift money in real time. Served as static files on GitHub Pages with native ES modules.

**Live App:** [coreylanier.github.io/vacation-allowance](https://coreylanier.github.io/vacation-allowance/)

> **Proof of Concept:** This repository serves as a lightweight, zero-backend proof of concept (for [DadBucks](https://github.com/CoreyLanier)) and is not intended for storing sensitive personal or financial data. See [Security Model & Limitations](#-security-model--limitations) below before self-hosting.

---

## ✨ Features

### 🔐 Role Auth, Anonymous Sessions & App Check
* **Adult & Kid Roles:** Separate PBKDF2 (`100,000` iterations, legacy SHA-256 fallback) passwords paired with **Firebase Anonymous Auth** and room-scoped `adultUids` server-side enforcement. Locking out or switching to Kid View immediately revokes that device's server-side Adult write access; rotating the Adult password revokes other devices until re-verified.
* **App Check (Fraud Defense / reCAPTCHA Enterprise):** Initializes `ReCaptchaEnterpriseProvider` before RTDB/Auth calls and includes an in-app **Verify App Check** diagnostic inside **⚙️ Room → Advanced & Diagnostics**.
* **Kid View, Borrow & Over-Budget Requests:** Read-only wallet view, *"Can I Afford It?"* calculator, animated `⭐ Bonus` celebrations, and one-tap **🙋 Ask Parent** alerts for borrowing ahead or going over the remaining trip budget (with optional negative balances enabled so kids can clear out their allowance on the last day).

### ⚡ Offline-First Real-Time Sync, Time Zones & Cloud Snapshots
* **Offline-Resilient PWA & Conflict-Free Sync:** Cold-starts offline via `sw.js` stale-while-revalidate shell caching + cached Firebase v11 ESM modules, mirrors session & pending queue to **IndexedDB** (with `navigator.storage.persist()`), prompts for Home Screen install, auto-retries transient App Check/network hiccups with backoff, and syncs transactions via conflict-free ID-keyed multi-path `update()` writes.
* **Per-Room Trip Time Zones & Negative Balances:** Pick each room's destination IANA time zone so automatic day rollover stays accurate anywhere in the world, and toggle **Allow negative balances** so parents can approve purchases that go over a kid's remaining trip budget (clearly highlighted in red).
* **100% In-App Room Controls:** Customize trip icon, preset or custom hex accent color, live room announcement banner (dismissible on all devices), and per-room feature toggles right inside **⚙️ Room**.
* **Per-Kid & Parent Notifications + FCM Push:** Tap **🔔** to enable alerts — kids pick their own name to receive only their own purchases, bonuses, gifts, and room banners, while parents receive all alerts (plus optional background FCM Web Push when the app is closed).
* **Cloud Snapshots & JSON Backup:** Automatic daily checkpoints and pre-import/pre-settings safety snapshots stored in RTDB (retains last 10) with one-tap restore, alongside manual JSON export/import.

---

## 🚀 Fork & Self-Host Quick Start

Anyone can fork this public repository and run their own free instance on GitHub Pages + Firebase:

1. **Fork this repo** and enable **GitHub Pages** (**Settings → Pages → Deploy from branch `main` / root**).
2. **Create a Firebase project** at [console.firebase.google.com](https://console.firebase.google.com/), add a **Web App**, and create a **Realtime Database**.
3. **Update the 3 public config values at the top of `app.js`:**
   * `firebaseConfig` — paste your own Web App config from **Firebase Console → Project Settings → General**.
   * `RECAPTCHA_SITE_KEY` — create a web site key in **Google Cloud Fraud Defense (reCAPTCHA Enterprise)** for your `*.github.io` domain and register it under **Firebase Console → App Check**.
   * `DEFAULT_FCM_VAPID_KEY` *(optional, for closed-app push notifications)* — generate a Web Push certificate key pair under **Firebase Console → Project Settings → Cloud Messaging → Web configuration** and paste the public key string (or leave blank `''` to use in-app live alerts only).
4. **Complete the Firebase Console Setup Checklist below**, then push to `main`!

---

## 🔒 Firebase Console Setup Checklist

1. **Enable Anonymous Authentication:**
   * **Firebase Console → Authentication → Sign-in method → Anonymous → Enable**.
2. **Restrict Your Web API Key (Google Cloud Console):**
   * The Firebase `apiKey` in `app.js` is intentionally public for browser apps, so restrict it to your domain: **Google Cloud Console → APIs & Services → Credentials → Browser key (auto-created by Firebase) → Website restrictions → HTTP referrers** and add `https://<yourusername>.github.io/*` (plus `http://localhost/*` if testing locally).
3. **Publish Hardened Realtime Database Rules:**
   * Copy the contents of [`database.rules.json`](./database.rules.json) into **Firebase Console → Realtime Database → Rules** and click **Publish**, **or** deploy via the Firebase CLI:
     `npx -y firebase-tools@latest deploy --only database --project <your-project-id>` (or `npx.cmd` on Windows PowerShell if script execution is restricted).
   * Key hardening included:
     * Denies listing all rooms (`rooms/.read: false`).
     * Requires authentication (`auth != null`) for all room access and validates all field types and length limits (`$other: false`).
     * Prevents modifying or deleting existing `alerts` unless the caller is registered in `adultUids`, and requires `fromUid === auth.uid` on new borrow requests.
     * Removes the legacy `!data.child('adultUids').exists()` write fallback so empty `adultUids` rooms cannot be hijacked.

4. **Verify & Configure App Check (Fraud Defense / reCAPTCHA Enterprise):**
   * Enable the **reCAPTCHA Enterprise API** in your Google Cloud project, create a web key allowing your GitHub Pages domain (e.g. `yourusername.github.io`), and register it under **Firebase Console → App Check → Apps → reCAPTCHA Enterprise (Fraud Defense)**.
   * **Travel-network tip:** Increase the **Token time-to-live (TTL)** up to **7 days** under **Firebase Console → App Check → Apps → reCAPTCHA Enterprise** so cached tokens remain valid across flights, theme parks, and flaky connections.
   * Open your live app, open **⚙️ Room → 🛠️ Advanced & Diagnostics → 🛡️ Verify App Check**, and confirm it shows **Verified ✓**.
   * In **Firebase Console → App Check → APIs → Realtime Database**, confirm **Verified requests** appear. If you frequently travel on cruise ships, resorts, or hotel captive-portal Wi-Fi where reCAPTCHA Enterprise scripts can be blocked, prefer keeping Realtime Database in **Monitoring (unenforced)** mode while traveling so saves queue and sync cleanly instead of failing attestation.

---

## 🛡️ Security Model & Limitations

Because this PoC runs on Firebase's free **Spark** plan with **no custom backend server**, it makes an intentional trade-off between simplicity and cryptographic isolation:

* **Room IDs act as shared capabilities:** With `.read: "auth != null"` and Anonymous Auth, any user who guesses an exact Room ID can read that room's node (including `auth`, `tracker`, `snapshots`, and `fcmTokens`). Use unguessable Room IDs (e.g., `SUN-7K9P-2026`) rather than simple words.
* **Client-side password verification:** Because `adultHash` is readable inside the room node so the browser can verify passwords without a backend, a sophisticated attacker with the Room ID can bypass the UI and register their UID in `adultUids`. Do **not** store sensitive data in rooms.
* **Production upgrade path:** Set `use_server_auth_function: true` in Remote Config and verify passwords inside a server-side Cloud Function (or switch to real **Firebase Authentication** email/password accounts with server-managed membership roles) so password hashes and push tokens are never readable by clients.

---

## 🎛️ Firebase Remote Config (Optional — Free on Spark)

Parents can already change room colors, announcement banners, and feature toggles right inside **⚙️ Room**. If you also want global overrides across all rooms from **Firebase Console → Remote Config**, add any of these parameters and click **Publish changes**:

| Parameter Key | Type | Example Value | What It Does |
| :--- | :--- | :--- | :--- |
| `banner_text` | String | `Welcome to EPCOT!` | Global fallback announcement banner when a room has no custom banner |
| `banner_icon` | String | `🌍` | Emoji prefix shown on the global banner |
| `banner_style` | String | `accent`, `green`, `amber`, or `purple` | Global banner highlight color |
| `accent_override` | String | `purple` or `#ec4899` | Global theme override (preset name or `#rrggbb` hex; leave blank to use each room's setting) |
| `enable_kid_calculator` | Boolean | `true` / `false` | Global toggle for the Kid *"Can I Afford It?"* calculator |
| `enable_borrow_requests` | Boolean | `true` / `false` | Global toggle for the Kid *"Ask Parent to Borrow Ahead"* button |
| `enable_split_purchases` | Boolean | `true` / `false` | Global toggle for the Adult *"Split Shared Purchase"* card |
| `enable_cloud_snapshots` | Boolean | `true` / `false` | Global toggle for Cloud Snapshots backup & restore |
| `use_server_auth_function` | Boolean | `false` / `true` | Turn `true` if you deploy server-side password verification Cloud Functions |

Changes appear automatically within 1 minute (or immediately via **⚙️ Room → 🛠️ Advanced & Diagnostics → 🔄 Refresh Config**).

---

## 🔔 Firebase Cloud Messaging / FCM Web Push (Optional)

In-app live notifications work automatically on Firebase's free **Spark** plan whenever the app is open. To also deliver background push notifications when the app is closed:

1. In **Firebase Console → Project Settings → Cloud Messaging → Web Push certificates**, generate a key pair and paste the public key into `DEFAULT_FCM_VAPID_KEY` at the top of `app.js`.
2. Open your live app, tap **🔔**, and enable notifications — it should display **`FCM Push active`** and save your device's token under `rooms/<roomId>/fcmTokens/<uid>`.
3. **Test on Spark:** Expand **⚙️ Room → 🛠️ Advanced & Diagnostics → 📋 Copy Device Push Token**, open **Firebase Console → Messaging → New campaign → Send test message**, paste your token, and send a test push.
4. **Automatic triggers (Blaze plan, 2M free invocations/month):** Deploy Firebase Cloud Functions (Node.js 22) watching `/rooms/{roomId}/tracker/kids/{kidId}/transactions`, `/rooms/{roomId}/tracker/bannerText`, and `/rooms/{roomId}/alerts/{alertId}` to send targeted FCM pushes to matching Kid and Adult tokens automatically, plus an hourly scheduled rollover (`advanceTripDaysMidnightET`) that advances each room according to its own IANA `timeZone`.


