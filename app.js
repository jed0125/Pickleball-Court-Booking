let firebaseDb = null;
let firebaseAuth = null;

const PHILIPPINES_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

function initFirebase() {
  if (firebaseDb) return;
  if (!window.firebase || !window.FIREBASE_CONFIG) {
    throw new Error('Firebase SDK or configuration is missing. Check firebase-config.js and the Firebase scripts.');
  }
  if (!window.FIREBASE_CONFIG.apiKey || window.FIREBASE_CONFIG.apiKey === 'YOUR_API_KEY'
      || window.FIREBASE_CONFIG.projectId === 'YOUR_PROJECT_ID'
      || window.FIREBASE_CONFIG.appId === 'YOUR_APP_ID') {
    throw new Error('Configure your Firebase project in firebase-config.js before using the app.');
  }

  const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(window.FIREBASE_CONFIG);
  firebaseDb = app.firestore();
  firebaseAuth = app.auth();
  if (window.USE_EMULATOR === true) {
    firebaseAuth.useEmulator('http://127.0.0.1:9099');
    firebaseDb.useEmulator('127.0.0.1', 8080);
  }
}

function formatDate(date) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTime(date) {
  return date.toTimeString().slice(0, 5);
}

function parseDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function getUrlParam(name) {
  const params = new URLSearchParams(window.location.search);
  return params.get(name);
}

function showAlert(message, type = 'info') {
  const container = document.getElementById('alert-container') || document.body;
  const alert = document.createElement('div');
  alert.className = `alert alert-${type}`;
  alert.textContent = message;
  if (container === document.body) {
    container.insertBefore(alert, container.firstChild);
  } else {
    container.innerHTML = '';
    container.appendChild(alert);
  }
  setTimeout(() => alert.remove(), 5000);
}

function showLoading(btn) {
  btn.disabled = true;
  btn.dataset.originalText = btn.textContent;
  btn.textContent = 'Loading...';
}

function hideLoading(btn) {
  btn.disabled = false;
  btn.textContent = btn.dataset.originalText || 'Submit';
}

function firestoreData(snapshot) {
  if (!snapshot.exists) return null;
  const data = snapshot.data();
  if (data.created_at && typeof data.created_at.toDate === 'function') {
    data.created_at = data.created_at.toDate();
  }
  return { ...data, id: snapshot.id };
}

function slotDocumentId(courtId, date, timeSlot) {
  return [courtId, date, timeSlot].map(String).join('__');
}

function timeToMinutes(time) {
  const [hours, minutes] = String(time).split(':').map(Number);
  return hours * 60 + minutes;
}

function timeRangesOverlap(startA, endA, startB, endB) {
  return timeToMinutes(startA) < timeToMinutes(endB)
    && timeToMinutes(endA) > timeToMinutes(startB);
}

function getOverlappingBookingTimes(startTime, endTime) {
  const slots = [];
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  for (let hour = Math.floor(start / 60); hour * 60 < end; hour += 1) {
    const slotStart = hour * 60;
    if (slotStart < 6 * 60 || slotStart > 21 * 60) continue;
    const slot = `${String(hour).padStart(2, '0')}:00`;
    if (timeRangesOverlap(startTime, endTime, slot, `${String(hour + 1).padStart(2, '0')}:00`)) {
      slots.push(slot);
    }
  }
  return slots;
}

async function fetchOpenPlaySessionRefs(date) {
  const snapshot = await firebaseDb.collection('open_play_sessions')
    .where('date', '==', date)
    .get();
  return snapshot.docs.map((doc) => doc.ref);
}

async function readSessionSnapshots(transaction, sessionRefs) {
  return Promise.all(sessionRefs.map((ref) => transaction.get(ref)));
}

function findOpenPlaySessionConflict(sessionData, snapshots, excludeSessionId = null) {
  const courtIds = (Array.isArray(sessionData.court_ids) ? sessionData.court_ids : []).map(String);
  for (const snapshot of snapshots) {
    if (!snapshot.exists || snapshot.id === excludeSessionId) continue;
    const existing = snapshot.data();
    if (!['upcoming', 'active'].includes(existing.status) || existing.date !== sessionData.date) continue;
    const sharedCourtId = (existing.court_ids || []).map(String).find((id) => courtIds.includes(id));
    if (!sharedCourtId || !timeRangesOverlap(sessionData.start_time, sessionData.end_time, existing.start_time, existing.end_time)) {
      continue;
    }
    return {
      courtId: sharedCourtId,
      sessionId: snapshot.id,
      start_time: existing.start_time,
      end_time: existing.end_time
    };
  }
  return null;
}

