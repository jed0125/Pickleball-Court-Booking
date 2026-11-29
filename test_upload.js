// Test upload to Storage emulator using Firebase JS SDK
import { initializeApp } from '@firebase/app';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getMetadata } from '@firebase/storage';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc } from '@firebase/firestore';
import { getAuth, connectAuthEmulator, signInAnonymously } from '@firebase/auth';

// Config matching emulator
const config = {
  apiKey: 'demo-api-key',
  authDomain: 'demo-pickleball.firebaseapp.com',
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
  
  // Sign in anonymously so we have an auth token (optional but closer to real app)
  await signInAnonymously(auth);
  
  // Test booking code that exists in Firestore (from debug log: PK-TEST123)
  const bookingCode = 'PK-TEST123';
  const fileName = 'test-' + Date.now() + '.jpg';
  const objectPath = `payment-proofs/${bookingCode}/${fileName}`;
  
  // First, verify the booking document exists
  console.log('\n--- Checking booking document exists ---');
  const bookingRef = doc(db, 'bookings', bookingCode);
  const bookingSnap = await getDoc(bookingRef);
  if (!bookingSnap.exists()) {
    console.log('Booking does not exist! Creating test booking...');
    await setDoc(bookingRef, {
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
    console.log('Test booking created.');
  } else {
    console.log('Booking exists:', bookingSnap.data());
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
  
  try {
    const storageRef = ref(storage, objectPath);
    const snapshot = await uploadBytes(storageRef, fileBlob, { contentType: 'image/jpeg' });
    console.log('✅ UPLOAD SUCCESS!');
    console.log('Full path:', snapshot.ref.fullPath);
    console.log('Size:', snapshot.metadata.size);
    console.log('Content type:', snapshot.metadata.contentType);
    
    // Verify we can read metadata (should fail for unauthenticated)
    console.log('\n--- Testing metadata read (unauthenticated) ---');
    const meta = await getMetadata(storageRef);
    console.log('Metadata read succeeded (unexpected):', meta);
  } catch (err) {
    console.log('❌ UPLOAD FAILED:', err.message);
    console.log('Error code:', err.code);
  }
  
  // Test oversized file rejection
  console.log('\n--- Testing oversized file rejection ---');
  const largeFile = new Blob([new Uint8Array(6 * 1024 * 1024)], { type: 'image/jpeg' });
  const largePath = `payment-proofs/${bookingCode}/large-${Date.now()}.jpg`;
  try {
    const largeRef = ref(storage, largePath);
    await uploadBytes(largeRef, largeFile, { contentType: 'image/jpeg' });
    console.log('❌ Large file upload succeeded (should have failed)');
  } catch (err) {
    console.log('✅ Large file correctly rejected:', err.message);
  }
  
  // Test non-image file rejection
  console.log('\n--- Testing non-image file rejection ---');
  const textFile = new Blob(['not an image'], { type: 'text/plain' });
  const textPath = `payment-proofs/${bookingCode}/text-${Date.now()}.txt`;
  try {
    const textRef = ref(storage, textPath);
    await uploadBytes(textRef, textFile, { contentType: 'text/plain' });
    console.log('❌ Text file upload succeeded (should have failed)');
  } catch (err) {
    console.log('✅ Text file correctly rejected:', err.message);
  }
  
  // Test upload to non-existent booking code
  console.log('\n--- Testing upload to non-existent booking ---');
  const fakePath = `payment-proofs/PK-FAKECODE/${Date.now()}.jpg`;
  try {
    const fakeRef = ref(storage, fakePath);
    await uploadBytes(fakeRef, fileBlob, { contentType: 'image/jpeg' });
    console.log('❌ Fake booking upload succeeded (should have failed)');
  } catch (err) {
    console.log('✅ Fake booking correctly rejected:', err.message);
  }
  
  console.log('\n--- All tests complete ---');
}

runTest().catch(console.error);