# ✈️ Vacation Allowance Tracker

A lightweight, zero-build, mobile-first Progressive Web App (PWA) for tracking kids' vacation allowances, purchases, good behavior bonuses, and gift money in real time. Served as static files on GitHub Pages with native ES modules.

**Live App:** [coreylanier.github.io/vacation-allowance](https://coreylanier.github.io/vacation-allowance/)

---

## ✨ Features

### 🔐 Role Auth, Anonymous Sessions & App Check
* **Adult & Kid Roles:** Separate PBKDF2 (`100,000` iterations, legacy SHA-256 fallback) passwords paired with **Firebase Anonymous Auth** and room-scoped `adultUids` server-side enforcement. Locking out or switching to Kid View immediately revokes that device's server-side Adult write access; rotating the Adult password revokes other devices until re-verified.
* **App Check (reCAPTCHA v3):** Initializes `ReCaptchaV3Provider` before RTDB/Auth calls and includes an in-app **Verify App Check Token** diagnostic inside **⚙️ Room**.
* **Kid View & Borrow Requests:** Read-only wallet view, *"Can I Afford It?"* calculator, animated `⭐ Bonus` celebrations, and a one-tap **🙋 Ask Parent to Borrow Ahead** alert button.

### ⚡ Real-Time Sync, Alerts & Cloud Snapshots
* **Firebase v11 Modular SDK:** Live `onValue` sync, atomic `runTransaction` merges, offline `localStorage` mutation queue, and `sw.js` network-first PWA caching.
* **Notifications & Optional FCM Push:** Live device alerts for Kid bonuses and Adult borrow requests, plus optional Firebase Cloud Messaging (FCM) Web Push registration via your room's VAPID key.
* **Cloud Snapshots & JSON Backup:** Automatic daily checkpoints and pre-import/pre-settings safety snapshots stored in RTDB (retains last 10) with one-tap restore, alongside manual JSON export/import.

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
          "dailyAllowance": { ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 100000" },
          "totalDays": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 365" },
          "currentDay": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= newData.parent().child('totalDays').val()" },
          "tripStartDate": { ".validate": "newData.isString() && newData.val().length <= 20" },
          "dayOverrideDate": { ".validate": "newData.isString() && newData.val().length <= 20" },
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

3. **Verify & Enforce App Check (Fraud Defense):**
   * Open the live app on `coreylanier.github.io/vacation-allowance`, open **⚙️ Room → 🛡️ Verify App Check**, and confirm it shows **Verified ✓**.
   * In **Firebase Console → App Check → APIs → Realtime Database**, verify that **Verified requests** appear, then click **Enforce**.

---

## 🎛️ Firebase Remote Config (Free on Spark — Live Tweaks Without Pushing Code)

Open **Firebase Console → Remote Config** and add any of these parameters, then click **Publish changes**:

| Parameter Key | Type | Example Value | What It Does |
| :--- | :--- | :--- | :--- |
| `banner_text` | String | `Welcome to EPCOT!` | Shows a dismissible announcement banner at the top of the app |
| `banner_icon` | String | `🌍` | Emoji prefix shown on the live banner |
| `banner_style` | String | `accent`, `green`, `amber`, or `purple` | Banner highlight color |
| `accent_override` | String | `purple` or `#ec4899` | Live park-day theme override (preset name or `#rrggbb` hex; leave blank to use each room's setting) |
| `enable_kid_calculator` | Boolean | `true` / `false` | Show or hide the Kid *"Can I Afford It?"* calculator |
| `enable_borrow_requests` | Boolean | `true` / `false` | Show or hide the Kid *"Ask Parent to Borrow Ahead"* button |
| `enable_split_purchases` | Boolean | `true` / `false` | Show or hide the Adult *"Split Shared Purchase"* card |
| `enable_cloud_snapshots` | Boolean | `true` / `false` | Show or hide the Cloud Snapshots backup section |
| `use_server_auth_function` | Boolean | `false` / `true` | Turn `true` after deploying Cloud Functions to verify passwords strictly on the server |

Changes appear automatically within 1 minute (or immediately via **⚙️ Room → 🔄 Refresh Config**).

---

## 🔔 Firebase Cloud Messaging / FCM Web Push (Free on Spark, Auto-Triggers on Blaze)

1. In **Firebase Console → Project Settings → Cloud Messaging → Web Push certificates**, generate a key pair and copy the public key string.
2. Open **⚙️ Room → Notifications & FCM Push**, paste the key into **FCM Web Push VAPID Key**, tap **Save & Sync**, and tap **🔔 Enable Notifications on This Device**.
3. **Test on Spark:** Tap **📋 Copy Device Push Token**, open **Firebase Console → Messaging → New campaign → Send test message**, paste your token, and send a real background push notification to your phone!

---

## ⚡ Cloud Functions Backend (`functions/index.js` — Optional Blaze Plan)

The `/functions` directory includes 5 Firebase Cloud Functions v2 triggers (2M free invocations/month on Blaze):
1. **`onBonusLoggedPush`** — Automatically sends an FCM push notification to Kid devices the instant an Adult logs a `⭐ Bonus` or `🎁 Gift`.
2. **`onBorrowRequestPush`** — Automatically sends an FCM push notification to Adult devices when a Kid taps **🙋 Ask Parent to Borrow Ahead**.
3. **`advanceTripDaysMidnightET`** — Scheduled cron (`0 0 * * *`, `America/New_York`) that advances `currentDay` automatically at 12:00 AM Eastern Time for all rooms with a `tripStartDate`.
4. **`verifyRoomPassword`** & **`updateRoomPasswords`** — Server-side PBKDF2/SHA-256 verification (with timing-safe comparison & brute-force rate limiting) so password hashes never need to leave Firebase.

**Deploy from your computer or Cloud Shell:**
```bash
npm install -g firebase-tools
firebase login
firebase use vacation-allowance
cd functions && npm install && cd ..
firebase deploy --only functions
```
After deploying, set `use_server_auth_function = true` in **Firebase Remote Config** to route logins through `verifyRoomPassword` automatically.