async function findPrivateBookingConflict(transaction, sessionData, courtNames) {
  const courtIds = (Array.isArray(sessionData.court_ids) ? sessionData.court_ids : []).map(String);
  const slotRefs = courtIds.flatMap((courtId) =>
    getOverlappingBookingTimes(sessionData.start_time, sessionData.end_time)
      .map((timeSlot) => firebaseDb.collection('availability').doc(slotDocumentId(courtId, sessionData.date, timeSlot)))
  );
  const slots = await Promise.all(slotRefs.map((ref) => transaction.get(ref)));
  const occupiedSlots = slots.filter((snapshot) =>
    snapshot.exists && snapshot.data().status !== 'cancelled'
  );
  if (!occupiedSlots.length) return null;

  const claims = await Promise.all(occupiedSlots.map((snapshot) =>
    transaction.get(firebaseDb.collection('slot_claims').doc(snapshot.id))
  ));
  const bookingIds = claims.map((snapshot) =>
    snapshot.exists ? snapshot.data().booking_id : null
  );
  const bookings = await Promise.all(bookingIds.map((id) =>
    id ? transaction.get(firebaseDb.collection('bookings').doc(id)) : null
  ));
  const index = occupiedSlots.findIndex((snapshot) => snapshot.exists);
  const slot = occupiedSlots[index].data();
  const booking = bookings[index]?.exists ? bookings[index].data() : null;
  const courtId = String(slot.court_id);
  return {
    courtName: courtNames.get(courtId) || `Court ${courtId}`,
    date: slot.date,
    timeSlot: slot.time_slot,
    bookingCode: booking?.booking_code || booking?.id || bookingIds[index] || null
  };
}

function getSlotStart(date, timeSlot) {
  return new Date(`${date}T${timeSlot}:00Z`);
}

function isWithinBookingWindow(date, timeSlot, now = new Date()) {
  const slotStart = getSlotStart(date, timeSlot);
  const manilaNow = new Date(now.getTime() + PHILIPPINES_UTC_OFFSET_MS);
  return slotStart >= manilaNow
    && slotStart <= new Date(manilaNow.getTime() + 30 * 24 * 60 * 60 * 1000);
}

// Unambiguous characters: A-Z excluding I, O, L; 2-9 excluding 0, 1
const BOOKING_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOOKING_CODE_LENGTH = 7; // PK- + 7 chars = 10 total

function generateBookingCode() {
  const values = new Uint8Array(BOOKING_CODE_LENGTH);
  crypto.getRandomValues(values);
  let code = 'PK-';
  for (let i = 0; i < BOOKING_CODE_LENGTH; i++) {
    code += BOOKING_CODE_CHARS[values[i] % BOOKING_CODE_CHARS.length];
  }
  return code;
}

function generateSignupClaimToken() {
  const values = new Uint8Array(16);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(16).padStart(2, '0')).join('').toUpperCase();
}

async function fetchCourts() {
  const snapshot = await firebaseDb.collection('courts').orderBy('name').get();
  return snapshot.docs.map(firestoreData).filter((court) => court.active === true);
}

async function fetchBookingsForDate(date) {
  const snapshot = await firebaseDb.collection('availability').where('date', '==', date).get();
  return snapshot.docs.map((doc) => {
    const data = doc.data();
    return {
      court_id: data.court_id,
      date: data.date,
      time_slot: data.time_slot,
      status: data.status
    };
  }).filter((booking) => booking.status !== 'cancelled');
}

