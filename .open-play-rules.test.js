const fs = require('fs');
const { randomBytes } = require('crypto');
const bookingCodeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} = require('@firebase/rules-unit-testing');
const {
  doc,
  collection,
  setDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  updateDoc
} = require('firebase/firestore');

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-pickleball',
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules: fs.readFileSync('firestore.rules', 'utf8')
    }
  });

  try {
    const runId = Date.now().toString(36);
    const adminUid = `open-play-admin-${runId}`;
    const courtId = `rules-test-court-${runId}`;
    const sessionId = `rules-test-session-${runId}`;
    const unclaimedSessionId = `rules-unclaimed-session-${runId}`;
    const admin = env.authenticatedContext(adminUid, { staff: true }).firestore();
    const guestUid = `open-play-guest-${runId}`;
    const guest = env.authenticatedContext(guestUid).firestore();

    await assertSucceeds(setDoc(doc(admin, `courts/${courtId}`), {
      active: true,
      name: 'North Court',
      rate_per_hour: 500,
      created_at: serverTimestamp()
    }));

    const sessionRef = doc(admin, `open_play_sessions/${sessionId}`);
    const createSession = (maxPlayers) => ({
      court_ids: [courtId],
      date: '2099-01-01',
      end_time: '23:00',
      max_players: maxPlayers,
      note: 'enjoy have fun',
      start_time: '20:00',
      status: 'upcoming',
      fee_per_person: 100,
      signup_count: 0,
      created_at: serverTimestamp()
    });
    await assertSucceeds(setDoc(sessionRef, createSession(1)));
    console.log('PASS admin creates court and open play session');

    const guestSessionRef = doc(guest, `open_play_sessions/${sessionId}`);
    const code = `PK-${Array.from(randomBytes(8), (byte) => bookingCodeAlphabet[byte % bookingCodeAlphabet.length]).join('')}`;
    const token = randomBytes(16).toString('hex').toUpperCase();
    const signupRef = doc(guest, 'open_play_signups', code);
    const claimRef = doc(guest, `open_play_sessions/${sessionId}/signup_claims/${token}`);

    await assertSucceeds(runTransaction(guest, async (transaction) => {
      const current = await transaction.get(guestSessionRef);
      await transaction.get(signupRef);
      transaction.set(signupRef, {
        booking_code: code,
        owner_uid: guestUid,
        created_at: serverTimestamp(),
        guest_name: 'Guest One',
        guest_phone: '+63 912 345 6789',
        payment_method: 'cash',
        session_id: sessionId,
        status: 'awaiting_cash_payment',
        fee_per_person: 100,
        signup_claim_token: token
      });
      transaction.set(claimRef, {
        booking_code: code,
        created_at: serverTimestamp()
      });
      transaction.update(guestSessionRef, {
        signup_count: current.data().signup_count + 1,
        signup_claim_token: token,
        updated_at: serverTimestamp()
      });
    }));
    console.log('PASS guest signup, private claim, and capacity counter are atomic');

    const signup = await assertSucceeds(getDoc(signupRef));
    if (!signup.exists() || signup.data().guest_name !== 'Guest One') {
      throw new Error('Guest code lookup did not return the guest signup.');
    }
    await assertFails(getDocs(query(
      collection(guest, 'open_play_signups'),
      where('session_id', '==', sessionId),
      orderBy('created_at', 'desc'),
      limit(100)
    )));
    console.log('PASS guest can get signup by code but cannot list signups');

    const adminQuery = query(
      collection(admin, 'open_play_signups'),
      where('session_id', '==', sessionId),
      orderBy('created_at', 'desc'),
      limit(100)
    );
    const adminSignups = await assertSucceeds(getDocs(adminQuery));
    if (adminSignups.size !== 1 || adminSignups.docs[0].data().guest_phone !== '+63 912 345 6789') {
      throw new Error('Admin query did not return the signup details.');
    }
    await assertFails(updateDoc(doc(guest, 'open_play_signups', code), { status: 'confirmed' }));
    await assertFails(getDocs(query(
      collection(admin, 'open_play_signups'),
      where('session_id', '==', sessionId),
      orderBy('created_at', 'desc')
    )));
    await assertSucceeds(updateDoc(doc(admin, 'open_play_signups', code), { status: 'confirmed' }));
    console.log('PASS admin filtered list and mark-paid update');

    await assertFails(updateDoc(doc(guest, `open_play_sessions/${sessionId}`), {
      signup_count: 2,
      signup_claim_token: 'FFEEDDCCBBAA99887766554433221100',
      updated_at: serverTimestamp()
    }));
    console.log('PASS full capacity cannot be exceeded');

    await assertSucceeds(runTransaction(admin, async (transaction) => {
      const currentSession = await transaction.get(sessionRef);
      const signupDoc = doc(admin, 'open_play_signups', code);
      await transaction.get(signupDoc);
      transaction.update(signupDoc, { status: 'cancelled' });
      transaction.update(sessionRef, {
        signup_count: Math.max(0, currentSession.data().signup_count - 1),
        updated_at: serverTimestamp()
      });
    }));
    const removed = await getDoc(doc(admin, 'open_play_signups', code));
    if (removed.data().status !== 'cancelled') {
      throw new Error('Admin remove did not cancel signup.');
    }
    if ((await getDoc(sessionRef)).data().signup_count !== 0) {
      throw new Error('Admin remove did not decrement the session signup count.');
    }
    console.log('PASS admin remove updates signup and frees a spot');

    const unclaimedSessionRef = doc(admin, `open_play_sessions/${unclaimedSessionId}`);
    await assertSucceeds(setDoc(unclaimedSessionRef, createSession(16)));
    await assertFails(updateDoc(doc(guest, `open_play_sessions/${unclaimedSessionId}`), {
      signup_count: 1,
      signup_claim_token: 'FFEEDDCCBBAA99887766554433221100',
      updated_at: serverTimestamp()
    }));
    console.log('PASS guest cannot inflate the public counter without a valid signup');
  } finally {
    await env.cleanup();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
