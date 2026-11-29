const fs = require('node:fs');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, serverTimestamp } = require('firebase/firestore');

async function main() {
  const env = await initializeTestEnvironment({
    projectId: 'demo-pickleball',
    firestore: { host: '127.0.0.1', port: 8080, rules: fs.readFileSync('firestore.rules', 'utf8') },
    storage: { host: '127.0.0.1', port: 9199, rules: fs.readFileSync('storage.rules', 'utf8') }
  });
  const owner = env.authenticatedContext('owner');
  const runId = Date.now().toString(36);
  const booking = 'bookings/PK-EY6EVFX';
  try {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), booking), {
        owner_uid: 'owner', guest_name: 'Player', status: 'awaiting_payment'
      });
    });
    const run = runId;
    const path = 'payment-proofs/PK-EY6EVFX/' + run + '.png';
    const metaBase = {
      attachment_path: path,
      attachment_contentType: 'image/png',
      attachment_name: 'proof.png',
      attachment_size: 100
    };
    const base = (extra = {}) => ({
      booking_id: 'PK-EY6EVFX',
      senderUid: 'owner',
      senderRole: 'customer',
      sender_type: 'guest',
      sender_name: 'Player',
      text: 'Hello',
      image_url: null,
      created_at: serverTimestamp(),
      ...extra
    });
    const cases = [
      ['text only (no attachment path)', base()],
      ['file only (text="", path + meta set)', base({ text: '', ...metaBase })],
      ['text + file', base({ text: 'Here', ...metaBase })],
      ['empty text and no file (deny)', base({ text: '' })],
      ['file wrong contentType (deny)', base({ text: '', attachment_path: path, attachment_contentType: 'text/plain', attachment_name: 'proof.txt', attachment_size: 100 })],
      ['file path for another reservation (deny)', base({ text: '', attachment_path: 'payment-proofs/PK-OTHER/' + run + '.png', attachment_contentType: 'image/png', attachment_name: 'proof.png', attachment_size: 100 })],
      ['customer spoofing admin senderRole (deny)', base({ text: 'x', senderRole: 'admin', sender_type: 'admin', sender_name: 'Front desk' })]
    ];
    for (const [label, data] of cases) {
      try {
        await setDoc(doc(owner.firestore(), booking, 'messages', label.slice(0, 8) + run), data);
        console.log('ALLOW:', label);
      } catch (e) {
        console.log('DENY :', label, '::', String(e.message).slice(0, 300));
      }
    }
  } finally {
    await env.cleanup();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
