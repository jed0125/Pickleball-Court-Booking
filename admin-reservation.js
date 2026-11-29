async function initStaffReservation() {
  initFirebase();
  try {
    if (!(await requireAdmin())) return;
  } catch {
    location.href = 'admin-login.html';
    return;
  }

  document.getElementById('staff-reservation').hidden = false;
  const ref = new URLSearchParams(location.search).get('ref');
  if (!ref?.trim()) {
    showAlert('No reservation code was provided.', 'error');
    return;
  }

  try {
    let booking = await fetchBookingByCode(ref);
    if (!booking) {
      showAlert('Reservation not found.', 'error');
      return;
    }
    const user = await waitForAuth();
    const code = booking.booking_code || booking.id;
    const player = booking.guest_name || 'Guest';
    const openPlay = booking.type === 'open_play';
    const summary = document.getElementById('staff-summary-fields');
    const payment = document.getElementById('staff-payment');
    const cancel = document.getElementById('staff-cancel');
    const remove = document.getElementById('staff-remove');
    let updating = false;

    function renderSummary() {
      const session = booking.session;
      const amount = booking.total_price ?? booking.fee_per_person ?? booking.hourly_rate ?? 500;
      const fields = {
        'Player name': player,
        Court: openPlay ? session?.courts?.map((court) => court.name).join(', ') || 'Open play' :
          booking.court_name || booking.court_id || '—',
        Date: session?.date || booking.date || '—',
        Time: session ? `${session.start_time}–${session.end_time}` : booking.time_slot || '—',
        'Booking total': Number(amount).toLocaleString('en-PH', { style: 'currency', currency: 'PHP' }),
        'Payment method': booking.payment_method === 'cash' ? 'Cash at the court' : 'Online payment',
        'Payment status': isPaidBooking(booking) ? 'Paid' : 'Unpaid',
        'Reservation status': ({
          awaiting_payment: 'Awaiting payment',
          awaiting_cash_payment: 'Awaiting cash payment',
          pending_confirmation: 'Pending confirmation',
          confirmed: 'Confirmed',
          cancelled: 'Cancelled'
        })[booking.status] || 'Unknown'
      };
      summary.replaceChildren();
      for (const [label, value] of Object.entries(fields)) {
        const term = document.createElement('dt');
        const detail = document.createElement('dd');
        term.textContent = label;
        detail.textContent = value;
        summary.append(term, detail);
      }
      payment.hidden = !canMarkPaid(booking) && !isPaidBooking(booking);
      payment.textContent = isPaidBooking(booking) ? 'Mark unpaid' : 'Payment done';
      cancel.hidden = booking.status === 'cancelled';
      remove.hidden = !openPlay || booking.status === 'cancelled';
      payment.disabled = remove.disabled = cancel.disabled = updating;
    }

    async function save(action) {
      updating = true;
      renderSummary();
      try {
        const updated = await action();
        booking = { ...booking, ...updated };
        showAlert('Reservation updated.', 'success');
      } catch (error) {
        showAlert('Could not update reservation: ' + error.message, 'error');
      } finally {
        updating = false;
        renderSummary();
      }
    }

    payment.onclick = async () => {
      const undo = isPaidBooking(booking);
      payment.disabled = remove.disabled = cancel.disabled = true;
      if (await openPaymentConfirmDialog(booking, { undo })) {
        await save(() => setReservationPayment(booking, user.uid, undo));
      } else {
        renderSummary();
      }
    };
    cancel.onclick = async () => {
      cancel.disabled = payment.disabled = remove.disabled = true;
      const result = await openCancelConfirmDialog(booking);
      if (!result.confirmed) {
        renderSummary();
        return;
      }
      await save(async () => {
        await cancelBooking(booking.id || booking.booking_code, user.uid, result.reason);
        return { status: 'cancelled' };
      });
    };
    remove.onclick = () => {
      if (confirm('Remove this player from the session?')) {
        save(async () => {
          await removeOpenPlaySignup(booking.id);
          return { status: 'cancelled' };
        });
      }
    };

    document.getElementById('staff-title').textContent = `Reservation ${code}, staff view`;
    document.getElementById('staff-chat-title').textContent = `Chat with ${player}`;
    document.getElementById('staff-receipt').href = `receipt.html?ref=${encodeURIComponent(code)}`;
    renderSummary();
    document.getElementById('staff-details').hidden = false;
    createReservationChat({ role: 'admin', proofs: document.getElementById('staff-proofs') }).open(booking);
  } catch (error) {
    showAlert('Unable to load reservation: ' + error.message, 'error');
  }
}

function openCancelConfirmDialog(booking) {
  return new Promise((resolve) => {
    document.getElementById('admin-cancel-dialog')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'admin-cancel-dialog';
    modal.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="admin-cancel-title">
        <div class="modal-header">
          <h3 id="admin-cancel-title">Cancel reservation</h3>
          <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <p id="admin-cancel-message"></p>
          <div class="form-group">
            <label for="cancel-reason">Reason (optional)</label>
            <textarea id="cancel-reason" class="input-field" rows="3" maxlength="500" placeholder="e.g., Guest requested cancellation, no-show, etc."></textarea>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-outline" id="cancel-keep">Keep booking</button>
          <button type="button" class="btn btn-danger" id="cancel-confirm">Cancel booking</button>
        </div>
      </div>`;
    const code = booking.booking_code || booking.id;
    const session = booking.session;
    const courtName = openPlay
      ? session?.courts?.map((court) => court.name).join(', ') || 'Open play'
      : booking.court_name || booking.court_id || '—';
    const timeLabel = session ? `${session.start_time}–${session.end_time}` : booking.time_slot || '—';
    modal.querySelector('#admin-cancel-message').textContent =
      `Cancel reservation ${code} for ${booking.guest_name || 'Guest'}, ${courtName}, ${timeLabel}? This frees the slot for other players.`;
    const confirmButton = modal.querySelector('#cancel-confirm');
    const keepButton = modal.querySelector('#cancel-keep');
    const reasonInput = modal.querySelector('#cancel-reason');
    const settle = (value) => {
      modal.remove();
      resolve(value);
    };
    modal.querySelector('.modal-close').onclick = () => settle({ confirmed: false });
    keepButton.onclick = () => settle({ confirmed: false });
    confirmButton.onclick = () => settle({ confirmed: true, reason: reasonInput.value.trim() });
    modal.onclick = (event) => { if (event.target === modal) settle({ confirmed: false }); };
    document.body.append(modal);
    keepButton.focus();
  });
}

initStaffReservation();
