# Firebase Emulator Test Plan

## Start the emulators

The repository's `firebase.json` configures Auth, Firestore, Storage, and the Emulator UI.

```bash
firebase emulators:start --project demo-pickleball --only auth,firestore,storage
```

Serve the repository over HTTP on `localhost` (for example, `python -m http.server 8000`) and open `schedule.html`. The app uses the Firebase emulators automatically on localhost. In the Emulator UI at `http://localhost:4000`, seed an active court document in `courts`, with `name` and `active: true`.

Use a browser DevTools console on the served app for tests that must run under client security rules. Avoid using the Emulator UI to test permissions; its administrative interface does not represent an unauthenticated client.

## Concurrent booking

Choose a future date/time within 30 days and an active court, then run the following in a console. Replace the court ID and date/time with values for the seeded court and an available slot.

```js
const args = {
  court_id: 'COURT_DOCUMENT_ID',
  date: '2026-10-25',
  time_slot: '10:00',
  guest_name: 'Guest One',
  guest_phone: '+63 912 345 6789',
  payment_method: 'cash',
  status: 'awaiting_cash_payment'
};
const results = await Promise.allSettled([
  createBooking({ ...args, guest_name: 'Guest One' }),
  createBooking({ ...args, guest_name: 'Guest Two' })
]);
console.log(results);
```

Expected: exactly one fulfilled result and one rejected result with a message containing `just booked`. Check that only one booking exists for that court/date/time.

## Availability privacy and booking access

Run these as a non-admin in the browser console:

```js
const slots = await firebaseDb.collection('availability').get();
console.table(slots.docs.map((doc) => ({ id: doc.id, fields: Object.keys(doc.data()) })));
await firebaseDb.collection('bookings').get();
```

Expected: each availability document has exactly `court_id`, `date`, `time_slot`, and `status`, with no booking ID or guest details. The bookings collection query must fail with `permission-denied`. Reading a known `bookings/{PK-...}` document should work.

`slot_claims` is private; trying to read or list it as a client must fail. Its `booking_id` value is not present in availability documents.

## Open play signup flow and privacy

As an admin, create an upcoming session with a future date, a start time of `20:00`, an end time of `23:00`, a fee, and a note. Confirm the admin list shows `8:00 PM - 11:00 PM`.

As an unauthenticated guest, choose that date on `schedule.html`, join the session, and submit a name, phone number, and payment method. Expected: a `PK-` reservation code, an open-play confirmation with the session date/time, named courts, per-person fee, one player, live spots left, and the note. The capacity counter and signup are written atomically; a full session must refuse another signup with a clear message.

As admin, use **View signups**. Its query is `open_play_signups` filtered by `session_id`, ordered by `created_at`, and limited to 100 results to match the admin-only Firestore list rule. It must show guest details, payment status, and controls to mark paid or remove. Admin list and status updates must succeed. An empty session shows `No signups yet`; a failed list load offers Retry.

As a guest, reading your own signup by its reservation code from the same Auth session must work. Reading another customer's signup or listing `open_play_signups` must fail with `permission-denied`. Reads and lists of the private `open_play_sessions/{sessionId}/signup_claims` collection must also fail.

## Profiles write protection

As an unauthenticated or non-admin client, run:

```js
await firebaseDb.collection('profiles').doc('not-an-admin').set({ is_admin: true });
```

Expected: `permission-denied`.

## Past and advance-window rules

The UI should display past slots as `Past` and disable them, and display slots more than 30 days ahead as `Too far` and disable them. The previous-week button should be disabled while the current week is displayed; the next-week button should stop navigation beyond the booking window.

To test server-side rules rather than the app's early client validation, run this helper in the browser console. Use the same active court ID as above. It attempts the required three-document atomic write with an invalid date; each commit must fail with `permission-denied`.

```js
async function tryInvalidWindow(date, timeSlot) {
  const bookingCode = generateBookingCode();
  const availabilityId = slotDocumentId('COURT_DOCUMENT_ID', date, timeSlot);
  const booking = {
    availability_id: availabilityId,
    court_id: 'COURT_DOCUMENT_ID',
    date,
    time_slot: timeSlot,
    slot_start: firebase.firestore.Timestamp.fromDate(getSlotStart(date, timeSlot)),
    guest_name: 'Rules test',
    guest_phone: '+63 912 345 6789',
    payment_method: 'cash',
    status: 'awaiting_cash_payment',
    created_at: firebase.firestore.FieldValue.serverTimestamp()
  };
  const batch = firebaseDb.batch();
  batch.set(firebaseDb.collection('bookings').doc(bookingCode), booking);
  batch.set(firebaseDb.collection('availability').doc(availabilityId), {
    court_id: booking.court_id,
    date,
    time_slot: timeSlot,
    status: booking.status
  });
  batch.set(firebaseDb.collection('slot_claims').doc(availabilityId), { booking_id: bookingCode });
  await batch.commit();
}

await tryInvalidWindow('2020-01-01', '10:00'); // past
await tryInvalidWindow('2035-01-01', '10:00'); // more than 30 days ahead
```

## Other rules checks

- Non-admins cannot create, update, or delete `profiles`.
- A guest may only change booking status from `awaiting_payment` to `pending_confirmation`, with no other fields changed.
- Messages require a real parent booking, a 1–100 character sender name, server timestamp, and non-empty text unless an attachment path or legacy image URL is supplied. New attachments store the Storage object path; guests see the attachment in chat, while admins download it through the authenticated Storage SDK.
- Storage uploads must use `payment-proofs/{bookingCode}/{fileName}`, have an `image/*` or `application/pdf` content type, and be smaller than 5 MiB. A reservation document with that code must exist. Reads are admin-only; updates and deletes are denied.

## Test data

The booking document ID is now the secret reservation code. Availability documents contain only four public fields, while private `slot_claims/{slotId}` records tie the slot lock and booking together in a transaction. Old test data using a separate `booking_codes` collection or availability documents with `booking_id` is incompatible. Clear emulator data before testing this schema. Do not clear production Firestore data without a backup and an intentional migration plan.