async function createBooking(bookingData) {
  const user = await ensureReservationAuth();
  const slotId = slotDocumentId(bookingData.court_id, bookingData.date, bookingData.time_slot);
  const slotRef = firebaseDb.collection('availability').doc(slotId);
  const claimRef = firebaseDb.collection('slot_claims').doc(slotId);
  const courtSnapshot = await firebaseDb.collection('courts').doc(String(bookingData.court_id)).get();
  if (!courtSnapshot.exists || courtSnapshot.data().active !== true) {
    throw new Error('This court is no longer available.');
  }
  if (!isWithinBookingWindow(bookingData.date, bookingData.time_slot)) {
    throw new Error('Choose a future court time within the next 30 days.');
  }

  const courtData = courtSnapshot.data();
  const hourlyRate = Number(courtData.rate_per_hour ?? 500);
  const totalPrice = hourlyRate; // 1 hour booking
  const sessionRefs = await fetchOpenPlaySessionRefs(bookingData.date);

  const booking = {
    ...bookingData,
    owner_uid: user.uid,
    court_id: String(bookingData.court_id),
    availability_id: slotId,
    slot_start: firebase.firestore.Timestamp.fromDate(getSlotStart(bookingData.date, bookingData.time_slot)),
    created_at: firebase.firestore.FieldValue.serverTimestamp(),
    // Price snapshot at booking time
    hourly_rate: hourlyRate,
    total_price: totalPrice
  };

  // Try to generate a unique booking code (max 5 attempts)
  let bookingCode;
  let bookingRef;
  for (let attempt = 0; attempt < 5; attempt++) {
    bookingCode = generateBookingCode();
    bookingRef = firebaseDb.collection('bookings').doc(bookingCode);
    const existing = await bookingRef.get();
    if (!existing.exists) break;
    if (attempt === 4) throw new Error('Unable to generate unique booking code. Please try again.');
  }

  try {
    await firebaseDb.runTransaction(async (transaction) => {
      const [sessionSnapshots, slotSnapshot, codeSnapshot] = await Promise.all([
        readSessionSnapshots(transaction, sessionRefs),
        transaction.get(slotRef),
        transaction.get(bookingRef)
      ]);
      const sessionConflict = findOpenPlaySessionConflict({
        court_ids: [String(bookingData.court_id)],
        date: bookingData.date,
        start_time: bookingData.time_slot,
        end_time: `${String(Number(bookingData.time_slot.slice(0, 2)) + 1).padStart(2, '0')}:00`
      }, sessionSnapshots);
      if (sessionConflict) {
        throw new Error(
          `This time conflicts with Open Play on ${courtData.name}, ${bookingData.date}, `
          + `${sessionConflict.start_time}–${sessionConflict.end_time}. Choose another time.`
        );
      }
      if (slotSnapshot.exists && slotSnapshot.data().status !== 'cancelled') {
        throw new Error('This time slot was just booked by someone else. Please choose another.');
      }
      if (codeSnapshot.exists) {
        throw new Error('Booking code collision. Please try again.');
      }
      transaction.set(bookingRef, { ...booking, booking_code: bookingCode });
      transaction.set(slotRef, {
        court_id: booking.court_id,
        date: booking.date,
        time_slot: booking.time_slot,
        status: booking.status
      });
      transaction.set(claimRef, { booking_id: bookingCode });
    });
  } catch (err) {
    if (err.code === 'already-exists' || err.code === 'aborted') {
      throw new Error('This time slot was just booked by someone else. Please choose another.');
    }
    if (err.code === 'permission-denied') {
      const currentSlot = await slotRef.get();
      if (currentSlot.exists && currentSlot.data().status !== 'cancelled') {
        throw new Error('This time slot was just booked by someone else. Please choose another.');
      }
    }
    throw err;
  }
  return { ...booking, id: bookingCode, booking_code: bookingCode };
}

async function fetchBookingByCode(bookingCode) {
  const code = bookingCode.trim().toUpperCase();
  let path = 'bookings/' + code;
  let bookingSnapshot;
  try {
    bookingSnapshot = await firebaseDb.collection('bookings').doc(code).get();
  } catch (err) {
    if (err.code !== 'permission-denied') throw err;
  }

  // If not found in bookings, check open play signups
  if (!bookingSnapshot?.exists) {
    path = 'open_play_signups/' + code;
    try {
      bookingSnapshot = await firebaseDb.collection('open_play_signups').doc(code).get();
    } catch (err) {
      if (err.code !== 'permission-denied') throw err;
      return null;
    }
  }

  if (!bookingSnapshot.exists) {
    return null;
  }
  let booking;
  try {
    booking = firestoreData(bookingSnapshot);
  } catch (err) {
    console.error('[fetchBookingByCode] Failed to read booking data at', path, ':', err);
    throw err;
  }
  if (!booking) {
    return null;
  }

  // Mark as open play if from open_play_signups
  if (path.startsWith('open_play_signups')) {
    booking.type = 'open_play';
  }

  // Fetch court name for regular bookings (non-fatal: never causes "not found")
  if (booking.court_id) {
    try {
      const courtSnapshot = await firebaseDb.collection('courts').doc(booking.court_id).get();
      if (courtSnapshot.exists) {
        booking.court_name = courtSnapshot.data().name;
      }
    } catch (courtErr) {
      console.warn('[fetchBookingByCode] Failed to fetch court name for courts/' + booking.court_id + ':', courtErr);
    }
  }

  // Fetch session details for open play signups
  if (booking.type === 'open_play' && booking.session_id) {
    try {
      const sessionSnapshot = await firebaseDb.collection('open_play_sessions').doc(booking.session_id).get();
      if (sessionSnapshot.exists) {
        booking.session = firestoreData(sessionSnapshot);
        // Also fetch court names for the session
        if (booking.session.court_ids) {
          const courts = await fetchAllCourts();
          booking.session.courts = courts.filter((c) => booking.session.court_ids.includes(c.id));
        }
      }
    } catch (sessionErr) {
      console.warn('[fetchBookingByCode] Failed to fetch session for', booking.session_id, ':', sessionErr);
    }
  }

  return booking;
}

