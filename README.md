# Pickleball Court Booking

A responsive court booking app built with HTML, CSS, and JavaScript. Guests can book without creating an account, track a reservation using its code, and chat with the front desk. Staff use a Firebase-authenticated admin dashboard.

This project was previously backed by Supabase; the active app now uses Firebase.

## Features

- Live court availability and transactional slot reservation
- Guest bookings with cash or online payment status
- Reservation lookup by a high-entropy booking code
- Booking-scoped chat with payment-proof image uploads
- Admin dashboard for bookings and court management

## Tech stack

- Frontend: HTML, CSS, and plain JavaScript
- Backend: Cloud Firestore, Firebase Authentication, and Firebase Storage
- Hosting: Vercel (or any static web host)

## Firebase setup

1. Create a Firebase project and register a Web app.
2. In **Authentication → Sign-in method**, enable **Email/Password**.
3. Create the default Firestore database and enable Firebase Storage.
4. Copy the Web app configuration into `firebase-config.js` and replace `YOUR_STORAGE_BUCKET` in `firestore.rules` with the exact `storageBucket` value. The Firebase web config is public; access is protected by the rules in this repository.
5. Add your production hostname under **Authentication → Settings → Authorized domains**.
6. Install and sign in to the Firebase CLI, select the project, and publish the rules:

   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add
   firebase deploy --only firestore:rules,storage
   ```

7. In Firestore, create one document per court in `courts`. Let Firestore generate each document ID, and add a `name` string and `active: true` boolean. The app creates availability and booking records as guests reserve slots.
8. Create a staff account from `admin-register.html` and verify the account's UID. A trusted project administrator must set the Firebase Auth custom claim `staff: true` using the Admin SDK. Existing `profiles.is_admin` values do not grant access. Staff must sign in again after provisioning. For the local emulator only, run `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 node make-admin.mjs <auth-user-uid>`.
9. Serve the site over HTTP(S), for example with VS Code Live Server. Firebase Auth does not work reliably from a `file://` URL.

Firebase web SDK scripts are loaded from Google's CDN, so an internet connection is required. Keep the deployed Firestore and Storage rules restrictive; do not replace them with test-mode rules.

In **Courts → Payment QR settings**, staff can upload a JPEG/PNG under 2 MB and optionally add the account name customers will see. The payment QR images and account names are public. The emulator temporarily shows `assets/sample-gcash-qr.png` as a labeled GCash sample only when no GCash QR has been uploaded. **Remove the fallback code and sample asset before going live:** the supplied QR belongs to a third party and is not a payment destination for this court.

## Firestore data model

- `courts/{courtId}` — court name and active status
- `availability/{courtId}__{date}__{timeSlot}` — public, PII-free schedule entry and transactional slot lock
- `bookings/{bookingCode}` — reservation details; the document ID is the `PK-` code. New bookings and open-play signups are bound to their creator's Auth UID; a booking code alone does not grant access, and legacy reservations without an owner are staff-only.
- `slot_claims/{slotId}` — private transaction proof tying the public availability slot to its booking; clients cannot read or list this collection
- `bookings/{bookingId}/messages/{messageId}` — booking-specific chat
- `payment-proofs/{bookingCode}/{fileName}` — payment-proof images in Firebase Storage

Availability documents contain only `court_id`, `date`, `time_slot`, and `status`; the private slot claim lets the rules verify that the booking and slot lock are written atomically without putting a booking ID in public availability. Booking timestamps use the Philippine UTC+8 wall clock for rule checks and are limited to the next 30 days.

Existing Firestore test records using the previous booking-code lookup or availability schema are incompatible. Clear test/emulator data before testing this version. For production data, back it up and migrate it deliberately rather than deleting it blindly.

## Emulator testing

The Firebase emulators are configured in `firebase.json`. Start them with:

```bash
firebase emulators:start --project demo-pickleball --only auth,firestore,storage
```

The app automatically connects to the emulators on `localhost`. See [TEST_PLAN.md](./TEST_PLAN.md) for manual steps covering concurrent booking and rules enforcement.

## Deployment

Deploy the static app using the existing hosting provider (for example, Vercel), then deploy Firestore and Storage rules whenever they change:

```bash
firebase deploy --only firestore:rules,storage
```
