🏰 Disney Allowance Tracker
​A lightweight, single-file web app for tracking kids' daily vacation allowances, park purchases, good behavior bonuses, and gift cards in real time. Designed for mobile use in the parks—even with spotty cell reception.
​✨ Features
​Separate Adult & Kid Views: Protect each room with an Adult Password (full edit & settings access) and a Kid Password (read-only view with a kid-friendly balance hero, color-shifting progress bar, and bonus celebration popups).
​Real-Time Live Sync: Uses Firebase Realtime Database Server-Sent Events (SSE) to push updates across all family devices automatically—no manual refresh required.
​Offline Queue & Conflict Protection: Spotty reception in ride queues? Purchases and edits are queued locally and automatically merged and synced once you're back online, without overwriting another parent's simultaneous edits.
​Daily Unlock & Borrow-Ahead Tracking: Automatically unlocks daily allowance per trip day. If a purchase exceeds today's balance, the app calculates the exact impact on tomorrow's starting balance and requires adult approval.
​50/50 Split Purchases: Log shared items (like popcorn buckets or snacks) on the Both Kids tab to split the cost evenly in one tap.
​⭐ Bonuses & 🎁 Gifts: Track good behavior bonuses and outside cash/gift cards separately from the base daily allowance.
​Edit & Undo: Tap any entry to edit its amount, type, day, or note—or tap Undo on the toast notification if you delete an entry by mistake.
​Auto-Advancing Trip Day: Optionally set a Trip Start Date in settings so the trip day advances automatically each morning (with manual − / + overrides anytime).
​Trip Summary: Expandable breakdown of total spent, carry-home balance, bonuses, gifts, and spending by day.
​Easy Sharing & Backups: Share a pre-filled ?room=YOURROOM invite link from settings, and export/import full JSON backups anytime.
​Installable PWA: Add to your iOS or Android Home Screen for a full-screen, app-like experience.
​🚀 Getting Started
​Using the App
​1. Open the hosted index.html page on your phone.
​2. Select Create New Room, choose a Room ID (e.g., LANIER6), and set separate Adult and Kid passwords (minimum 4 characters each).
​3. Tap ⚙️ Room to customize kid names, daily allowance, total trip days, and an optional trip start date.
​4. Tap 🔗 Copy Room Invite Link to quickly set up another parent's phone or a kid's device.
​Deploying Your Own Copy
​This project is a single self-contained index.html file with no build step or dependencies.