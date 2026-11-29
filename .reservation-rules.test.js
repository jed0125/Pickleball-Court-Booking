const fs = require('node:fs');
const assert = require('node:assert/strict');
const { assertFails, initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } = require('firebase/firestore');
const { deleteObject, getBytes, ref, uploadBytes } = require('firebase/storage');

async function run() {
  const env = await initializeTestEnvironment({
    projectId: 'demo-pickleball',
    firestore: { host: '127.0.0.1', port: 8080, rules: fs.readFileSync('firestore.rules', 'utf8') },
    storage: { host: '127.0.0.1', port: 9199, rules: fs.readFileSync('storage.rules', 'utf8') }
  });
  const owner = env.authenticatedContext('owner');
  const other = env.authenticatedContext('other');
  const guest = env.unauthenticatedContext();
  const staff = env.authenticatedContext('staff-user', { staff: true });
  const booking = 'bookings/PK-TEST123';
  const legacy = 'bookings/PK-LEGACY';
  const signup = 'open_play_signups/PK-SGNUP2';
  const folder = 'payment-proofs/PK-TEST123';
  const runId = Date.now().toString(36);
  const ownerProof = folder + '/owner-' + runId + '.png';
  const image = { contentType: 'image/png' };
  const photo = new Uint8Array([1, 2, 3]);
  const message = (bookingId, uid = 'owner', role = 'customer') => ({
    booking_id: bookingId,
    senderUid: uid,
    senderRole: role,
    sender_type: role === 'admin' ? 'admin' : 'guest',
    sender_name: role === 'admin' ? 'Front desk' : 'Player',
    text: 'Hello',
    image_url: null,
    created_at: serverTimestamp()
  });
  const chatMessage = (context, parent, id) => doc(context.firestore(), parent, 'messages', id + '-' + runId);
  const send = (context, parent, id, data) => setDoc(chatMessage(context, parent, id), data);
  const chats = (context, parent) => getDocs(collection(context.firestore(), parent, 'messages'));
  const proof = (context, path) => ref(context.storage('gs://demo-pickleball.appspot.com'), path);
  async function check(label, operation, denied = false) {
    if (denied) await assertFails(operation); else await operation;
    console.log(`PASS ${denied ? 'deny' : 'allow'}: ${label}`);
  }

  try {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await Promise.all([
        setDoc(doc(db, booking), { owner_uid: 'owner', guest_name: 'Player', status: 'awaiting_payment' }),
        setDoc(doc(db, legacy), { guest_uid: 'owner', guest_name: 'Player' }),
        setDoc(doc(db, signup), { owner_uid: 'owner', guest_name: 'Player' })
      ]);
    });
    await check('owner customer message on own court booking', send(owner, booking, 'customer', message('PK-TEST123')));
    await check('owner customer message on own open-play signup', send(owner, signup, 'customer', message('PK-SGNUP2')));
    await check('owner reads own chat', chats(owner, booking));
    await check('customer pretends to be admin', send(owner, booking, 'spoof-role', message('PK-TEST123', 'owner', 'admin')), true);
    await check('customer submits forged sender UID', send(owner, booking, 'spoof-uid', message('PK-TEST123', 'other')), true);
    await check('customer submits attachment from another reservation', send(owner, booking, 'other-proof', {
      ...message('PK-TEST123'), attachment_path: 'payment-proofs/PK-LEGACY/file.png'
    }), true);
    await check('authenticated nonowner reads chat', chats(other, booking), true);
    await check('unauthenticated user reads chat', chats(guest, booking), true);
    await check('nonowner reads reservation document', getDoc(doc(other.firestore(), booking)), true);
    await check('legacy guest UID does not grant reservation access', getDoc(doc(owner.firestore(), legacy)), true);
    await check('legacy guest UID does not grant chat access', chats(owner, legacy), true);
    await check('staff reads legacy chat', chats(staff, legacy));
    await check('staff reads owned chat', chats(staff, booking));
    await check('staff sends a Front desk message', send(staff, legacy, 'reply', message('PK-LEGACY', 'staff-user', 'admin')));
    const staffReply = chatMessage(staff, legacy, 'reply');
    await check('staff edits message', updateDoc(staffReply, { text: 'Changed' }), true);
    await check('staff deletes message', deleteDoc(staffReply), true);
    await check('self-admin profile', setDoc(doc(owner.firestore(), 'profiles/owner'), { is_admin: true }), true);
    await check('guest UID hijack', updateDoc(doc(other.firestore(), booking), { guest_uid: 'other' }), true);
    await check('owner UID hijack', updateDoc(doc(other.firestore(), booking), { owner_uid: 'other' }), true);
    await check('owner changes owner UID', updateDoc(doc(owner.firestore(), booking), { owner_uid: 'other' }), true);
    await check('own booking PNG upload', uploadBytes(proof(owner, ownerProof), photo, image));
    await check('own open-play signup PNG upload', uploadBytes(proof(owner, 'payment-proofs/PK-SGNUP2/' + runId + '.png'), photo, image));
    await check('nonowner uploads into booking', uploadBytes(proof(other, folder + '/other.png'), photo, image), true);
    await check('owner uploads oversized proof', uploadBytes(proof(owner, folder + '/large.png'), new Uint8Array(5 * 1024 * 1024), image), true);
    await check('owner uploads wrong MIME type', uploadBytes(proof(owner, folder + '/wrong.txt'), photo, { contentType: 'text/plain' }), true);
    await check('staff uploads into nonexistent reservation', uploadBytes(proof(staff, 'payment-proofs/PK-MISSING/no.png'), photo, image), true);
    await check('staff uploads into legacy booking', uploadBytes(proof(staff, 'payment-proofs/PK-LEGACY/' + runId + '.png'), photo, image));
    await check('owner reads proof', getBytes(proof(owner, ownerProof)), true);
    await check('staff reads proof', getBytes(proof(staff, ownerProof)).then((bytes) => {
      assert.deepEqual(new Uint8Array(bytes), photo);
    }));
    await check('staff overwrites proof', uploadBytes(proof(staff, ownerProof), photo, image), true);
    await check('staff deletes proof', deleteObject(proof(staff, ownerProof)), true);

    const payment = (context) => doc(context.firestore(), 'settings/paymentQR');
    const qr = (context, method) => proof(context, 'payment-qr/' + method);
    const jpeg = { contentType: 'image/jpeg' };
    const settings = {
      gcash: { url: 'https://example.test/gcash', accountName: 'GCash fixture', updatedAt: serverTimestamp() },
      maya: { url: 'https://example.test/maya', accountName: 'Maya fixture', updatedAt: serverTimestamp() }
    };
    await check('staff writes payment settings', setDoc(payment(staff), settings));
    await check('signed-out visitor reads payment settings', getDoc(payment(guest)).then((snapshot) => {
      assert.equal(snapshot.data().gcash.accountName, 'GCash fixture');
    }));
    await check('nonstaff updates payment settings', setDoc(payment(owner), settings), true);
    await check('nonstaff deletes payment settings', deleteDoc(payment(owner)), true);
    await check('other settings are not public', getDoc(doc(guest.firestore(), 'settings/private')), true);
    await check('staff uploads PNG for GCash', uploadBytes(qr(staff, 'gcash'), photo, image));
    await check('staff uploads JPEG for Maya', uploadBytes(qr(staff, 'maya'), photo, jpeg));
    await check('signed-out visitor reads QR image', getBytes(qr(guest, 'gcash')));
    await check('signed-out visitor uploads QR image', uploadBytes(qr(guest, 'new'), photo, image), true);
    await check('nonstaff uploads QR image', uploadBytes(qr(owner, 'new'), photo, image), true);
    await check('nonstaff replaces QR image', uploadBytes(qr(owner, 'gcash'), photo, image), true);
    await check('nonstaff deletes QR image', deleteObject(qr(owner, 'gcash')), true);
    await check('staff uploads GIF', uploadBytes(qr(staff, 'invalid'), photo, { contentType: 'image/gif' }), true);
    await check('staff uploads PDF', uploadBytes(qr(staff, 'invalid'), photo, { contentType: 'application/pdf' }), true);
    await check('staff uploads QR over 2 MiB', uploadBytes(qr(staff, 'invalid'), new Uint8Array(2 * 1024 * 1024 + 1), image), true);
    await check('staff replaces GCash with JPEG', uploadBytes(qr(staff, 'gcash'), new Uint8Array([4, 5, 6]), jpeg));
    await check('public read returns replaced QR bytes', getBytes(qr(guest, 'gcash')).then((bytes) => {
      assert.deepEqual(new Uint8Array(bytes), new Uint8Array([4, 5, 6]));
    }));
    await check('staff deletes both QR images', Promise.all(['gcash', 'maya'].map((method) => deleteObject(qr(staff, method)))));
    await check('staff deletes payment settings', deleteDoc(payment(staff)));

    // Cancellation tests
    // Set up a cancelled booking for message and upload tests
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings/PK-CANCELLED'), {
        owner_uid: 'owner',
        guest_name: 'Player',
        status: 'cancelled',
        cancelledAt: serverTimestamp(),
        cancelledBy: 'staff-user'
      });
      await setDoc(doc(db, 'open_play_signups/PK-CANCELLED-SU'), {
        owner_uid: 'owner',
        guest_name: 'Player',
        status: 'cancelled',
        cancelledAt: serverTimestamp(),
        cancelledBy: 'staff-user'
      });
    });

    await check('staff cancels active court booking', updateDoc(doc(staff.firestore(), 'bookings/PK-TEST123'), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      cancelledBy: 'staff-user',
      cancelReason: 'No show',
      updated_at: serverTimestamp()
    }));
    await check('staff cancels active open-play signup', updateDoc(doc(staff.firestore(), 'open_play_signups/PK-SGNUP2'), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      cancelledBy: 'staff-user',
      cancelReason: 'No show',
      updated_at: serverTimestamp()
    }));
    await check('customer cancels own court booking', updateDoc(doc(owner.firestore(), 'bookings/PK-TEST123'), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      cancelledBy: 'owner',
      cancelReason: 'Changed mind',
      updated_at: serverTimestamp()
    }), true);
    await check('customer cancels own open-play signup', updateDoc(doc(owner.firestore(), 'open_play_signups/PK-SGNUP2'), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      cancelledBy: 'owner',
      cancelReason: 'Changed mind',
      updated_at: serverTimestamp()
    }), true);
    await check('customer edits status on active booking', updateDoc(doc(owner.firestore(), 'bookings/PK-TEST123'), {
      status: 'confirmed',
      updated_at: serverTimestamp()
    }), true);
    await check('customer message on cancelled court booking', send(owner, 'bookings/PK-CANCELLED', 'cancelled-msg', message('PK-CANCELLED')), true);
    await check('customer message on cancelled open-play signup', send(owner, 'open_play_signups/PK-CANCELLED-SU', 'cancelled-msg', message('PK-CANCELLED-SU')), true);
    await check('staff message on cancelled court booking', send(staff, 'bookings/PK-CANCELLED', 'staff-reply', message('PK-CANCELLED', 'staff-user', 'admin')));
    await check('owner uploads proof to cancelled court booking', uploadBytes(proof(owner, 'payment-proofs/PK-CANCELLED/' + runId + '.png'), photo, image), true);
    await check('owner uploads proof to cancelled open-play signup', uploadBytes(proof(owner, 'payment-proofs/PK-CANCELLED-SU/' + runId + '.png'), photo, image), true);
    await check('staff uploads proof to cancelled court booking', uploadBytes(proof(staff, 'payment-proofs/PK-CANCELLED/' + runId + '.png'), photo, image));
    await check('staff uploads proof to cancelled open-play signup', uploadBytes(proof(staff, 'payment-proofs/PK-CANCELLED-SU/' + runId + '.png'), photo, image));

    // Test new booking on cancelled slot
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      const cancelledSlot = 'availability/court1__2025-01-01__10:00';
      const slotClaim = 'slot_claims/court1__2025-01-01__10:00';
      await setDoc(doc(db, cancelledSlot), { court_id: 'court1', date: '2025-01-01', time_slot: '10:00', status: 'cancelled' });
      await setDoc(doc(db, slotClaim), { booking_id: 'PK-OLD123' });
    });
    await check('new booking on cancelled slot allowed', env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      const newBookingCode = 'PK-NEW456';
      await setDoc(doc(db, 'bookings/' + newBookingCode), {
        owner_uid: 'owner',
        court_id: 'court1',
        date: '2025-01-01',
        time_slot: '10:00',
        guest_name: 'Player',
        guest_phone: '+15551234567',
        payment_method: 'online',
        status: 'awaiting_payment',
        hourly_rate: 500,
        total_price: 500,
        slot_start: serverTimestamp(),
        availability_id: 'court1__2025-01-01__10:00',
        created_at: serverTimestamp(),
        booking_code: newBookingCode
      });
      await setDoc(doc(db, 'availability/court1__2025-01-01__10:00'), {
        court_id: 'court1',
        date: '2025-01-01',
        time_slot: '10:00',
        status: 'awaiting_payment'
      });
      await setDoc(doc(db, 'slot_claims/court1__2025-01-01__10:00'), { booking_id: newBookingCode });
    }));

    // Court creation tests
    await check('staff creates valid court', setDoc(doc(staff.firestore(), 'courts/court-new'), {
      name: 'Court 1',
      active: true,
      rate_per_hour: 300,
      open_time: '16:00',
      close_time: '02:00',
      created_at: serverTimestamp()
    }));
    await check('staff creates court without optional times', setDoc(doc(staff.firestore(), 'courts/court-new2'), {
      name: 'Court 2',
      active: true,
      rate_per_hour: 500,
      created_at: serverTimestamp()
    }));
    await check('non-staff creates court', setDoc(doc(owner.firestore(), 'courts/court-new3'), {
      name: 'Court 3',
      active: true,
      rate_per_hour: 300,
      created_at: serverTimestamp()
    }), true);
    await check('guest creates court', setDoc(doc(guest.firestore(), 'courts/court-new4'), {
      name: 'Court 4',
      active: true,
      rate_per_hour: 300,
      created_at: serverTimestamp()
    }), true);
    await check('staff creates court with missing name', setDoc(doc(staff.firestore(), 'courts/court-new5'), {
      name: '',
      active: true,
      rate_per_hour: 300,
      created_at: serverTimestamp()
    }), true);
    await check('staff creates court with negative price', setDoc(doc(staff.firestore(), 'courts/court-new6'), {
      name: 'Court 6',
      active: true,
      rate_per_hour: -100,
      created_at: serverTimestamp()
    }), true);
    await check('staff creates court with invalid open_time format', setDoc(doc(staff.firestore(), 'courts/court-new7'), {
      name: 'Court 7',
      active: true,
      rate_per_hour: 300,
      open_time: '25:00',
      close_time: '02:00',
      created_at: serverTimestamp()
    }), true);
  } finally {
    await env.cleanup();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