async function fetchBookingById(id) {
  return firestoreData(await firebaseDb.collection('bookings').doc(String(id)).get());
}

async function waitForAuth() {
  if (firebaseAuth.currentUser) return firebaseAuth.currentUser;
  return new Promise((resolve) => {
    const unsubscribe = firebaseAuth.onAuthStateChanged((user) => {
      unsubscribe();
      resolve(user);
    });
  });
}

async function ensureReservationAuth() {
  return (await waitForAuth()) || (await firebaseAuth.signInAnonymously()).user;
}

async function checkAdmin() {
  const user = await waitForAuth();
  if (!user) return false;
  const token = await user.getIdTokenResult();
  return token.claims.staff === true;
}

function requireAdmin() {
  return checkAdmin().then((isAdmin) => {
    if (!isAdmin) {
      window.location.href = 'admin-login.html';
      return false;
    }
    return true;
  });
}

function bookingMessageParent(booking) {
  const isOpenPlay = typeof booking === 'object' && booking?.type === 'open_play';
  const bookingCode = typeof booking === 'object'
    ? String(booking.id)
    : String(booking);
  const collection = isOpenPlay ? 'open_play_signups' : 'bookings';
  return firebaseDb.collection(collection).doc(bookingCode);
}

async function sendMessage(booking, senderRole, senderName, text, attachment = null) {
  const user = await waitForAuth();
  if (!user) throw new Error('Sign in to send a message.');
  const bookingCode = typeof booking === 'object'
    ? String(booking.id)
    : String(booking);
  const messageRef = bookingMessageParent(booking).collection('messages').doc();
  const message = {
    booking_id: bookingCode,
    senderRole,
    senderUid: user.uid,
    sender_type: senderRole === 'admin' ? 'admin' : 'guest',
    sender_name: senderName,
    text,
    image_url: null,
    created_at: firebase.firestore.FieldValue.serverTimestamp()
  };
  if (attachment) {
    message.attachment_base64 = attachment.base64 || null;
    message.attachment_contentType = attachment.contentType || null;
    message.attachment_name = attachment.name || null;
    message.attachment_size = attachment.size || null;
    message.attachment_refNumber = attachment.refNumber || null;
  }
  await messageRef.set(message);
  return { ...message, id: messageRef.id, created_at: new Date() };
}

async function uploadPaymentProof(file, bookingId, messageId, refNumber) {
  const isAllowedType = file.type.startsWith('image/');
  if (!isAllowedType) {
    throw new Error('Payment proof must be an image (JPEG or PNG).');
  }
  if (file.size >= 5 * 1024 * 1024) {
    throw new Error('Image must be smaller than 5 MB (will be compressed).');
  }
  const base64 = await resizeImageToBase64(file);
  const collection = await getBookingCollection(bookingId);
  await firebaseDb.collection(collection).doc(bookingId).collection('paymentProofs').doc(messageId).set({
    base64,
    contentType: file.type,
    name: file.name,
    size: file.size,
    refNumber: refNumber || null,
    uploadedBy: (await waitForAuth())?.uid || null,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  return { base64, contentType: file.type, name: file.name, size: file.size, refNumber: refNumber || null };
}

async function getBookingCollection(bookingId) {
  const bookingRef = firebaseDb.collection('bookings').doc(bookingId);
  const snapshot = await bookingRef.get();
  if (snapshot.exists) return 'bookings';
  const signupRef = firebaseDb.collection('open_play_signups').doc(bookingId);
  const signupSnap = await signupRef.get();
  if (signupSnap.exists) return 'open_play_signups';
  throw new Error('Reservation not found.');
}

function resizeImageToBase64(file, maxWidth = 800, quality = 0.6) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round(height * maxWidth / width);
          width = maxWidth;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const base64 = canvas.toDataURL('image/jpeg', quality);
        resolve(base64);
      };
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.src = event.target.result;
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

async function markBookingPaid(bookingId) {
  const bookingRef = firebaseDb.collection('bookings').doc(String(bookingId));
  await firebaseDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookingRef);
    if (!snapshot.exists) throw new Error('Reservation not found.');
    if (snapshot.data().status !== 'awaiting_payment') {
      throw new Error('This reservation is no longer awaiting payment.');
    }
    transaction.update(bookingRef, { status: 'pending_confirmation' });
  });
}

