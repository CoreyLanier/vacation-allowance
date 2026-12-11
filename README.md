# ✈️ Vacation Allowance Tracker

A lightweight, zero-build, mobile-first Progressive Web App (PWA) for tracking kids' vacation allowances, purchases, good behavior bonuses, and gift money in real time. Served as static files on GitHub Pages with native ES modules.

**Live App:** [coreylanier.github.io/vacation-allowance](https://coreylanier.github.io/vacation-allowance/)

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
2. **Publish Hardened Realtime Database Rules:**
   * Copy the JSON below into **Firebase Console → Realtime Database → Rules** and click **Publish**:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "rooms": {
      ".read": false,
      ".write": false,
      "$roomId": {
        ".read": "auth != null",
        ".write": "auth != null && ((!data.exists() && newData.child('adultUids').child(auth.uid).val() === newData.child('auth').child('adultHash').val()) || (data.exists() && (!data.child('adultUids').exists() || data.child('adultUids').child(auth.uid).val() === data.child('auth').child('adultHash').val())))",
        ".validate": "$roomId.length >= 2 && $roomId.length <= 40 && newData.hasChildren(['updatedAt', 'auth', 'tracker'])",
        "updatedAt": { ".validate": "newData.isNumber() && newData.val() > 0" },
        "auth": {
          ".validate": "newData.hasChildren(['adultHash', 'kidHash']) && (newData.hasChild('adultSalt') || newData.hasChild('salt'))",
          "salt": { ".validate": "newData.isString() && newData.val().length <= 128" },
          "adultSalt": { ".validate": "newData.isString() && newData.val().length <= 128" },
          "kidSalt": { ".validate": "newData.isString() && newData.val().length <= 128" },
          "adultKdf": { ".validate": "newData.val() === 'pbkdf2' || newData.val() === 'sha256'" },
          "kidKdf": { ".validate": "newData.val() === 'pbkdf2' || newData.val() === 'sha256'" },
          "adultHash": { ".validate": "newData.isString() && newData.val().length == 64" },
          "kidHash": { ".validate": "newData.isString() && newData.val().length == 64" },
          "$other": { ".validate": false }
        },
        "adultUids": {
          "$uid": {
            ".write": "auth != null && auth.uid == $uid && (!newData.exists() || (newData.isString() && newData.val() === data.parent().parent().child('auth').child('adultHash').val()))",
            ".validate": "newData.isString() && newData.val().length == 64"
          }
        },
        "tracker": {
          ".validate": "newData.hasChildren(['dailyAllowance', 'totalDays', 'currentDay', 'kids'])",
          "tripName": { ".validate": "newData.isString() && newData.val().length <= 80" },
          "tripIcon": { ".validate": "newData.isString() && newData.val().length <= 12" },
          "accentColor": { ".validate": "newData.isString() && newData.val().length <= 24" },
          "currency": { ".validate": "newData.isString() && newData.val().length >= 1 && newData.val().length <= 6" },
          "budgetMode": { ".validate": "newData.val() === 'daily' || newData.val() === 'lump'" },
          "allowBorrow": { ".validate": "newData.isBoolean()" },
          "allowNegative": { ".validate": "newData.isBoolean()" },
          "dailyAllowance": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 100000" },
          "totalDays": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 365" },
          "currentDay": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= newData.parent().child('totalDays').val()" },
          "tripStartDate": { ".validate": "newData.isString() && newData.val().length <= 20" },
          "dayOverrideDate": { ".validate": "newData.isString() && newData.val().length <= 20" },
          "timeZone": { ".validate": "newData.isString() && newData.val().length <= 64" },
          "fcmVapidKey": { ".validate": "newData.isString() && newData.val().length <= 200" },
          "bannerText": { ".validate": "newData.isString() && newData.val().length <= 120" },
          "bannerIcon": { ".validate": "newData.isString() && newData.val().length <= 12" },
          "bannerStyle": { ".validate": "newData.val() === 'accent' || newData.val() === 'green' || newData.val() === 'amber' || newData.val() === 'purple'" },
          "features": {
            "enableKidCalculator": { ".validate": "newData.isBoolean()" },
            "enableBorrowRequests": { ".validate": "newData.isBoolean()" },
            "enableSplitPurchases": { ".validate": "newData.isBoolean()" },
            "enableCloudSnapshots": { ".validate": "newData.isBoolean()" },
            "$other": { ".validate": false }
          },
          "kidOrder": {
            ".validate": "newData.hasChild('0')",
            "$idx": { ".validate": "newData.isString() && newData.val().length <= 24" }
          },
          "kids": {
            "$kidId": {
              ".validate": "newData.hasChildren(['id', 'name'])",
              "id": { ".validate": "newData.isString() && newData.val() === $kidId" },
              "name": { ".validate": "newData.isString() && newData.val().length >= 1 && newData.val().length <= 40" },
              "dailyAllowance": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 100000" },
              "transactions": {
                "$txIdx": {
                  ".validate": "newData.hasChildren(['id', 'type', 'amount'])",
                  "id": { ".validate": "newData.isString() && newData.val().length <= 64" },
                  "type": { ".validate": "newData.val() === 'spend' || newData.val() === 'bonus' || newData.val() === 'gift'" },
                  "amount": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1000000" },
                  "note": { ".validate": "newData.isString() && newData.val().length <= 200" },
                  "day": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 365" },
                  "timeLabel": { ".validate": "newData.isString() && newData.val().length <= 32" },
                  "createdAt": { ".validate": "newData.isNumber()" },
                  "borrowed": { ".validate": "newData.isBoolean()" },
                  "overBudget": { ".validate": "newData.isBoolean()" },
                  "splitGroupId": { ".validate": "newData.isString() && newData.val().length <= 64" },
                  "$other": { ".validate": false }
                }
              },
              "$other": { ".validate": false }
            }
          },
          "$other": { ".validate": false }
        },
        "snapshots": {
          "$snapId": {
            ".validate": "newData.hasChildren(['id', 'createdAt', 'label', 'tracker'])",
            "id": { ".validate": "newData.isString() && newData.val() === $snapId" },
            "createdAt": { ".validate": "newData.isNumber() && newData.val() > 0" },
            "label": { ".validate": "newData.isString() && newData.val().length <= 120" },
            "trigger": { ".validate": "newData.isString() && newData.val().length <= 40" },
            "summary": { ".validate": "newData.isString() && newData.val().length <= 160" },
            "tracker": { ".validate": "newData.hasChildren(['dailyAllowance', 'totalDays', 'currentDay', 'kids'])" },
            "$other": { ".validate": false }
          }
        },
        "alerts": {
          "$alertId": {
            ".write": "auth != null && data.parent().parent().exists()",
            ".validate": "newData.hasChildren(['id', 'type', 'kidName', 'amount', 'createdAt'])",
            "id": { ".validate": "newData.isString() && newData.val() === $alertId" },
            "type": { ".validate": "newData.val() === 'bonus' || newData.val() === 'borrow_request'" },
            "kidKey": { ".validate": "newData.isString() && newData.val().length <= 24" },
            "kidName": { ".validate": "newData.isString() && newData.val().length <= 40" },
            "amount": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1000000" },
            "borrowAmount": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 1000000" },
            "note": { ".validate": "newData.isString() && newData.val().length <= 200" },
            "createdAt": { ".validate": "newData.isNumber() && newData.val() > 0" },
            "fromUid": { ".validate": "newData.isString() && newData.val().length <= 128" },
            "$other": { ".validate": false }
          }
        },
        "fcmTokens": {
          "$uid": {
            ".write": "auth != null && auth.uid == $uid && data.parent().parent().exists()",
            ".validate": "newData.hasChildren(['token', 'role', 'updatedAt'])",
            "token": { ".validate": "newData.isString() && newData.val().length >= 20 && newData.val().length <= 512" },
            "role": { ".validate": "newData.val() === 'adult' || newData.val() === 'kid'" },
            "kidKey": { ".validate": "newData.isString() && newData.val().length <= 24" },
            "updatedAt": { ".validate": "newData.isNumber() && newData.val() > 0" },
            "$other": { ".validate": false }
          }
        },
        "$other": { ".validate": false }
      }
    }
  }
}
```

3. **Verify & Configure App Check (Fraud Defense / reCAPTCHA Enterprise):**
   * Enable the **reCAPTCHA Enterprise API** in your Google Cloud project, create a web key allowing your GitHub Pages domain (e.g. `yourusername.github.io`), and register it under **Firebase Console → App Check → Apps → reCAPTCHA Enterprise (Fraud Defense)**.
   * **Travel-network tip:** Increase the **Token time-to-live (TTL)** up to **7 days** under **Firebase Console → App Check → Apps → reCAPTCHA Enterprise** so cached tokens remain valid across flights, theme parks, and flaky connections.
   * Open your live app, open **⚙️ Room → 🛠️ Advanced & Diagnostics → 🛡️ Verify App Check**, and confirm it shows **Verified ✓**.
   * In **Firebase Console → App Check → APIs → Realtime Database**, confirm **Verified requests** appear. If you frequently travel on cruise ships, resorts, or hotel captive-portal Wi-Fi where reCAPTCHA Enterprise scripts can be blocked, prefer keeping Realtime Database in **Monitoring (unenforced)** mode while traveling so saves queue and sync cleanly instead of failing attestation.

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


