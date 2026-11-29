const fs = require('node:fs');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, serverTimestamp } = require('firebase/firestore');

const SIMPLE_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isAdmin() {
      return request.auth != null && request.auth.token.get('staff', false) == true;
    }
    function ownsReservation(reservation) {
      return request.auth != null && reservation.get('owner_uid', '') == request.auth.uid;
    }
    function validChatMessage(parent, bookingId) {
      let message = request.resource.data;
      let attachmentPath = message.get('attachment_path', null);
      let hasAttachment = attachmentPath is string && attachmentPath.size() > 0;
      return request.auth != null
        && exists(parent)
        && message.keys().hasAll(['booking_id', 'text'])
        && message.keys().hasOnly(['booking_id', 'text', 'attachment_path'])
        && message.booking_id == bookingId
        && message.text is string
        && ownsReservation(get(parent).data);
    }
    match /bookings/{bookingId} {
      allow create, update: if false;
      match /messages/{messageId} {
        allow create: if validChatMessage(/databases/$(database)/documents/bookings/$(bookingId), bookingId);
      }
    }
  }
}`;

async function main() {
  const env = await initializeTestEnvironment({
    projectId: 'demo-pickleball',
    firestore: { host: '127.0.0.1', port: 8080, rules: SIMPLE_RULES },
    storage: { host: '127.0.0.1', port: 9199, rules: 'rules_version = "2";\nservice firebase.storage { match /b/{bucket}/o { allow read, write: if false; } }' }
  });
  const owner = env.authenticatedContext('owner');
  const runId = Date.now().toString(36);
  const booking = 'bookings/PK-EY6EVFX';
  try {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), booking), { owner_uid: 'owner', guest_name: 'Player' });
    });
    const cases = [
      ['text only (no attachment path)', { booking_id: 'PK-EY6EVFX', text: 'Hello' }],
      ['attachment null', { booking_id: 'PK-EY6EVFX', text: 'Hello', attachment_path: null }]
    ];
    for (const [label, data] of cases) {
      try {
        await setDoc(doc(owner.firestore(), booking, 'messages', label.slice(0, 6) + runId), data);
        console.log('ALLOW:', label);
      } catch (e) {
        console.log('DENY :', label, '::', String(e.message).slice(0, 200));
      }
    }
  } finally {
    await env.cleanup();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });