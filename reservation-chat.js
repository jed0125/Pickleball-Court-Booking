function createReservationChat({ role, proofs }) {
  const thread = document.getElementById('chat-thread');
  const input = document.getElementById('message-input');
  const file = document.getElementById('message-file');
  const attach = document.getElementById('file-btn');
  const send = document.getElementById('send-btn');
  const refNumberInput = document.getElementById('message-ref');
  const hasRefInput = !!refNumberInput;
  const placeholder = input.placeholder;
  const staff = role === 'admin';
  let booking;
  let writable = false;
  let isCancelled = false;
  let sending = false;
  let unsubscribe;
  const objectUrls = new Set();
  let pendingAttachment = null;

  function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function getFileTypeLabel(contentType) {
    if (contentType === 'image/jpeg') return 'JPEG image';
    if (contentType === 'image/png') return 'PNG image';
    return 'File';
  }

  function getFileIcon(contentType) {
    if (contentType?.startsWith('image/')) return '🖼️';
    return '📎';
  }

  function createAttachmentChip(attachment) {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    const refText = attachment.refNumber ? ` · Ref: ${attachment.refNumber}` : '';
    chip.innerHTML = `
      <span class="attachment-icon">${getFileIcon(attachment.contentType)}</span>
      <span class="attachment-info">
        <span class="attachment-name">${attachment.name}</span>
        <span class="attachment-meta">${getFileTypeLabel(attachment.contentType)} · ${formatFileSize(attachment.size)}${refText}</span>
      </span>
      <button type="button" class="attachment-remove" aria-label="Remove attachment">✕</button>
    `;
    chip.querySelector('.attachment-remove').addEventListener('click', () => {
      clearPendingAttachment();
    });
    return chip;
  }

  function setPendingAttachment(attachment) {
    pendingAttachment = attachment;
    const existingChip = attach.parentElement.querySelector('.attachment-chip');
    if (existingChip) existingChip.remove();
    attach.parentElement.insertBefore(createAttachmentChip(attachment), attach.nextSibling);
    syncControls();
  }

  function clearPendingAttachment() {
    pendingAttachment = null;
    const existingChip = attach.parentElement.querySelector('.attachment-chip');
    if (existingChip) existingChip.remove();
    file.value = '';
    if (hasRefInput) refNumberInput.value = '';
    syncControls();
  }

  function syncControls() {
    const hasText = input.value.trim().length > 0;
    const hasFile = file.files.length > 0 || pendingAttachment !== null;
    const hasRef = hasRefInput ? refNumberInput.value.trim().length > 0 : false;
    input.disabled = file.disabled = attach.disabled = !writable || sending || isCancelled;
    if (hasRefInput) refNumberInput.disabled = !writable || sending || isCancelled;
    send.disabled = !writable || sending || (!hasText && !hasFile && !hasRef) || isCancelled;
    attach.title = isCancelled ? 'Reservation cancelled — uploads disabled' : (pendingAttachment?.name || file.files[0]?.name || 'Attach payment proof screenshot (JPEG/PNG, max 5 MB)');
    if (hasRefInput) refNumberInput.placeholder = isCancelled ? '' : '';
    input.placeholder = isCancelled
      ? 'This reservation was cancelled. Book a new slot from the schedule.'
      : (pendingAttachment ? `Attached: ${pendingAttachment.name}` : (file.files.length ? 'Attached: ' + file.files[0].name : placeholder));
  }

  function validateAttachment(file) {
    const allowedTypes = ['image/jpeg', 'image/png'];
    if (!allowedTypes.includes(file.type)) {
      throw new Error('Only JPEG and PNG images are allowed.');
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('File must be smaller than 5 MB.');
    }
    return true;
  }

  function openProof(base64, contentType, name) {
    try {
      if (!base64) throw new Error('No image data available.');
      const blob = base64ToBlob(base64, contentType);
      const url = URL.createObjectURL(blob);
      objectUrls.add(url);
      if (blob.type.startsWith('image/')) {
        const dialog = document.createElement('dialog');
        dialog.className = 'proof-preview';
        const preview = document.createElement('img');
        preview.src = url;
        preview.alt = 'Payment proof';
        const close = document.createElement('button');
        close.className = 'btn btn-outline';
        close.textContent = 'Close';
        close.onclick = () => dialog.close();
        dialog.addEventListener('close', () => {
          dialog.remove();
          URL.revokeObjectURL(url);
          objectUrls.delete(url);
        }, { once: true });
        dialog.append(preview, close);
        document.body.append(dialog);
        dialog.showModal();
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = name || 'payment-proof';
        link.click();
        URL.revokeObjectURL(url);
        objectUrls.delete(url);
      }
    } catch (error) {
      showAlert('Could not open payment proof: ' + error.message, 'error');
    }
  }

  function base64ToBlob(base64, contentType) {
    const byteString = atob(base64.split(',')[1]);
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) {
      ia[i] = byteString.charCodeAt(i);
    }
    return new Blob([ab], { type: contentType });
  }

  function createAttachmentBubble(message, isOwnMessage) {
    const attachment = {
      base64: message.attachment_base64,
      contentType: message.attachment_contentType,
      name: message.attachment_name,
      size: message.attachment_size,
      refNumber: message.attachment_refNumber
    };
    if (!attachment.base64 && !attachment.refNumber) return null;

    const bubble = document.createElement('div');
    bubble.className = 'attachment-bubble';
    const icon = getFileIcon(attachment.contentType);
    const typeLabel = getFileTypeLabel(attachment.contentType);
    const sizeLabel = attachment.size ? formatFileSize(attachment.size) : '';
    const refText = attachment.refNumber ? ` · Ref: ${attachment.refNumber}` : '';

    if (attachment.base64 && attachment.contentType?.startsWith('image/')) {
      bubble.innerHTML = `
        <button type="button" class="attachment-preview">
          <span class="attachment-icon">${icon}</span>
          <span class="attachment-details">
            <span class="attachment-name">${attachment.name}</span>
            <span class="attachment-meta">${typeLabel}${sizeLabel ? ' · ' + sizeLabel : ''}${refText}</span>
          </span>
        </button>
      `;
      bubble.querySelector('.attachment-preview').addEventListener('click', () => openProof(attachment.base64, attachment.contentType, attachment.name));
    } else if (attachment.refNumber) {
      bubble.innerHTML = `
        <div class="attachment-bubble-ref">
          <span class="attachment-icon">🔢</span>
          <span class="attachment-details">
            <span class="attachment-name">Reference number</span>
            <span class="attachment-meta">${attachment.refNumber}</span>
          </span>
        </div>
      `;
    } else {
      bubble.innerHTML = `
        <div class="attachment-bubble-guest">
          <span class="attachment-icon">${icon}</span>
          <span class="attachment-details">
            <span class="attachment-name">${attachment.name}</span>
            <span class="attachment-meta">${typeLabel}${sizeLabel ? ' · ' + sizeLabel : ''}${refText}</span>
          </span>
          <span class="attachment-sent">${staff ? 'Sent by guest' : 'Sent to front desk'}</span>
        </div>
      `;
    }
    return bubble;
  }

  function render(messages) {
    proofs?.replaceChildren();
    const rows = messages.map((message) => {
      const fromStaff = (message.senderRole || message.sender_type) === 'admin';
      const row = document.createElement('div');
      row.className = `message-row ${fromStaff ? 'admin' : 'guest'}`;
      const sender = document.createElement('strong');
      sender.className = 'message-sender';
      sender.textContent = fromStaff ? 'Front desk' : (staff ? booking.guest_name || 'Guest' : 'You');
      row.append(sender);

      if (message.text) {
        const bubble = document.createElement('div');
        bubble.className = 'message-bubble';
        bubble.textContent = message.text;
        row.append(bubble);
      }

      const attachmentBubble = createAttachmentBubble(message, !fromStaff);
      if (attachmentBubble) {
        row.append(attachmentBubble);
      }

      if (staff && (message.attachment_base64 || message.attachment_refNumber)) {
        if (proofs) {
          const entry = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'file-card';
          btn.textContent = message.attachment_name || 'Payment proof';
          btn.addEventListener('click', () => {
            if (message.attachment_base64) {
              openProof(message.attachment_base64, message.attachment_contentType, message.attachment_name);
            }
          });
          entry.append(btn);
          proofs.append(entry);
        }
      }
      return row;
    });
    thread.replaceChildren(...rows);
    if (!rows.length) thread.textContent = 'No messages yet.';
    if (proofs && !proofs.children.length) {
      const empty = document.createElement('li');
      empty.textContent = 'No payment proofs yet.';
      proofs.append(empty);
    }
    thread.scrollTop = thread.scrollHeight;
  }

  function stop() {
    unsubscribe?.();
    unsubscribe = null;
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
    objectUrls.clear();
  }

  function start() {
    if (!booking || unsubscribe) return;
    unsubscribe = subscribeToMessages(booking, render, (error) => {
      thread.textContent = 'Unable to load this conversation.';
      showAlert('Unable to load messages: ' + error.message, 'error');
    });
  }

  async function submit() {
    if (send.disabled || !booking) return;
    const target = booking;
    const text = input.value.trim();
    const attachmentFile = file.files[0];
    const refNumber = hasRefInput ? refNumberInput.value.trim() : '';
    sending = true;
    syncControls();

    let attachmentData = pendingAttachment;
    let uploaded = false;

    try {
      if ((attachmentFile || pendingAttachment) && !pendingAttachment?.base64) {
        if (attachmentFile) {
          validateAttachment(attachmentFile);
          const base64 = await resizeImageToBase64(attachmentFile);
          attachmentData = { base64, contentType: attachmentFile.type, name: attachmentFile.name, size: attachmentFile.size, refNumber: refNumber || null };
        }
      } else if (pendingAttachment?.base64) {
        attachmentData = { ...pendingAttachment, refNumber: pendingAttachment.refNumber || refNumber || null };
      } else if (refNumber) {
        attachmentData = { refNumber };
      }

      await sendMessage(
        target,
        role,
        staff ? 'Front desk' : target.guest_name,
        text,
        attachmentData
      );

      if (booking === target) {
        input.value = '';
        file.value = '';
        if (hasRefInput) refNumberInput.value = '';
        clearPendingAttachment();
      }
    } catch (error) {
      if (attachmentFile || pendingAttachment) {
        showAlert('Payment proof upload failed: ' + error.message, 'error');
      } else if (refNumber) {
        showAlert('Could not send reference number: ' + error.message, 'error');
      } else {
        showAlert('Could not send message: ' + error.message, 'error');
      }
    } finally {
      sending = false;
      syncControls();
    }
  }

  attach.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (f) {
      try {
        validateAttachment(f);
        setPendingAttachment({ name: f.name, contentType: f.type, size: f.size, file: f });
      } catch (error) {
        showAlert(error.message, 'error');
        file.value = '';
      }
    }
    syncControls();
  });
  if (hasRefInput) refNumberInput.addEventListener('input', syncControls);
  input.addEventListener('input', syncControls);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) submit();
  });
  send.addEventListener('click', submit);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', start);
  syncControls();

  return {
    clear() {
      stop();
      booking = null;
      writable = false;
      isCancelled = false;
      input.value = file.value = '';
      if (hasRefInput) refNumberInput.value = '';
      clearPendingAttachment();
      syncControls();
    },
    open(reservation, canSend = true, cancelled = false) {
      this.clear();
      booking = reservation;
      writable = canSend;
      isCancelled = cancelled;
      thread.textContent = 'Loading messages…';
      syncControls();
      start();
    }
  };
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