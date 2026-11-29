// Diagnostic script to reproduce the payment proof upload failure
import { initializeApp } from '@firebase/app';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getMetadata } from '@firebase/storage';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc } from '@firebase/firestore';
import { getAuth, connectAuthEmulator, signInAnonymously } from '@firebase/auth';

const config = {
  apiKey: 'demo-api-key',
  authDomain: 'demo-pickleball.firebase.com',
  projectId: 'demo-pickleball',
  storageBucket: 'demo-pickleball.appspot.com',
  messagingSenderId: '123456789',
  appId: '1:123456789:web:demo'
};

async function runTest() {
  console.log('Initializing Firebase app...');
  const app = initializeApp(config);

  const storage = getStorage(app);
  connectStorageEmulator(storage, '127.0.0.1', 9199);

  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);

  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099');

  // Sign in anonymously so we have an auth token
  console.log('\n--- Signing in anonymously ---');
  await signInAnonymously(auth);
  const user = auth.currentUser;
  console.log('Current user UID:', user?.uid);
  console.log('Current user is null:', user == null);

  // Test booking code that exists in Firestore
  const bookingCode = 'PK-TEST123';
  const fileName = 'test-' + Date.now() + '.jpg';
  const objectPath = `payment-proofs/${bookingCode}/${fileName}`;

  // First, verify the booking document exists
  console.log('\n--- Checking booking document exists ---');
  const bookingRef = doc(db, 'bookings', bookingCode);
  const bookingSnap = await getDoc(bookingRef);
  console.log('Booking exists:', bookingSnap.exists());
  if (bookingSnap.exists()) {
    console.log('Booking data:', bookingSnap.data());
  } else {
    console.log('Booking does not exist! Creating test booking...');
    // Use admin SDK to bypass rules for seeding
    const adminApp = initializeApp(config, 'admin-seed');
    const { getFirestore: getAdminFirestore } = await import('firebase-admin/firestore');
    const { initializeApp: initAdmin, cert } = await import('firebase-admin/app');
    const adminDb = getAdminFirestore(initAdminApp({
      credential: cert({ projectId: 'demo-pickleball', clientEmail: 'demo@pickleball.iam.gserviceaccount.com', privateKey: '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----' })
    }));
    await adminDb.doc('bookings').doc(bookingCode).set({
      booking_code: bookingCode,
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
    console.log('Test booking created via admin SDK.');
  }

  // Create a test image file (1KB JPEG)
  const jpegHeader = new Uint8Array([
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00
  ]);
  const padding = new Uint8Array(1000).fill(0x00);
  const fileData = new Uint8Array(jpegHeader.length + padding.length);
  fileData.set(jpegHeader);
  fileData.set(padding, jpegHeader.length);
  const fileBlob = new Blob([fileData], { type: 'image/jpeg' });

  console.log('\n--- Testing upload (unauthenticated) ---');
  console.log('Upload path:', objectPath);
  console.log('File size:', fileBlob.size, 'bytes');
  console.log('Content type:', fileBlob.type);
  console.log('Auth UID:', user?.uid || 'null');

  try {
    const storageRef = ref(storage, objectPath);
    const snapshot = await uploadBytes(storageRef, fileBlob, { contentType: 'image/jpeg' });
    console.log('✅ UPLOAD SUCCESS!');
    console.log('Full path:', snapshot.ref.fullPath);
    console.log('Size:', snapshot.metadata.size);
    console.log('Content type:', snapshot.metadata.contentType);
  } catch (err) {
    console.log('❌ UPLOAD FAILED:', err.message);
    console.log('Error code:', err.code);
    console.log('Full error:', err);
  }
}

runTest().catch(console.error);