function subscribeToMessages(booking, onMessages, onError) {
  return bookingMessageParent(booking)
    .collection('messages').orderBy('created_at')
    .onSnapshot(
      (snapshot) => onMessages(snapshot.docs.map(firestoreData)),
      onError
    );
}

const PAYMENT_AMOUNT = 500;

async function fetchAllCourts() {
  const snapshot = await firebaseDb.collection('courts').orderBy('name').get();
  return snapshot.docs.map(firestoreData);
}

async function createCourt(name, ratePerHour = 500, openTime = '16:00', closeTime = '02:00') {
  const ref = firebaseDb.collection('courts').doc();
  const court = {
    name,
    active: true,
    rate_per_hour: Number(ratePerHour),
    open_time: openTime,
    close_time: closeTime,
    created_at: firebase.firestore.FieldValue.serverTimestamp()
  };
  await ref.set(court);
  return { ...court, id: ref.id };
}

async function updateCourt(id, updates) {
  const ref = firebaseDb.collection('courts').doc(String(id));
  const courtUpdates = {
    ...updates,
    updated_at: firebase.firestore.FieldValue.serverTimestamp()
  };
  if (updates.rate_per_hour !== undefined) {
    courtUpdates.rate_per_hour = Number(updates.rate_per_hour);
  }
  await ref.update(courtUpdates);
  return firestoreData(await ref.get());
}

async function deleteCourt(id) {
  const ref = firebaseDb.collection('courts').doc(String(id));
  await ref.delete();
}

// Generate hourly slots between open_time and close_time (supports overnight)
function getAvailableSlots(openTime, closeTime) {
  const slots = [];
  const [openHour] = openTime.split(':').map(Number);
  const [closeHour] = closeTime.split(':').map(Number);
  let h = openHour;
  while (true) {
    slots.push(`${String(h).padStart(2, '0')}:00`);
    if (h === closeHour) break;
    h = (h + 1) % 24;
  }
  return slots;
}

async function updateBookingStatusByAdmin(bookingId, newStatus) {
  const bookingRef = firebaseDb.collection('bookings').doc(String(bookingId));
  await firebaseDb.runTransaction(async (transaction) => {
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists) throw new Error('Reservation not found.');
    const booking = bookingSnapshot.data();
    if (booking.status === 'cancelled') throw new Error('Cancelled reservations cannot be changed.');

    transaction.update(bookingRef, { status: newStatus });
    transaction.update(
      firebaseDb.collection('availability').doc(slotDocumentId(booking.court_id, booking.date, booking.time_slot)),
      { status: newStatus }
    );
  });
  return fetchBookingById(bookingId);
}

async function updateBookingPaymentStatus(bookingId, updates) {
  const bookingRef = firebaseDb.collection('bookings').doc(String(bookingId));
  await firebaseDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookingRef);
    if (!snapshot.exists) throw new Error('Reservation not found.');
    const booking = snapshot.data();
    if (booking.status === 'cancelled') throw new Error('Cancelled reservations cannot be changed.');
    transaction.update(bookingRef, {
      ...updates,
      updated_at: firebase.firestore.FieldValue.serverTimestamp()
    });
  });
  return fetchBookingById(bookingId);
}

async function cancelBooking(bookingId, adminUid, reason = '') {
  const bookingRef = firebaseDb.collection('bookings').doc(String(bookingId));
  await firebaseDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookingRef);
    if (!snapshot.exists) throw new Error('Reservation not found.');
    const booking = snapshot.data();
    if (booking.status === 'cancelled') throw new Error('Reservation is already cancelled.');

    const slotId = slotDocumentId(booking.court_id, booking.date, booking.time_slot);
    const slotRef = firebaseDb.collection('availability').doc(slotId);

    transaction.update(bookingRef, {
      status: 'cancelled',
      cancelledAt: firebase.firestore.FieldValue.serverTimestamp(),
      cancelledBy: adminUid,
      cancelReason: reason.trim(),
      updated_at: firebase.firestore.FieldValue.serverTimestamp()
    });
    transaction.update(slotRef, { status: 'cancelled' });
  });
  return fetchBookingById(bookingId);
}

