import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const email = process.argv[2];
if (!email) {
  console.error('Usage: node make-staff.mjs <email>');
  process.exit(1);
}

const keyPath = join(__dirname, 'serviceAccountKey.json');
let serviceAccount;
try {
  serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
} catch (err) {
  console.error(`Error: Could not read service account key from ${keyPath}`);
  console.error('Make sure serviceAccountKey.json exists in the project root.');
  process.exit(1);
}

delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_STORAGE_EMULATOR_HOST;

try {
  initializeApp({ credential: cert(serviceAccount), projectId: 'pickleball-demo-jed' });
} catch (err) {
  console.error('Error initializing Firebase Admin SDK:', err.message);
  process.exit(1);
}

const auth = getAuth();

try {
  const userRecord = await auth.getUserByEmail(email);
  const existingClaims = userRecord.customClaims || {};
  const newClaims = { ...existingClaims, staff: true };
  await auth.setCustomUserClaims(userRecord.uid, newClaims);
  console.log(`Done. staff = true for ${email}`);
} catch (err) {
  if (err.code === 'auth/user-not-found') {
    console.error(`Error: No user found with email ${email}`);
  } else {
    console.error('Error setting custom claim:', err.message);
  }
  process.exit(1);
}