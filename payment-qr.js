const PAYMENT_QR_METHODS = { gcash: 'GCash', maya: 'Maya' };
const PAYMENT_QR_UNAVAILABLE = 'QR not available yet. Please send your payment proof in the reservation chat or pay in cash.';

// Max dimensions and size for base64 storage
const MAX_WIDTH = 600;
const MAX_BASE64_SIZE = 480 * 1024; // ~480KB to stay well under 500KB

function paymentQrSettings() {
  return firebaseDb.collection('settings').doc('paymentQR');
}

function resizeImageToBase64(file, maxWidth = MAX_WIDTH, maxSize = MAX_BASE64_SIZE) {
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

        let quality = 0.9;
        let base64;
        do {
          base64 = canvas.toDataURL('image/jpeg', quality);
          quality -= 0.1;
        } while (base64.length > maxSize && quality > 0.1);

        if (base64.length > maxSize) {
          reject(new Error('Image is still too large after compression. Please use a smaller image.'));
        } else {
          resolve(base64);
        }
      };
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.src = event.target.result;
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function initCustomerPaymentQr(panel, form) {
  const buttons = [...panel.querySelectorAll('[data-qr-choice]')];
  const preview = panel.querySelector('[data-qr-preview]');
  const image = preview.querySelector('img');
  const sampleLabel = panel.querySelector('[data-qr-sample]');
  const account = panel.querySelector('[data-qr-account]');
  const status = panel.querySelector('[data-qr-status]');
  const download = panel.querySelector('[data-qr-download]');
  const tip = panel.querySelector('[data-qr-tip]');
  const enlarge = preview.querySelector('.payment-qr-enlarge');
  const dialog = panel.querySelector('.payment-qr-dialog');
  const fullImage = dialog.querySelector('img');
  const dialogSample = dialog.querySelector('[data-qr-dialog-sample]');
  let selected = 'gcash';
  let settings;
  let confirmedSettings = false;
  let unsubscribe;
  let generation = 0;
  let downloadUrl;
  let scrollOnRender = false;

  function revealPanel(current) {
    if (!scrollOnRender) return;
    requestAnimationFrame(() => {
      if (!scrollOnRender || current !== generation || panel.hidden) return;
      scrollOnRender = false;
      const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
      panel.scrollIntoView({ behavior, block: 'start' });
    });
  }

  async function render() {
    const current = ++generation;
    const method = selected;
    buttons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.qrChoice === method)));
    preview.hidden = download.hidden = tip.hidden = sampleLabel.hidden = true;
    image.removeAttribute('src');
    account.textContent = '';
    downloadUrl = null;
    status.textContent = settings === undefined ? 'Loading payment QR…' : '';
    if (settings === undefined) return;

    const entry = settings?.[method];
    const base64 = entry?.base64;
    if (!base64) {
      status.textContent = PAYMENT_QR_UNAVAILABLE;
      revealPanel(current);
      return;
    }

    image.alt = PAYMENT_QR_METHODS[method] + ' payment QR';
    image.src = base64;
    try {
      await image.decode();
    } catch {
      if (current === generation) {
        status.textContent = PAYMENT_QR_UNAVAILABLE;
        revealPanel(current);
      }
      return;
    }
    if (current !== generation) return;
    preview.hidden = false;
    sampleLabel.hidden = true;
    account.textContent = typeof entry.accountName === 'string' ? entry.accountName : '';
    download.hidden = tip.hidden = true;
    downloadUrl = base64;
    revealPanel(current);
  }

  function updateVisibility(event) {
    const online = form.querySelector('input[name="payment_method"]:checked')?.value === 'online';
    panel.hidden = !online;
    scrollOnRender = online && !!event;
    if (online && !unsubscribe) {
      settings = undefined;
      confirmedSettings = false;
      render();
      unsubscribe = paymentQrSettings().onSnapshot({ includeMetadataChanges: true }, (snapshot) => {
        settings = snapshot.data() || {};
        confirmedSettings = !snapshot.metadata.fromCache;
        render();
      }, () => {
        settings = null;
        confirmedSettings = false;
        render();
      });
    } else if (!online && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
      ++generation;
      if (dialog.open) dialog.close();
    }
  }

  enlarge.addEventListener('click', () => {
    fullImage.src = image.currentSrc;
    fullImage.alt = image.alt;
    dialogSample.hidden = sampleLabel.hidden;
    dialog.showModal();
  });
  dialog.querySelector('.payment-qr-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    fullImage.removeAttribute('src');
    if (!panel.hidden && !preview.hidden) enlarge.focus({ preventScroll: true });
  });

  buttons.forEach((button) => button.addEventListener('click', () => {
    selected = button.dataset.qrChoice;
    render();
  }));
  download.addEventListener('click', async () => {
    if (!downloadUrl) return;
    const current = generation;
    download.disabled = true;
    try {
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = selected + '-payment-qr.jpg';
      link.click();
    } catch {
      if (current === generation) status.textContent = 'Could not save the QR image. Please try again.';
    } finally {
      download.disabled = false;
    }
  });
  form.querySelectorAll('input[name="payment_method"]').forEach((radio) => radio.addEventListener('change', updateVisibility));
  updateVisibility();
}