async function fetchAllBookings(filters = {}) {
  const [snapshot, courts] = await Promise.all([
    firebaseDb.collection('bookings').orderBy('created_at', 'desc').get(),
    fetchAllCourts()
  ]);
  const courtNames = new Map(courts.map((court) => [String(court.id), court.name]));
  const search = filters.bookingCode ? filters.bookingCode.toLowerCase() : '';
  return snapshot.docs.map(firestoreData)
    .filter((booking) => (!filters.status || filters.status === 'all' || booking.status === filters.status)
      && (!search || booking.id.toLowerCase().includes(search)))
    .map((booking) => ({ ...booking, courts: { name: courtNames.get(String(booking.court_id)) || 'Unknown court' } }));
}

initFirebase();

// ============ OPEN PLAY SESSIONS ============

async function fetchOpenPlaySessions(date = null) {
  let query = firebaseDb.collection('open_play_sessions').where('status', 'in', ['upcoming', 'active']).orderBy('date').orderBy('start_time');
  if (date) {
    query = query.where('date', '==', date);
  }
  const snapshot = await query.get();
  return snapshot.docs.map(firestoreData);
}

async function fetchOpenPlaySessionById(sessionId) {
  const snapshot = await firebaseDb.collection('open_play_sessions').doc(sessionId).get();
  return firestoreData(snapshot);
}

async function createOpenPlaySession(sessionData) {
  const session = {
    court_ids: (Array.isArray(sessionData.court_ids) ? sessionData.court_ids : [sessionData.court_ids]).map(String),
    date: String(sessionData.date),
    start_time: String(sessionData.start_time),
    end_time: String(sessionData.end_time),
    max_players: Number(sessionData.max_players),
    fee_per_person: Number(sessionData.fee_per_person),
    note: (sessionData.note || '').trim(),
    status: 'upcoming',
    signup_count: 0,
    created_at: firebase.firestore.FieldValue.serverTimestamp()
  };

  const [sessionRefs, courts] = await Promise.all([
    fetchOpenPlaySessionRefs(session.date),
    fetchAllCourts()
  ]);
  const courtNames = new Map(courts.map((court) => [String(court.id), court.name]));
  if (!session.court_ids.every((id) => courtNames.has(id))) {
    throw new Error('A selected court is no longer active. Choose an active court and try again.');
  }

  const ref = firebaseDb.collection('open_play_sessions').doc();
  await firebaseDb.runTransaction(async (transaction) => {
    const sessionSnapshots = await readSessionSnapshots(transaction, sessionRefs);
    const sessionConflict = findOpenPlaySessionConflict(session, sessionSnapshots);
    if (sessionConflict) {
      const courtName = courtNames.get(sessionConflict.courtId) || `Court ${sessionConflict.courtId}`;
      throw new Error(
        `Time conflict with Open Play on ${courtName}, ${session.date}, `
        + `${sessionConflict.start_time}–${sessionConflict.end_time}.`
      );
    }

    const bookingConflict = await findPrivateBookingConflict(transaction, session, courtNames);
    if (bookingConflict) {
      const bookingLabel = bookingConflict.bookingCode
        ? `reservation ${bookingConflict.bookingCode}`
        : 'an existing reservation';
      throw new Error(
        `Time conflict with ${bookingLabel} on ${bookingConflict.courtName}, `
        + `${bookingConflict.date} at ${bookingConflict.timeSlot}.`
      );
    }

    transaction.set(ref, session);
  });
  return { ...session, id: ref.id };
}

