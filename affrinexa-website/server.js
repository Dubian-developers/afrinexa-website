'use strict';

const { createServer } = require('node:http');
const { createHash, randomBytes, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { mkdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const scrypt = promisify(scryptCallback);
const PORT = Number(process.env.PORT || 4173);
const SESSION_TTL_SECONDS = 60 * 60 * 12;
const MAX_BODY_BYTES = 16 * 1024;
const SERVICES = new Set(['Web development', 'Software development', 'Digital solutions', 'Consultation']);
const BOOKING_STATUSES = new Set(['Awaiting payment', 'Confirmed', 'In progress', 'Completed', 'Cancelled']);
const DB_PATH = process.env.AFFRINEXA_DB_PATH || path.join(__dirname, 'data', 'affrinexa.sqlite');

mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'customer')),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  INSERT OR IGNORE INTO settings(key, value) VALUES ('booking_fee', '1000');
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    service TEXT NOT NULL,
    booking_date TEXT NOT NULL,
    phone TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    fee INTEGER NOT NULL CHECK (fee >= 0),
    status TEXT NOT NULL DEFAULT 'Awaiting payment',
    payment_status TEXT NOT NULL DEFAULT 'unpaid',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS bookings_date ON bookings(booking_date);
  CREATE INDEX IF NOT EXISTS bookings_user ON bookings(user_id);
  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    amount INTEGER NOT NULL,
    phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    merchant_request_id TEXT,
    checkout_request_id TEXT UNIQUE,
    mpesa_receipt TEXT UNIQUE,
    result_code INTEGER,
    result_description TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    confirmed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS payments_booking ON payments(booking_id);
`);

const statements = {
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  publicUser: db.prepare('SELECT id, name, email, role FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users(email, name, role, password_salt, password_hash) VALUES (?, ?, ?, ?, ?)'),
  updateAdmin: db.prepare("INSERT INTO users(email, name, role, password_salt, password_hash) VALUES (?, ?, 'admin', ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = 'admin', password_salt = excluded.password_salt, password_hash = excluded.password_hash"),
  insertSession: db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare('SELECT users.id, users.name, users.email, users.role FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  getFee: db.prepare("SELECT value FROM settings WHERE key = 'booking_fee'"),
  setFee: db.prepare("UPDATE settings SET value = ? WHERE key = 'booking_fee'"),
  customerBookings: db.prepare('SELECT b.*, u.name, u.email, (SELECT p.mpesa_receipt FROM payments p WHERE p.booking_id = b.id AND p.status = \'paid\' ORDER BY p.id DESC LIMIT 1) AS mpesa_receipt FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.user_id = ? ORDER BY b.created_at DESC'),
  allBookings: db.prepare('SELECT b.*, u.name, u.email, (SELECT p.mpesa_receipt FROM payments p WHERE p.booking_id = b.id AND p.status = \'paid\' ORDER BY p.id DESC LIMIT 1) AS mpesa_receipt FROM bookings b JOIN users u ON u.id = b.user_id ORDER BY b.created_at DESC'),
  bookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
  bookingForCustomer: db.prepare('SELECT * FROM bookings WHERE reference = ? AND user_id = ?'),
  insertBooking: db.prepare('INSERT INTO bookings(reference, user_id, service, booking_date, phone, details, fee) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  updateStatus: db.prepare("UPDATE bookings SET status = ?, updated_at = datetime('now') WHERE reference = ?"),
  customers: db.prepare("SELECT u.id, u.name, u.email, u.created_at, COUNT(b.id) AS booking_count FROM users u LEFT JOIN bookings b ON b.user_id = u.id WHERE u.role = 'customer' GROUP BY u.id ORDER BY u.created_at DESC"),
  payments: db.prepare('SELECT p.id, p.amount, p.phone, p.status, p.mpesa_receipt, p.result_description, p.created_at, p.confirmed_at, b.reference, b.service, b.booking_date, u.name, u.email FROM payments p JOIN bookings b ON b.id = p.booking_id JOIN users u ON u.id = b.user_id ORDER BY p.created_at DESC'),
  insertPayment: db.prepare('INSERT INTO payments(booking_id, amount, phone) VALUES (?, ?, ?)'),
  updatePaymentRequest: db.prepare('UPDATE payments SET merchant_request_id = ?, checkout_request_id = ?, result_description = ? WHERE id = ?'),
  failPayment: db.prepare("UPDATE payments SET status = 'failed', result_code = ?, result_description = ? WHERE checkout_request_id = ? AND status = 'pending'"),
  paymentByCheckout: db.prepare('SELECT p.*, b.reference, b.status AS booking_status, b.fee AS booking_fee FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.checkout_request_id = ?'),
};

const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const loginAttempts = new Map();
const darajaConfigured = () => Boolean(process.env.DARAJA_CONSUMER_KEY && process.env.DARAJA_CONSUMER_SECRET && process.env.DARAJA_SHORTCODE && process.env.DARAJA_PASSKEY && process.env.DARAJA_CALLBACK_URL && process.env.DARAJA_CALLBACK_TOKEN);
const darajaBaseUrl = () => process.env.DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function sendJson(response, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...extraHeaders });
  response.end(body);
}

function setSessionCookie(response, token, maxAge = SESSION_TTL_SECONDS) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `affrinexa_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(part => part.trim().split(/=(.*)/s).slice(0, 2)).filter(([key, value]) => key && value !== undefined));
}

