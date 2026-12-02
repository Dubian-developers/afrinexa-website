'use strict';

(() => {
  const authWrap = document.getElementById('authWrap');
  const portalApp = document.getElementById('portalApp');
  const portalContent = document.getElementById('portalContent');
  const portalNav = document.getElementById('portalNav');
  let user = null;
  let bookings = [];
  let bookingFee = 1000;
  let stkConfigured = false;
  let authMode = 'login';
  let activeView = 'dashboard';
  let notice = '';
  let sessionCheckId = 0;

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  function money(value) {
    return `KES ${Number(value || 0).toLocaleString('en-KE')}`;
  }

  function dateLabel(value) {
    if (!value) return 'Not set';
    return new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
    return data;
  }

  function setAuthMode(mode) {
    authMode = mode;
    document.getElementById('authTitle').textContent = mode === 'register' ? 'Create your account' : 'Welcome back';
    document.getElementById('authNameField').hidden = mode !== 'register';
    document.getElementById('authName').required = mode === 'register';
    document.getElementById('authRoleField').hidden = true;
    document.getElementById('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    document.getElementById('authSubmit').textContent = mode === 'register' ? 'Create account' : 'Sign in';
    document.getElementById('authError').textContent = '';
    document.querySelectorAll('[data-auth-mode]').forEach(button => button.classList.toggle('active', button.dataset.authMode === mode));
  }

  function showAuth(message = '') {
    user = null;
    authWrap.hidden = false;
    portalApp.hidden = true;
    document.getElementById('authForm').reset();
    setAuthMode('login');
    document.getElementById('authError').textContent = message;
  }

  async function enterPortal(nextUser) {
    user = nextUser;
    authWrap.hidden = true;
    portalApp.hidden = false;
    document.getElementById('portalUserName').textContent = user.name;
    document.getElementById('portalUserRole').textContent = user.role === 'admin' ? 'Administrator' : 'Customer account';
    activeView = 'dashboard';
    notice = '';
    renderNav();
    await renderView();
  }

  function renderNav() {
    const items = user?.role === 'admin'
      ? [['dashboard', 'Overview'], ['bookings', 'Bookings'], ['customers', 'Customers'], ['calendar', 'Booking calendar'], ['payments', 'Fee records'], ['reports', 'Reports'], ['settings', 'Settings']]
      : [['dashboard', 'Overview'], ['new', 'New booking'], ['history', 'Booking history']];
    portalNav.innerHTML = items.map(([id, label]) => `<button type="button" data-view="${id}" class="${activeView === id ? 'active' : ''}">${label}</button>`).join('');
  }

  function statusClass(status) {
    if (status === 'paid' || status === 'Confirmed' || status === 'Completed') return 'paid';
    if (status === 'pending' || status === 'Awaiting payment') return '';
    if (status === 'In progress') return 'progress';
    if (status === 'Cancelled' || status === 'failed') return 'cancelled';
    return '';
  }

  function bookingRows(rows, admin = false) {
    if (!rows.length) return '<div class="empty-state"><strong>No bookings yet</strong>New bookings will appear here with their payment and status details.</div>';
    const statuses = ['Awaiting payment', 'Confirmed', 'In progress', 'Completed', 'Cancelled'];
    return `<div class="portal-table-wrap"><table class="portal-table"><thead><tr><th>Reference</th>${admin ? '<th>Customer</th>' : ''}<th>Service</th><th>Date</th><th>Booking fee</th><th>Payment</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows.map(booking => `<tr><td>${escapeHTML(booking.reference)}</td>${admin ? `<td>${escapeHTML(booking.name)}<br>${escapeHTML(booking.email)}</td>` : ''}<td>${escapeHTML(booking.service)}</td><td>${dateLabel(booking.date)}</td><td>${money(booking.fee)}</td><td><span class="status ${statusClass(booking.paymentStatus)}">${escapeHTML(booking.paymentStatus)}</span></td><td>${admin ? `<select aria-label="Status for ${escapeHTML(booking.reference)}" data-status-id="${escapeHTML(booking.reference)}">${statuses.map(status => `<option ${booking.status === status ? 'selected' : ''}>${status}</option>`).join('')}</select>` : `<span class="status ${statusClass(booking.status)}">${escapeHTML(booking.status)}</span>`}</td><td><div class="portal-actions">${!admin && ['unpaid', 'failed'].includes(booking.paymentStatus) ? `<button class="portal-btn secondary" data-action="stk" data-id="${escapeHTML(booking.reference)}">Request STK Push</button>` : ''}${booking.paymentStatus === 'paid' ? `<button class="portal-btn secondary" data-action="receipt" data-id="${escapeHTML(booking.reference)}">Receipt</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div>`;
  }

  function metric(label, value) {
    return `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`;
  }

  async function loadBookings() {
    const data = await api('/api/bookings');
    bookings = data.bookings;
    return bookings;
  }

  async function renderView() {
    if (!user) return;
    const titles = {
      dashboard: ['Dashboard', 'Your bookings at a glance.'], new: ['New booking', 'Request a service and review the booking fee.'],
      history: ['Booking history', 'Track your booking and payment status.'], bookings: ['Bookings', 'Review and update booking statuses.'],
      customers: ['Customers', 'Customer accounts and booking activity.'], calendar: ['Booking calendar', 'Scheduled customer bookings.'],
      payments: ['Booking-fee records', 'Payment confirmations and receipts.'], reports: ['Reports', 'A snapshot of booking and fee activity.'],
      settings: ['Dashboard settings', 'Manage the booking fee for new requests.'],
    };
    document.getElementById('viewTitle').textContent = titles[activeView][0];
    document.getElementById('viewSubtitle').textContent = titles[activeView][1];
    try {
      if (['dashboard', 'history', 'bookings', 'calendar', 'payments', 'reports'].includes(activeView)) await loadBookings();
      const all = bookings;
      if (activeView === 'dashboard') {
        const received = all.filter(item => item.paymentStatus === 'paid').reduce((sum, item) => sum + item.fee, 0);
        const pending = all.filter(item => item.paymentStatus === 'unpaid' || item.paymentStatus === 'pending').length;
        portalContent.innerHTML = `<div class="portal-metrics">${metric('Total bookings', all.length)}${metric('Awaiting payment', pending)}${metric('Confirmed / active', all.filter(item => ['Confirmed', 'In progress'].includes(item.status)).length)}${metric('Fees received', money(received))}</div><div class="portal-toolbar"><h3>Recent bookings</h3>${user.role === 'customer' ? '<button class="portal-btn" data-go="new">New booking</button>' : ''}</div>${bookingRows(all.slice(0, 5), user.role === 'admin')}`;
      } else if (activeView === 'new') {
        const today = new Date().toISOString().slice(0, 10);
        portalContent.innerHTML = `${notice ? `<div class="portal-note" role="status">${escapeHTML(notice)}</div>` : ''}<div class="portal-toolbar"><h3>Request a booking</h3><span class="status">Fee: ${money(bookingFee)}</span></div><form id="bookingForm"><div class="portal-form-grid"><div class="portal-field"><label for="bookingService">Service</label><select id="bookingService" required><option>Web development</option><option>Software development</option><option>Digital solutions</option><option>Consultation</option></select></div><div class="portal-field"><label for="bookingDate">Preferred date</label><input id="bookingDate" type="date" min="${today}" required></div><div class="portal-field"><label for="bookingPhone">M-Pesa phone number</label><input id="bookingPhone" type="tel" placeholder="07XX XXX XXX" required></div><div class="portal-field"><label>Booking fee</label><input value="${money(bookingFee)}" readonly></div><div class="portal-field full"><label for="bookingDetails">Project details</label><textarea id="bookingDetails" maxlength="2000" placeholder="Share any details for your booking"></textarea></div></div>${stkConfigured ? '<div class="portal-note">After creating your booking, request a secure M-Pesa STK Push. Payment is confirmed by the server callback.</div>' : '<div class="portal-note">M-Pesa STK Push is not configured on this server yet. Booking requests can still be saved; payments remain unpaid until Daraja is configured.</div>'}<button class="portal-btn" type="submit">Create booking</button></form><div class="auth-error" id="bookingMessage" role="status"></div>`;
      } else if (activeView === 'history' || activeView === 'bookings') {
        portalContent.innerHTML = bookingRows(all, user.role === 'admin');
      } else if (activeView === 'customers') {
        const data = await api('/api/customers');
        portalContent.innerHTML = data.customers.length ? `<div class="portal-table-wrap"><table class="portal-table"><thead><tr><th>Customer</th><th>Email</th><th>Bookings</th><th>Joined</th></tr></thead><tbody>${data.customers.map(customer => `<tr><td>${escapeHTML(customer.name)}</td><td>${escapeHTML(customer.email)}</td><td>${customer.booking_count}</td><td>${dateLabel(customer.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state"><strong>No customers yet</strong>Registered customers will appear here.</div>';
      } else if (activeView === 'calendar') {
        renderCalendar(all);
      } else if (activeView === 'payments') {
        const data = await api('/api/payments');
        portalContent.innerHTML = data.payments.length ? `<div class="portal-table-wrap"><table class="portal-table"><thead><tr><th>Reference</th><th>Customer</th><th>Service</th><th>Amount</th><th>Payment status</th><th>M-Pesa receipt</th><th>Confirmed</th></tr></thead><tbody>${data.payments.map(payment => `<tr><td>${escapeHTML(payment.reference)}</td><td>${escapeHTML(payment.name)}<br>${escapeHTML(payment.email)}</td><td>${escapeHTML(payment.service)}</td><td>${money(payment.amount)}</td><td><span class="status ${statusClass(payment.status)}">${escapeHTML(payment.status)}</span></td><td>${escapeHTML(payment.mpesa_receipt || 'Pending')}</td><td>${payment.confirmed_at ? dateLabel(payment.confirmed_at) : 'Not confirmed'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state"><strong>No payment records yet</strong>Payment attempts and confirmations will appear here.</div>';
      } else if (activeView === 'reports') {
        const received = all.filter(item => item.paymentStatus === 'paid').reduce((sum, item) => sum + item.fee, 0);
        const month = new Date().toISOString().slice(0, 7);
        portalContent.innerHTML = `<div class="portal-metrics">${metric('Bookings this month', all.filter(item => item.createdAt?.slice(0, 7) === month).length)}${metric('Total bookings', all.length)}${metric('Confirmed payments', all.filter(item => item.paymentStatus === 'paid').length)}${metric('Fees received', money(received))}</div>`;
      } else if (activeView === 'settings') {
        const data = await api('/api/settings');
        bookingFee = data.bookingFee;
        portalContent.innerHTML = `<div class="setting-row"><div><label for="feeSetting">Booking fee (KES)</label><div style="font-size:10px;color:#718193;margin-top:5px">Applied to new bookings. Default is KES 1,000.</div></div><input id="feeSetting" type="number" min="0" max="10000000" step="50" value="${bookingFee}" required></div><div class="portal-actions" style="margin-top:16px"><button class="portal-btn" data-action="saveFee">Save settings</button></div><div class="auth-error" id="settingsMessage" role="status"></div>`;
      }
      if (activeView !== 'new' && notice) {
        portalContent.insertAdjacentHTML('afterbegin', `<div class="portal-note" role="status">${escapeHTML(notice)}</div>`);
        notice = '';
      }
    } catch (error) {
      portalContent.innerHTML = `<div class="empty-state"><strong>Could not load this view</strong>${escapeHTML(error.message)}</div>`;
    }
  }

  function renderCalendar(rows) {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const dayCount = new Date(year, month + 1, 0).getDate();
    const cells = Array.from({ length: 42 }, (_, index) => {
      const day = index - firstDay + 1;
      if (day < 1 || day > dayCount) return '<div class="calendar-cell"></div>';
      const date = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const matches = rows.filter(booking => booking.date === date);
      return `<div class="calendar-cell ${matches.length ? 'event' : ''}"><b>${day}</b>${matches.map(booking => `<small>${escapeHTML(booking.name)} / ${escapeHTML(booking.service)}</small>`).join('')}</div>`;
    }).join('');
    portalContent.innerHTML = `<div class="portal-toolbar"><h3>${now.toLocaleDateString('en-KE', { month: 'long', year: 'numeric' })}</h3></div><div class="calendar-grid">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => `<div class="calendar-cell"><b>${day}</b></div>`).join('')}${cells}</div>`;
  }

  function renderReceipt(booking) {
    portalContent.innerHTML = `<div class="receipt"><h3>Affrinexa</h3><p>Booking fee receipt</p><div>Receipt: ${escapeHTML(booking.reference)}<br>M-Pesa transaction: ${escapeHTML(booking.mpesaReceipt)}<br>Customer: ${escapeHTML(booking.name)}<br>Email: ${escapeHTML(booking.email)}<br>Service: ${escapeHTML(booking.service)}<br>Booking date: ${dateLabel(booking.date)}<br>Payment status: Confirmed<br>Issued: ${new Date().toLocaleDateString('en-KE')}</div><div class="receipt-total">Total received: ${money(booking.fee)}</div></div><div class="portal-actions" style="justify-content:center;margin-top:18px"><button class="portal-btn" data-action="print">Print receipt</button><button class="portal-btn secondary" data-action="back">Back to bookings</button></div>`;
  }

  document.querySelectorAll('[data-auth-mode]').forEach(button => button.addEventListener('click', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    setAuthMode(button.dataset.authMode);
  }, true));

  document.getElementById('authForm').addEventListener('submit', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    sessionCheckId++;
    const error = document.getElementById('authError');
    error.textContent = '';
    const payload = {
      email: document.getElementById('authEmail').value.trim(),
      password: document.getElementById('authPassword').value,
    };
    if (authMode === 'register') payload.name = document.getElementById('authName').value.trim();
    try {
      const result = await api(authMode === 'register' ? '/api/register' : '/api/login', { method: 'POST', body: JSON.stringify(payload) });
      document.getElementById('authPassword').value = '';
      await enterPortal(result.user);
    } catch (requestError) {
      error.textContent = requestError.message;
    }
  }, true);

  portalNav.addEventListener('click', event => {
    const button = event.target.closest('[data-view]');
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    activeView = button.dataset.view;
    notice = '';
    renderNav();
    renderView();
  }, true);

  portalContent.addEventListener('submit', async event => {
    if (event.target.id !== 'bookingForm') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const form = event.target;
    const message = document.getElementById('bookingMessage');
    message.textContent = '';
    const payload = {
      service: document.getElementById('bookingService').value,
      date: document.getElementById('bookingDate').value,
      phone: document.getElementById('bookingPhone').value.trim(),
      details: document.getElementById('bookingDetails').value.trim(),
    };
    try {
      await api('/api/bookings', { method: 'POST', body: JSON.stringify(payload) });
      activeView = 'history';
      renderNav();
      await renderView();
    } catch (error) {
      message.textContent = error.message;
    }
  }, true);

  portalContent.addEventListener('change', async event => {
    const reference = event.target.dataset.statusId;
    if (!reference) return;
    event.stopImmediatePropagation();
    try {
      await api(`/api/bookings/${encodeURIComponent(reference)}/status`, { method: 'PATCH', body: JSON.stringify({ status: event.target.value }) });
      await renderView();
    } catch (error) {
      notice = error.message;
      await renderView();
    }
  }, true);

  portalContent.addEventListener('click', async event => {
    const button = event.target.closest('[data-action], [data-go]');
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (button.dataset.go) {
      activeView = button.dataset.go;
      renderNav();
      await renderView();
      return;
    }
    if (button.dataset.action === 'print') { window.print(); return }
    if (button.dataset.action === 'back') { activeView = user.role === 'admin' ? 'payments' : 'history'; renderNav(); await renderView(); return }
    if (button.dataset.action === 'saveFee') {
      const input = document.getElementById('feeSetting');
      const message = document.getElementById('settingsMessage');
      const value = Number(input.value);
      if (!input.value.trim() || !Number.isSafeInteger(value) || value < 0 || value > 10000000) { message.textContent = 'Enter a whole number between 0 and 10,000,000 KES.'; return }
      try {
        const result = await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ bookingFee: value }) });
        bookingFee = result.bookingFee;
        message.textContent = 'Booking fee saved.';
      } catch (error) { message.textContent = error.message }
      return;
    }
    if (button.dataset.action === 'stk') {
      const booking = bookings.find(item => item.reference === button.dataset.id);
      if (!booking) return;
      try {
        const result = await api(`/api/bookings/${encodeURIComponent(booking.reference)}/stk`, { method: 'POST', body: JSON.stringify({ phone: booking.phone }) });
        notice = result.message;
      } catch (error) { notice = error.message }
      await renderView();
      return;
    }
    if (button.dataset.action === 'receipt') {
      const booking = bookings.find(item => item.reference === button.dataset.id);
      if (booking?.paymentStatus === 'paid' && booking.mpesaReceipt) renderReceipt(booking);
    }
  }, true);

  document.getElementById('signOut').addEventListener('click', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    sessionCheckId++;
    try { await api('/api/logout', { method: 'POST' }) } catch {}
    showAuth('You have signed out.');
  }, true);

  document.getElementById('portalOpen').addEventListener('click', async () => {
    document.getElementById('navLinks').classList.remove('open');
    const checkId = ++sessionCheckId;
    try {
      const result = await api('/api/session');
      if (checkId !== sessionCheckId) return;
      bookingFee = result.bookingFee;
      stkConfigured = result.stkConfigured;
      if (result.user) await enterPortal(result.user);
      else showAuth();
    } catch (error) {
      if (checkId !== sessionCheckId) return;
      showAuth(error.message);
    }
  });

  sessionStorage.removeItem('affrinexaDemoSession');
  try { portalUser = null } catch {}
  api('/api/session').then(result => {
    bookingFee = result.bookingFee;
    stkConfigured = result.stkConfigured;
  }).catch(() => {});
})();