async function updateOpenPlaySession(sessionId, updates) {
  const ref = firebaseDb.collection('open_play_sessions').doc(sessionId);
  const currentSnapshot = await ref.get();
  if (!currentSnapshot.exists) throw new Error('Open play session not found.');
  const nextUpdates = { ...updates };
  if (nextUpdates.max_players !== undefined) nextUpdates.max_players = Number(nextUpdates.max_players);
  if (nextUpdates.fee_per_person !== undefined) nextUpdates.fee_per_person = Number(nextUpdates.fee_per_person);
  if (nextUpdates.court_ids !== undefined) {
    nextUpdates.court_ids = (Array.isArray(nextUpdates.court_ids) ? nextUpdates.court_ids : [nextUpdates.court_ids]).map(String);
  }
  if (nextUpdates.note !== undefined) {
    nextUpdates.note = String(nextUpdates.note || '').trim();
  }
  const initialSession = { ...currentSnapshot.data(), ...nextUpdates };
  const [sessionRefs, courts] = await Promise.all([
    fetchOpenPlaySessionRefs(initialSession.date),
    fetchAllCourts()
  ]);
  if (!sessionRefs.some((sessionRef) => sessionRef.path === ref.path)) sessionRefs.push(ref);
  const courtNames = new Map(courts.map((court) => [String(court.id), court.name]));
  if (!initialSession.court_ids.every((id) => courtNames.has(String(id)))) {
    throw new Error('A selected court is no longer active. Choose an active court and try again.');
  }

  await firebaseDb.runTransaction(async (transaction) => {
    const [current, ...otherSessions] = await Promise.all([
      transaction.get(ref),
      ...sessionRefs.filter((sessionRef) => sessionRef.path !== ref.path).map((sessionRef) => transaction.get(sessionRef))
    ]);
    if (!current.exists) throw new Error('Open play session not found.');
    const session = { ...current.data(), ...nextUpdates };
    const sessionConflict = findOpenPlaySessionConflict(
      session,
      otherSessions,
      sessionId
    );
    if (sessionConflict) {
      const courtName = courtNames.get(sessionConflict.courtId) || `Court ${sessionConflict.courtId}`;
      throw new Error(
        `Time conflict with Open Play on ${courtName}, ${session.date}, `
        + `${sessionConflict.start_time}–${sessionConflict.end_time}.`
      );
    }

    const bookingConflict = await findPrivateBookingConflict(transaction, session, courtNames);
    if (bookingConflict) {
      const bookingLabel = bookingConflict.bookingCode
        ? `reservation ${bookingConflict.bookingCode}`
        : 'an existing reservation';
      throw new Error(
        `Time conflict with ${bookingLabel} on ${bookingConflict.courtName}, `
        + `${bookingConflict.date} at ${bookingConflict.timeSlot}.`
      );
    }

    transaction.update(ref, {
      ...nextUpdates,
      updated_at: firebase.firestore.FieldValue.serverTimestamp()
    });
  });
  return firestoreData(await ref.get());
}

async function cancelOpenPlaySession(sessionId) {
  const ref = firebaseDb.collection('open_play_sessions').doc(sessionId);
  await ref.update({ status: 'cancelled', updated_at: firebase.firestore.FieldValue.serverTimestamp(), signup_count: 0 });

  // Cancel all signups for this session
  const signupsSnapshot = await firebaseDb.collection('open_play_signups')
    .where('session_id', '==', sessionId)
    .where('status', 'in', ['awaiting_payment', 'awaiting_cash_payment', 'confirmed'])
    .get();

  const batch = firebaseDb.batch();
  signupsSnapshot.docs.forEach((doc) => {
    batch.update(doc.ref, { status: 'cancelled' });
  });
  await batch.commit();

  return { success: true };
}

async function joinOpenPlaySession(sessionId, guestData) {
  const user = await ensureReservationAuth();
  const sessionRef = firebaseDb.collection('open_play_sessions').doc(sessionId);

  const result = await firebaseDb.runTransaction(async (transaction) => {
    const sessionSnap = await transaction.get(sessionRef);
    if (!sessionSnap.exists) throw new Error('Open play session not found.');
    const sessionData = sessionSnap.data();
    if (sessionData.status !== 'upcoming') throw new Error('This session is no longer available.');
    if (sessionData.signup_count >= sessionData.max_players) {
      throw new Error('This session is full.');
    }

    let bookingCode;
    let signupRef;
    for (let attempt = 0; attempt < 5; attempt++) {
      bookingCode = generateBookingCode();
      signupRef = firebaseDb.collection('open_play_signups').doc(bookingCode);
      const existing = await transaction.get(signupRef);
      if (!existing.exists) break;
      if (attempt === 4) throw new Error('Unable to generate unique code. Please try again.');
    }

    const signupClaimToken = generateSignupClaimToken();
    const signupClaimRef = sessionRef.collection('signup_claims').doc(signupClaimToken);

    const status = guestData.payment_method === 'cash' ? 'awaiting_cash_payment' : 'awaiting_payment';
    const signup = {
      session_id: sessionId,
      booking_code: bookingCode,
      owner_uid: user.uid,
      signup_claim_token: signupClaimToken,
      guest_name: guestData.guest_name,
      guest_phone: guestData.guest_phone,
      payment_method: guestData.payment_method,
      status,
      fee_per_person: sessionData.fee_per_person,
      created_at: firebase.firestore.FieldValue.serverTimestamp()
    };

    transaction.set(signupRef, signup);
    transaction.set(signupClaimRef, {
      booking_code: bookingCode,
      created_at: firebase.firestore.FieldValue.serverTimestamp()
    });
    transaction.update(sessionRef, {
      signup_count: sessionData.signup_count + 1,
      signup_claim_token: signupClaimToken,
      updated_at: firebase.firestore.FieldValue.serverTimestamp()
    });
    return { ...signup, id: bookingCode, booking_code: bookingCode };
  });

  return result;
}

