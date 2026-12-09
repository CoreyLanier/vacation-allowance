# 🏰 Disney Allowance Tracker

A lightweight, single-file, mobile-first web app for tracking kids' vacation allowances, park purchases, good behavior bonuses, and gift money in real time. Built with zero frameworks or build steps and hosted on GitHub Pages.

**Live App:** [coreylanier.github.io/disney-allowance](https://coreylanier.github.io/disney-allowance/)

---

## ✨ Features

### 🔐 Separate Adult & Kid Views
* **Adult Password:** Full access to log purchases, award bonuses, add gift money, edit/delete entries, advance trip days, and manage room settings.
* **Kid Password:** Read-only view with a dedicated hero balance card, color-shifting progress bar, and a live celebration banner whenever a `⭐ Bonus` is awarded.
* **Quick Setup:** Shareable `?room=ROOM_ID` invite links pre-fill the Room ID on another phone.

### ⚡ Real-Time Sync & Offline Resilience
* **Live Updates:** Uses Firebase Realtime Database Server-Sent Events (`EventSource`) to push updates across all connected phones in real time—no manual refresh required.
* **Offline Mutation Queue:** Queues changes in `localStorage` when park reception drops and automatically merges and flushes them when back online.
* **Conflict-Safe Merges:** Uses a pull-merge-push queue so two parents logging purchases at the same time won't overwrite each other.
* **Persistent Sessions:** Stays unlocked across background tab reloads until you explicitly tap **🔒 Lock**.

### 💸 Allowance & Transaction Tools
* **Daily Unlock & Borrow-Ahead:** Tracks daily unlocked funds alongside total remaining trip budget. Borrowing from future days requires adult approval and previews how it impacts tomorrow's starting balance.
* **Multiple Entry Types:** Log **Purchases (`−`)**, **⭐ Good Behavior Bonuses (`+`)**, and **🎁 Gift / Cash (`+`)** separately.
* **50/50 Split Purchases:** Log shared items (like popcorn buckets or snacks) once on the **Both Kids** tab to split the cost evenly.
* **Edit & Undo:** Edit any logged entry inline or recover an accidental deletion with a 5-second **Undo** toast.
* **Auto-Advance Trip Day:** Set an optional **Trip Start Date** to automatically advance the trip day each morning while keeping manual `− / +` overrides.
* **Trip Summary & Backups:** Collapsible summary showing total spent, carry-home balance, bonuses, gifts, and spending by day—plus JSON export/import.
* **Home-Screen Ready:** Configured with PWA meta tags so you can add it to an iOS or Android home screen for full-screen use.

---

## 🛠️ Tech Stack

* **Frontend:** Single-file HTML5, CSS3, and Vanilla JavaScript (zero dependencies)
* **Backend:** Firebase Realtime Database (REST API + SSE)
* **Auth:** Client-side Web Crypto API (`SHA-256` with independent per-role salts)
* **Hosting:** GitHub Pages

---

## 🚀 Self-Hosting / Setup

1. **Fork or clone** this repository.
2. Create a **Firebase Realtime Database** in the [Firebase Console](https://console.firebase.google.com/).
3. Open `index.html` and update the `DB_URL` constant to your database URL:
   ```js
   const DB_URL = '[https://your-project-id-default-rtdb.firebaseio.com](https://your-project-id-default-rtdb.firebaseio.com)';
   ```
4. Enable **GitHub Pages** in your repository settings (`Settings → Pages → Deploy from branch: main`).
5. Open the deployed URL, switch to **Create New Room**, and set a **Room ID**, **Adult Password**, and **Kid Password**.

---

## 📦 Room Data Structure

Each room is stored in Firebase under `/rooms/{ROOM_ID}.json`:

```json
{
  "updatedAt": 1733700000000,
  "auth": {
    "adultSalt": "...",
    "kidSalt": "...",
    "adultHash": "...",
    "kidHash": "..."
  },
  "tracker": {
    "dailyAllowance": 25,
    "totalDays": 6,
    "currentDay": 1,
    "tripStartDate": "2026-12-04",
    "dayOverrideDate": "",
    "kids": {
      "kid1": { "id": "kid1", "name": "Sophia", "transactions": [] },
      "kid2": { "id": "kid2", "name": "Carter", "transactions": [] }
    }
  }
}
```
