import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const email = process.argv[2];
const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-pickleball';

if (!email || !emulatorHost || !/^(localhost|127\.0\.0\.1):\d+$/.test(emulatorHost) || !/^demo-/.test(projectId)) {
  throw new Error('Usage: FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 node make-admin.mjs <email>');
}

console.log(`Project ID: ${projectId}`);
console.log(`Emulator host: ${emulatorHost}`);

const app = initializeApp({ projectId });
let exitCode = 0;
try {
  const auth = getAuth(app);
  const user = await auth.getUserByEmail(email);
  await auth.setCustomUserClaims(user.uid, { ...user.customClaims, staff: true });
  console.log(`Staff access granted. UID: ${user.uid}, Claims: { staff: true }`);
} catch (err) {
  exitCode = 1;
  if (err.code === 'auth/user-not-found') {
    console.error(`Error: User not found in the Auth emulator. Email: ${email}`);
    try {
      const auth = getAuth(app);
      const list = await auth.listUsers();
      const emails = list.users.map(u => u.email).filter(Boolean).sort().join(', ');
      console.error(`Existing emails: ${emails || '(none)'}`);
    } catch (listErr) {
      console.error(`Could not list users: ${listErr.message}`);
    }
  } else {
    console.error(`Error: ${err.message}`);
  }
} finally {
  await deleteApp(app);
  if (exitCode === 1) process.exit(1);
}
