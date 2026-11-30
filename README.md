# Pickleball Court Booking

A responsive court booking app built with HTML, CSS, and plain JavaScript. Guests can book a court without creating an account, track a reservation with its booking code, join open play sessions, and chat with the front desk. Staff manage everything from a Firebase-authenticated admin dashboard.

The project was originally built on Supabase. The active app now runs entirely on Firebase's free **Spark plan** (no Cloud Storage and no Cloud Functions required).

## Live demo

- **Book a court (customers):** [pickleball-court-booking-alpha.vercel.app/schedule.html](https://https://pickleball-court-booking-alpha.vercel.app/index.html)
- **Admin login (staff only):** [pickleball-court-booking-alpha.vercel.app/admin-login.html](https://pickleball-court-booking-alpha.vercel.app/admin-login.html)

The admin dashboard requires a staff account (see [Staff accounts](#staff-accounts)).

## Features

**Customers**
- Live court availability with transactional slot reservation
- Guest bookings (anonymous sign-in) with cash or online (GCash/Maya) payment
- Reservation lookup by a high-entropy booking code (`PK-XXXXXXX`)
- Booking-scoped chat with the front desk
- Open play: drop-in sessions with a per-person fee and a player cap

**Staff / admin**
- Bookings dashboard: search, date and status filters, payment status, receipts, export
- Open play sessions: create, edit, cancel, view signups, mark paid/unpaid, remove players
- Courts: add, rename, set rates, activate or deactivate, available time slots
- Payment QR settings for GCash and Maya, with an optional account name

## Tech stack

- **Frontend:** HTML, CSS, plain JavaScript (Firebase compat SDK loaded from Google's CDN)
- **Backend:** Cloud Firestore and Firebase Authentication (Email/Password and Anonymous)
- **Hosting:** Vercel (or any static host, or Firebase Hosting)

## Firebase setup

1. **Create a project** in the [Firebase console](https://console.firebase.google.com) and register a **Web app**. The Spark (free) plan is enough.
2. **Add your config.** Copy the web app config into `firebase-config.js`. The file sets `window.FIREBASE_CONFIG` and the `window.USE_EMULATOR` flag. This config is public by design; access is protected by the security rules in this repository.
3. **Enable Authentication** (Authentication → Sign-in method):
   - **Email/Password** (staff accounts)
   - **Anonymous** (guest bookings)
4. **Create the Firestore database** (Firestore → Create database). Choose a nearby location, for example `asia-southeast1` (Singapore).
5. **Add authorized domains** (Authentication → Settings → Authorized domains):
   - `localhost` and `127.0.0.1` for local development (add `127.0.0.1` yourself)
   - your production hostname, for example `your-site.vercel.app`
6. **Create composite indexes.** Some queries need them (for example `open_play_sessions` on `date`, `status`, `start_time`, and `courts` on `active`, `name`). Either click the link in the console error and press **Create index**, or deploy them from `firestore.indexes.json` if the file is present.
7. **Deploy the security rules** (see [Deployment](#deployment)). Do not leave the database in test mode.
8. **Add courts.** Add courts from the admin dashboard (Courts → Add court), or create documents in the `courts` collection with a `name` string and `active: true`.

## Staff accounts

Admin access is controlled by a Firebase Auth **custom claim**, not by a Firestore record. A user is staff only if their ID token contains `staff: true`.

1. Create the account from `admin-register.html`. This only creates the Auth user; it does **not** grant admin access.
2. In the Firebase console, go to **Project settings → Service accounts → Generate new private key**.
3. Save the downloaded file in the project root as `serviceAccountKey.json`. It is listed in `.gitignore`. **Never commit, share, or paste this file anywhere.** If it leaks, delete the key in the Firebase console.
4. Install the Admin SDK and grant the claim:

   ```bash
   npm install
   node make-staff.mjs admin@example.com
   ```

5. Sign out and sign in again so the new token carries the claim.

For the local emulator only, `make-admin.mjs` sets the claim in the Auth emulator.

## Running locally

Serve the site over HTTP(S), for example with the VS Code **Live Server** extension. Firebase Auth does not work reliably from a `file://` URL.

- Customer site: `http://127.0.0.1:5501/schedule.html`
- Admin: `http://127.0.0.1:5501/admin-login.html`

An internet connection is required because the Firebase SDK loads from Google's CDN and the app talks to your real Firebase project.

## Firestore data model

- `courts/{courtId}`: court name, rate, active status, available slots
- `availability/{courtId}__{date}__{timeSlot}`: public, PII-free schedule entry and transactional slot lock
- `slot_claims/{slotId}`: private transaction proof tying a public availability slot to its booking (clients cannot read or list it)
- `bookings/{bookingCode}`: reservation details; the document ID is the `PK-` code. New bookings are bound to their creator's Auth UID, so a booking code alone does not grant access. Legacy reservations without an owner are staff-only.
- `bookings/{bookingId}/messages/{messageId}`: booking-specific chat
- `open_play_sessions/{sessionId}`: open play sessions (court, date, start and end time, fee per person, max players, note, status) and their signups
- `settings/paymentQR`: GCash and Maya QR images (resized base64), account names, and update time. Public read, staff-only write.

Availability documents contain only `court_id`, `date`, `time_slot`, and `status`. The private slot claim lets the rules verify that the booking and the slot lock are written atomically without putting a booking ID in public availability. Booking timestamps use the Philippine UTC+8 wall clock for rule checks and are limited to the next 30 days.

### Images without Cloud Storage

Firebase Storage needs a paid plan, so this project stores images in Firestore instead:

- **Payment QR codes:** resized in the browser (max 600 px wide) and saved as a base64 string in `settings/paymentQR`.
- **Payment proof (online bookings):** customers enter their GCash/Maya reference number and may attach a screenshot, which is resized in the browser and saved as base64 in a subcollection of the reservation. Firestore documents are limited to 1 MB, so keep images small.

If you later upgrade to the Blaze plan, you can move these images to Cloud Storage.

## Emulator testing

The Firebase emulators are configured in `firebase.json`. To use them:

1. Set `window.USE_EMULATOR = true` in `firebase-config.js`.
2. Start the emulators:

   ```bash
   firebase emulators:start --project demo-pickleball --only auth,firestore
   ```

Set the flag back to `false` to use your real Firebase project. See `TEST_PLAN.md` for manual steps covering concurrent booking and rules enforcement.

Existing Firestore test records that use an older booking-code lookup or availability schema are incompatible with this version. Clear test and emulator data before testing. For production data, back it up and migrate it deliberately.

## Deployment

1. Deploy the static app to Vercel (or any static host). Add the production hostname to Firebase **Authorized domains**.
2. Install and sign in to the Firebase CLI, then select your project:

   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add
   ```

3. Deploy the rules (and indexes, if `firestore.indexes.json` exists) whenever they change:

   ```bash
   firebase deploy --only firestore:rules,firestore:indexes
   ```

## Before going live

- [ ] Firestore **security rules are deployed**. Test mode is open to everyone and expires after 30 days.
- [ ] `serviceAccountKey.json` exists only on your computer and is in `.gitignore`.
- [ ] Your production domain is in Firebase **Authorized domains**.
- [ ] All needed composite indexes show **Enabled**.
- [ ] `window.USE_EMULATOR` is `false`.
- [ ] Any emulator-only sample payment QR or fallback code and asset are removed. A sample QR is not a payment destination for this court.
- [ ] Real GCash and Maya QR codes are uploaded under Courts → Payment QR settings. These QR images and account names are public.
- [ ] Consider enabling Firebase **App Check** to reduce abuse of your public Firebase config.