function initAdminPaymentQr(section) {
  const doc = paymentQrSettings();
  const host = section.querySelector('[data-qr-cards]');
  const template = section.querySelector('template');
  const cards = Object.entries(PAYMENT_QR_METHODS).map(([method, label]) => {
    const card = template.content.firstElementChild.cloneNode(true);
    card.dataset.qrMethod = method;
    card.querySelector('h3').textContent = label;
    const image = card.querySelector('img');
    image.alt = label + ' payment QR';
    const previewStatus = card.querySelector('[data-qr-preview-status]');
    const name = card.querySelector('[data-qr-name]');
    const file = card.querySelector('[data-qr-file]');
    const upload = card.querySelector('[data-qr-upload]');
    const remove = card.querySelector('[data-qr-remove]');
    const result = card.querySelector('[data-qr-result]');
    let saved;
    let signature;
    let ready = false;
    let busy = false;

    function syncControls() {
      upload.disabled = name.disabled = !ready || busy;
      remove.disabled = !ready || busy || !saved;
    }

    async function render(entry, available) {
      saved = entry;
      ready = available;
      syncControls();
      const base64 = entry?.base64;
      const next = JSON.stringify([base64, entry?.accountName, available, !!entry]);
      if (next === signature) return;
      signature = next;
      name.value = entry?.accountName || '';
      image.hidden = true;
      image.removeAttribute('src');
      previewStatus.textContent = !available ? 'Could not load payment settings.' : entry ? 'Preview unavailable.' : 'No QR uploaded.';
      if (!base64) return;
      image.src = base64;
      try {
        await image.decode();
        if (signature === next) {
          image.hidden = false;
          previewStatus.textContent = '';
        }
      } catch {
        if (signature === next) previewStatus.textContent = 'Preview unavailable.';
      }
    }

    async function perform(action, success) {
      busy = true;
      syncControls();
      result.textContent = 'Saving…';
      const timeoutId = setTimeout(() => {
        busy = false;
        syncControls();
        result.textContent = 'Saving timed out. Please try again.';
      }, 30000);
      try {
        await action();
        result.textContent = success;
      } catch (error) {
        result.textContent = 'Could not save payment QR: ' + error.message;
      } finally {
        clearTimeout(timeoutId);
        busy = false;
        syncControls();
      }
    }

    upload.addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      const imageFile = file.files[0];
      file.value = '';
      if (!imageFile) return;
      if (!['image/jpeg', 'image/png'].includes(imageFile.type)) {
        result.textContent = 'Choose a JPEG or PNG image.';
        return;
      }
      if (imageFile.size >= 5 * 1024 * 1024) {
        result.textContent = 'Choose an image smaller than 5 MB (will be compressed).';
        return;
      }
      perform(async () => {
        const accountName = name.value.trim();
        const base64 = await resizeImageToBase64(imageFile);
        await doc.set({
          [method]: { base64, accountName, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }
        }, { merge: true });
      }, label + ' QR saved.');
    });
    remove.addEventListener('click', () => {
      if (!confirm('Remove the ' + label + ' payment QR?')) return;
      perform(async () => {
        await doc.set({ [method]: firebase.firestore.FieldValue.delete() }, { merge: true });
      }, label + ' QR removed.');
    });

    syncControls();
    host.append(card);
    return { method, render };
  });
  section.hidden = false;
  doc.onSnapshot((snapshot) => {
    const settings = snapshot.data();
    cards.forEach(({ method, render }) => render(settings?.[method], true));
  }, () => cards.forEach(({ render }) => render(null, false)));
}