function canMarkPaid(booking) {
  const status = booking.status;
  const method = booking.payment_method;
  if (method === 'cash') return status === 'awaiting_cash_payment';
  return status === 'awaiting_payment' || status === 'pending_confirmation';
}

function isPaidBooking(booking) {
  return booking.status === 'confirmed';
}

function previousAwaitingStatus(booking) {
  return booking.payment_method === 'cash' ? 'awaiting_cash_payment' : 'awaiting_payment';
}


function setReservationPayment(booking, uid, undo = false) {
  const update = undo ? { status: previousAwaitingStatus(booking) } : {
    status: 'confirmed',
    paid_at: firebase.firestore.FieldValue.serverTimestamp(),
    marked_paid_by: uid
  };
  return booking.type === 'open_play'
    ? updateOpenPlaySignupPaymentStatus(booking.id || booking.booking_code, update)
    : updateBookingPaymentStatus(booking.id || booking.booking_code, update);
}

function openPaymentConfirmDialog(booking, { undo = false } = {}) {
  return new Promise((resolve) => {
    document.getElementById('admin-pay-dialog')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'admin-pay-dialog';
    modal.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="admin-pay-title">
        <div class="modal-header">
          <h3 id="admin-pay-title"></h3>
          <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body"><p></p></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-outline">Cancel</button>
          <button type="button" class="btn btn-primary"></button>
        </div>
      </div>`;
    const title = undo ? 'Mark as unpaid' : 'Confirm payment';
    const code = booking.booking_code || booking.id;
    const amount = Number(booking.total_price ?? booking.fee_per_person ?? booking.hourly_rate ?? 500)
      .toLocaleString('en-PH', { style: 'currency', currency: 'PHP' });
    const method = booking.payment_method === 'cash' ? 'Cash at the court' : 'Online payment';
    modal.querySelector('h3').textContent = title;
    modal.querySelector('p').textContent =
      `Mark ${code} as ${undo ? 'unpaid' : 'paid'}? Player: ${booking.guest_name || 'Guest'}, Amount: ${amount}, Method: ${method}.`;
    const confirmButton = modal.querySelector('.btn-primary');
    confirmButton.textContent = undo ? 'Mark unpaid' : title;
    const settle = (value) => {
      modal.remove();
      resolve(value);
    };
    modal.querySelector('.modal-close').onclick = () => settle(false);
    modal.querySelector('.btn-outline').onclick = () => settle(false);
    confirmButton.onclick = () => settle(true);
    modal.onclick = (event) => { if (event.target === modal) settle(false); };
    document.body.append(modal);
    modal.querySelector('.btn-outline').focus();
  });
}