function currentUser(request) {
  const token = parseCookies(request.headers.cookie).affrinexa_session;
  if (!token) return null;
  return statements.sessionUser.get(hashToken(token), Math.floor(Date.now() / 1000)) || null;
}

function requireUser(request, response, role) {
  const user = currentUser(request);
  if (!user) {
    sendJson(response, 401, { error: 'Please sign in to continue.' });
    return null;
  }
  if (role && user.role !== role) {
    sendJson(response, 403, { error: 'You do not have permission to do that.' });
    return null;
  }
  return user;
}

function assertSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let originHost;
  try { originHost = new URL(origin).host } catch { throw Object.assign(new Error('Invalid request origin.'), { status: 403 }) }
  if (originHost !== request.headers.host) throw Object.assign(new Error('Cross-origin request rejected.'), { status: 403 });
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('Invalid JSON body.'), { status: 400 }) }
}

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const hash = await scrypt(password, salt, 64);
  return { salt, hash: hash.toString('hex') };
}

async function verifyPassword(password, salt, expectedHex) {
  const actual = await scrypt(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function validateEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/[\s()+-]/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  throw Object.assign(new Error('Enter a valid Kenyan M-Pesa number.'), { status: 400 });
}

function formatBooking(row) {
  return {
    id: row.reference,
    reference: row.reference,
    userId: row.user_id,
    name: row.name,
    email: row.email,
    service: row.service,
    date: row.booking_date,
    phone: row.phone,
    details: row.details,
    fee: row.fee,
    status: row.status,
    paymentStatus: row.payment_status,
    mpesaReceipt: row.mpesa_receipt || null,
    createdAt: row.created_at,
  };
}

function stkCredentials() {
  if (!darajaConfigured()) throw Object.assign(new Error('M-Pesa STK Push is not configured on this server.'), { status: 503 });
  if (process.env.DARAJA_CALLBACK_TOKEN.length < 32) throw Object.assign(new Error('The M-Pesa callback token must be at least 32 characters.'), { status: 503 });
  const callbackUrl = new URL(process.env.DARAJA_CALLBACK_URL);
  if (process.env.NODE_ENV === 'production' && callbackUrl.protocol !== 'https:') throw Object.assign(new Error('The production M-Pesa callback URL must use HTTPS.'), { status: 503 });
  callbackUrl.searchParams.set('token', process.env.DARAJA_CALLBACK_TOKEN);
  return { callbackUrl: callbackUrl.toString(), baseUrl: darajaBaseUrl() };
}

async function requestStkPush(booking, paymentId) {
  const { callbackUrl, baseUrl } = stkCredentials();
  const auth = Buffer.from(`${process.env.DARAJA_CONSUMER_KEY}:${process.env.DARAJA_CONSUMER_SECRET}`).toString('base64');
  const tokenResponse = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) throw new Error('Could not authenticate with the M-Pesa API.');
  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const shortcode = process.env.DARAJA_SHORTCODE;
  const password = Buffer.from(`${shortcode}${process.env.DARAJA_PASSKEY}${timestamp}`).toString('base64');
  const response = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenData.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: process.env.DARAJA_TRANSACTION_TYPE || 'CustomerPayBillOnline',
      Amount: booking.fee,
      PartyA: booking.phone,
      PartyB: shortcode,
      PhoneNumber: booking.phone,
      CallBackURL: callbackUrl,
      AccountReference: booking.reference,
      TransactionDesc: `Affrinexa ${booking.service} booking`,
    }),
  });
  const result = await response.json();
  if (!response.ok || String(result.ResponseCode) !== '0' || !result.CheckoutRequestID) throw new Error(result.errorMessage || result.ResponseDescription || 'M-Pesa rejected the STK request.');
  statements.updatePaymentRequest.run(result.MerchantRequestID || '', result.CheckoutRequestID, result.ResponseDescription || 'STK prompt sent', paymentId);
  return result;
}