async function fetchOpenPlaySignupsForSession(sessionId) {
  const snapshot = await firebaseDb.collection('open_play_signups')
    .where('session_id', '==', sessionId)
    .orderBy('created_at', 'desc')
    .limit(100)
    .get();
  return snapshot.docs.map(firestoreData);
}

async function fetchOpenPlaySignupByCode(bookingCode) {
  const code = bookingCode.trim().toUpperCase();
  const snapshot = await firebaseDb.collection('open_play_signups').doc(code).get();
  if (!snapshot.exists) return null;
  const data = firestoreData(snapshot);

  // Fetch session details
  if (data.session_id) {
    const session = await fetchOpenPlaySessionById(data.session_id);
    if (session) {
      data.session = session;
    }
  }
  return data;
}

async function updateOpenPlaySignupStatus(bookingCode, newStatus) {
  const ref = firebaseDb.collection('open_play_signups').doc(bookingCode);
  await ref.update({ status: newStatus });
  return firestoreData(await ref.get());
}

async function updateOpenPlaySignupPaymentStatus(bookingCode, updates) {
  const ref = firebaseDb.collection('open_play_signups').doc(bookingCode);
  await ref.update({
    ...updates,
    updated_at: firebase.firestore.FieldValue.serverTimestamp()
  });
  return firestoreData(await ref.get());
}

async function removeOpenPlaySignup(bookingCode) {
  const ref = firebaseDb.collection('open_play_signups').doc(bookingCode);
  await firebaseDb.runTransaction(async (transaction) => {
    const signupSnapshot = await transaction.get(ref);
    if (!signupSnapshot.exists || signupSnapshot.data().status === 'cancelled') return;

    const signup = signupSnapshot.data();
    const sessionRef = firebaseDb.collection('open_play_sessions').doc(signup.session_id);
    const sessionSnapshot = await transaction.get(sessionRef);
    transaction.update(ref, { status: 'cancelled' });
    if (sessionSnapshot.exists) {
      const session = sessionSnapshot.data();
      transaction.update(sessionRef, {
        signup_count: Math.max(0, session.signup_count - 1),
        updated_at: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
  });
  return { success: true };
}

async function cancelOpenPlaySignup(bookingCode, adminUid, reason = '') {
  const ref = firebaseDb.collection('open_play_signups').doc(bookingCode);
  await firebaseDb.runTransaction(async (transaction) => {
    const signupSnapshot = await transaction.get(ref);
    if (!signupSnapshot.exists) throw new Error('Reservation not found.');
    const signup = signupSnapshot.data();
    if (signup.status === 'cancelled') throw new Error('Reservation is already cancelled.');

    const sessionRef = firebaseDb.collection('open_play_sessions').doc(signup.session_id);
    const sessionSnapshot = await transaction.get(sessionRef);
    transaction.update(ref, {
      status: 'cancelled',
      cancelledAt: firebase.firestore.FieldValue.serverTimestamp(),
      cancelledBy: adminUid,
      cancelReason: reason.trim(),
      updated_at: firebase.firestore.FieldValue.serverTimestamp()
    });
    if (sessionSnapshot.exists) {
      const session = sessionSnapshot.data();
      transaction.update(sessionRef, {
        signup_count: Math.max(0, session.signup_count - 1),
        updated_at: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
  });
  return fetchOpenPlaySignupByCode(bookingCode);
}

async function fetchAllOpenPlaySessions() {
  const snapshot = await firebaseDb.collection('open_play_sessions')
    .orderBy('created_at', 'desc')
    .get();
  return snapshot.docs.map(firestoreData);
}

async function fetchAllOpenPlaySignups() {
  const [signupsSnapshot, sessionsSnapshot, courts] = await Promise.all([
    firebaseDb.collection('open_play_signups').orderBy('created_at', 'desc').limit(100).get(),
    firebaseDb.collection('open_play_sessions').get(),
    fetchAllCourts()
  ]);
  const sessions = new Map(sessionsSnapshot.docs.map(doc => [doc.id, firestoreData(doc)]));
  const courtNames = new Map(courts.map((court) => [String(court.id), court.name]));
  return signupsSnapshot.docs.map(firestoreData).map((signup) => {
    const session = sessions.get(signup.session_id);
    const courtName = session?.court_ids?.[0] ? courtNames.get(String(session.court_ids[0])) : 'Unknown court';
    return {
      ...signup,
      type: 'open_play',
      session: session,
      court_name: courtName,
      time_slot: session ? `${session.start_time}–${session.end_time}` : '—',
      date: session?.date || '',
      total_price: signup.fee_per_person,
      hourly_rate: signup.fee_per_person,
      court_id: session?.court_ids?.[0] || 'open-play'
    };
  });
}
