// Seed a booking via firebase-admin (emulator) so storage rules can find it.
// The document ID must be the booking code: storage.rules checks bookings/{bookingCode}.
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const adminApp = initializeApp({ projectId: 'demo-pickleball' });
const ownerUid = process.argv[2];
if (!ownerUid) throw new Error('Usage: node test_seed_booking.mjs <emulator-auth-owner-uid>');

const db = getFirestore(adminApp);
await db.collection('bookings').doc('PK-TEST123').set({
  booking_code: 'PK-TEST123',
  owner_uid: ownerUid,
  guest_name: 'Test Guest',
  guest_phone: '0000000000',
  court_id: 'Court 1',
  date: '2026-12-01',
  time_slot: '10:00',
  status: 'pending_confirmation',
  total_price: 500,
  payment_method: 'online',
  created_at: new Date()
});
console.log('Seeded booking PK-TEST123');
process.exit(0);