function handleMpesaCallback(request, response, url) {
  const expected = process.env.DARAJA_CALLBACK_TOKEN || '';
  const received = url.searchParams.get('token') || '';
  if (expected.length < 32 || received.length !== expected.length || !timingSafeEqual(Buffer.from(received), Buffer.from(expected))) {
    sendJson(response, 403, { ResultCode: 1, ResultDesc: 'Unauthorized callback' });
    return;
  }
  readJson(request).then(payload => {
    const callback = payload?.Body?.stkCallback;
    if (!callback?.CheckoutRequestID) {
      sendJson(response, 400, { ResultCode: 1, ResultDesc: 'Invalid callback payload' });
      return;
    }
    const payment = statements.paymentByCheckout.get(callback.CheckoutRequestID);
    if (!payment || payment.status !== 'pending') {
      sendJson(response, 200, { ResultCode: 0, ResultDesc: 'Callback already processed or booking not found' });
      return;
    }
    const resultCode = Number(callback.ResultCode);
    if (resultCode !== 0) {
      statements.failPayment.run(resultCode, callback.ResultDesc || 'Payment was not completed.', callback.CheckoutRequestID);
      sendJson(response, 200, { ResultCode: 0, ResultDesc: 'Callback accepted' });
      return;
    }
    const metadata = Object.fromEntries((callback.CallbackMetadata?.Item || []).map(item => [item.Name, item.Value]));
    const amount = Number(metadata.Amount);
    const receipt = String(metadata.MpesaReceiptNumber || '');
    if (amount !== payment.amount || amount !== payment.booking_fee || !receipt) {
      statements.failPayment.run(-1, 'Payment callback validation failed.', callback.CheckoutRequestID);
      sendJson(response, 200, { ResultCode: 0, ResultDesc: 'Callback accepted for review' });
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("UPDATE payments SET status = 'paid', mpesa_receipt = ?, result_code = 0, result_description = 'Payment confirmed by M-Pesa', confirmed_at = datetime('now') WHERE checkout_request_id = ? AND status = 'pending'").run(receipt, callback.CheckoutRequestID);
      db.prepare("UPDATE bookings SET payment_status = 'paid', status = CASE WHEN status = 'Awaiting payment' THEN 'Confirmed' ELSE status END, updated_at = datetime('now') WHERE id = ?").run(payment.booking_id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    sendJson(response, 200, { ResultCode: 0, ResultDesc: 'Callback accepted' });
  }).catch(error => sendJson(response, error.status || 400, { ResultCode: 1, ResultDesc: error.message }));
}

async function handleApi(request, response, url) {
  const { method } = request;
  const pathname = url.pathname;
  if (method !== 'GET' && pathname !== '/api/payments/mpesa-callback') assertSameOrigin(request);

  if (pathname === '/api/payments/mpesa-callback' && method === 'POST') {
    handleMpesaCallback(request, response, url);
    return;
  }
  if (pathname === '/api/session' && method === 'GET') {
    const user = currentUser(request);
    sendJson(response, 200, { user: user ? publicUser(user) : null, bookingFee: Number(statements.getFee.get().value), stkConfigured: darajaConfigured() });
    return;
  }
  if (pathname === '/api/register' && method === 'POST') {
    const body = await readJson(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (name.length < 2 || name.length > 100) throw Object.assign(new Error('Enter a name between 2 and 100 characters.'), { status: 400 });
    if (!validateEmail(email)) throw Object.assign(new Error('Enter a valid email address.'), { status: 400 });
    if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 200) throw Object.assign(new Error('Use a password of at least 12 characters.'), { status: 400 });
    if (statements.userByEmail.get(email)) throw Object.assign(new Error('An account already exists for that email.'), { status: 409 });
    const credentials = await passwordHash(body.password);
    const result = statements.insertUser.run(email, name, 'customer', credentials.salt, credentials.hash);
    const user = statements.publicUser.get(Number(result.lastInsertRowid));
    const token = randomBytes(32).toString('base64url');
    statements.insertSession.run(hashToken(token), user.id, Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS);
    setSessionCookie(response, token);
    sendJson(response, 201, { user: publicUser(user) });
    return;
  }
  if (pathname === '/api/login' && method === 'POST') {
    const ip = request.socket.remoteAddress || 'unknown';
    const attempts = loginAttempts.get(ip) || { count: 0, blockedUntil: 0 };
    if (attempts.blockedUntil > Date.now()) throw Object.assign(new Error('Too many sign-in attempts. Try again later.'), { status: 429 });
    const body = await readJson(request);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const user = validateEmail(email) && typeof body.password === 'string' ? statements.userByEmail.get(email) : null;
    const valid = user ? await verifyPassword(body.password, user.password_salt, user.password_hash) : false;
    if (!valid) {
      attempts.count++;
      if (attempts.count >= 10) { attempts.count = 0; attempts.blockedUntil = Date.now() + 15 * 60 * 1000 }
      loginAttempts.set(ip, attempts);
      throw Object.assign(new Error('Email or password is incorrect.'), { status: 401 });
    }
    loginAttempts.delete(ip);
    const token = randomBytes(32).toString('base64url');
    statements.insertSession.run(hashToken(token), user.id, Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS);
    setSessionCookie(response, token);
    sendJson(response, 200, { user: publicUser(user) });
    return;
  }
  if (pathname === '/api/logout' && method === 'POST') {
    const token = parseCookies(request.headers.cookie).affrinexa_session;
    if (token) statements.deleteSession.run(hashToken(token));
    setSessionCookie(response, '', 0);
    sendJson(response, 200, { user: null });
    return;
  }
  if (pathname === '/api/settings' && method === 'GET') {
    const user = requireUser(request, response, 'admin');
    if (!user) return;
    sendJson(response, 200, { bookingFee: Number(statements.getFee.get().value), stkConfigured: darajaConfigured() });
    return;
  }
  if (pathname === '/api/settings' && method === 'PATCH') {
    const user = requireUser(request, response, 'admin');
    if (!user) return;
    const body = await readJson(request);
    if (!Number.isSafeInteger(body.bookingFee) || body.bookingFee < 0 || body.bookingFee > 10000000) throw Object.assign(new Error('Booking fee must be a whole number between 0 and 10,000,000 KES.'), { status: 400 });
    statements.setFee.run(String(body.bookingFee));
    sendJson(response, 200, { bookingFee: body.bookingFee });
    return;
  }
  if (pathname === '/api/bookings' && method === 'GET') {
    const user = requireUser(request, response);
    if (!user) return;
    const rows = user.role === 'admin' ? statements.allBookings.all() : statements.customerBookings.all(user.id);
    sendJson(response, 200, { bookings: rows.map(formatBooking) });
    return;
  }
  if (pathname === '/api/bookings' && method === 'POST') {
    const user = requireUser(request, response, 'customer');
    if (!user) return;
    const body = await readJson(request);
    const today = new Date().toISOString().slice(0, 10);
    if (!SERVICES.has(body.service)) throw Object.assign(new Error('Select a valid service.'), { status: 400 });
    if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || body.date < today || new Date(`${body.date}T00:00:00Z`).toISOString().slice(0, 10) !== body.date) throw Object.assign(new Error('Choose a valid future booking date.'), { status: 400 });
    const phone = normalizePhone(body.phone);
    const details = typeof body.details === 'string' ? body.details.trim().slice(0, 2000) : '';
    const reference = `AF-${randomBytes(4).toString('hex').toUpperCase()}`;
    const fee = Number(statements.getFee.get().value);
    statements.insertBooking.run(reference, user.id, body.service, body.date, phone, details, fee);
    const row = statements.customerBookings.all(user.id).find(booking => booking.reference === reference);
    sendJson(response, 201, { booking: formatBooking(row) });
    return;
  }
  const statusMatch = pathname.match(/^\/api\/bookings\/([A-Z0-9-]+)\/status$/);
  if (statusMatch && method === 'PATCH') {
    const user = requireUser(request, response, 'admin');
    if (!user) return;
    const body = await readJson(request);
    if (!BOOKING_STATUSES.has(body.status)) throw Object.assign(new Error('Select a valid booking status.'), { status: 400 });
    const result = statements.updateStatus.run(body.status, statusMatch[1]);
    if (result.changes === 0) throw Object.assign(new Error('Booking not found.'), { status: 404 });
    sendJson(response, 200, { status: body.status });
    return;
  }
  const stkMatch = pathname.match(/^\/api\/bookings\/([A-Z0-9-]+)\/stk$/);
  if (stkMatch && method === 'POST') {
    const user = requireUser(request, response, 'customer');
    if (!user) return;
    const booking = statements.bookingForCustomer.get(stkMatch[1], user.id);
    if (!booking) throw Object.assign(new Error('Booking not found.'), { status: 404 });
    if (booking.payment_status === 'paid') throw Object.assign(new Error('This booking is already paid.'), { status: 409 });
    if (booking.payment_status === 'pending') throw Object.assign(new Error('An STK Push is already awaiting a result for this booking.'), { status: 409 });
    const body = await readJson(request);
    const phone = normalizePhone(body.phone || booking.phone);
    stkCredentials();
    const paymentResult = statements.insertPayment.run(booking.id, booking.fee, phone);
    try {
      await requestStkPush({ ...booking, phone }, Number(paymentResult.lastInsertRowid));
      db.prepare("UPDATE bookings SET payment_status = 'pending', phone = ?, updated_at = datetime('now') WHERE id = ?").run(phone, booking.id);
      sendJson(response, 202, { status: 'pending', message: `Payment prompt sent to ${phone}. Complete it on your phone.` });
    } catch (error) {
      db.prepare("UPDATE payments SET status = 'failed', result_description = ? WHERE id = ?").run(error.message, Number(paymentResult.lastInsertRowid));
      throw Object.assign(new Error(error.message), { status: 502 });
    }
    return;
  }
  if (pathname === '/api/customers' && method === 'GET') {
    const user = requireUser(request, response, 'admin');
    if (!user) return;
    sendJson(response, 200, { customers: statements.customers.all() });
    return;
  }
  if (pathname === '/api/payments' && method === 'GET') {
    const user = requireUser(request, response, 'admin');
    if (!user) return;
    sendJson(response, 200, { payments: statements.payments.all() });
    return;
  }
  sendJson(response, 404, { error: 'API route not found.' });
}

async function serve(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(request, response, url);
      return;
    }
    const requestedPath = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!['/index.html', '/portal-api.js', '/site.js'].includes(requestedPath)) {
      sendJson(response, 404, { error: 'Not found.' });
      return;
    }
    const filePath = path.join(__dirname, requestedPath.slice(1));
    const content = readFileSync(filePath);
    response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream', 'Content-Length': content.length, 'Cache-Control': 'no-cache' });
    response.end(content);
  } catch (error) {
    if (response.headersSent) { response.destroy(); return }
    sendJson(response, error.status || 500, { error: error.status ? error.message : 'The server could not complete that request.' });
    if (!error.status) console.error(error);
  }
}

async function bootstrapAdmin() {
  const email = process.env.AFFRINEXA_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.AFFRINEXA_ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!validateEmail(email) || typeof password !== 'string' || password.length < 16) throw new Error('Set a valid AFFRINEXA_ADMIN_EMAIL and a 16-character AFFRINEXA_ADMIN_PASSWORD together.');
  const credentials = await passwordHash(password);
  statements.updateAdmin.run(email, 'Affrinexa Admin', credentials.salt, credentials.hash);
}

bootstrapAdmin().then(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Math.floor(Date.now() / 1000));
  const server = createServer(serve);
  server.listen(PORT, () => console.log(`Affrinexa server listening at http://localhost:${PORT}`));
  const shutdown = () => server.close(() => { db.close(); process.exit(0) });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});