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

3. **Verify & Enforce App Check:**
   * Open the live app on `coreylanier.github.io/vacation-allowance`, open **⚙️ Room → 🛡️ Verify App Check Token**, and confirm it shows **Verified ✓**.
   * In **Firebase Console → App Check → APIs → Realtime Database**, verify that **Verified requests** appear, then click **Enforce**.
4. **Optional FCM Web Push:**
   * In **Firebase Console → Project Settings → Cloud Messaging → Web Push certificates**, generate a key pair and paste the public VAPID key into **⚙️ Room → Notifications & Optional FCM Push** (then tap **🔔 Enable Notifications**).
