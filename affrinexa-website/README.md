# Affrinexa Website

A responsive, single-page corporate portfolio website built with HTML, CSS and vanilla JavaScript.

## Run locally
Requires Node.js 22.13 or later.

1. Copy `.env.example` to `.env` and set a unique admin email and password of at least 16 characters.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:4173`.

The SQLite database is managed with `better-sqlite3` and created at `data/affrinexa.sqlite`. Customer accounts, bookings, settings, sessions and payment records are stored there. Customers can register; admin access is provisioned only from server environment variables.

## M-Pesa STK Push
STK Push remains unavailable until Daraja settings are supplied. Add the consumer key, consumer secret, shortcode, passkey, callback URL and a random callback token of at least 32 characters to the server environment. The callback URL must be publicly reachable and use HTTPS in production. Start with `DARAJA_ENV=sandbox`; use `production` only after Safaricom production credentials and callback routing are configured.

Bookings can be created without Daraja configuration, but remain unpaid. Payments are marked paid only after a successful callback with a matching amount and M-Pesa receipt. Do not expose `.env` or commit credentials. Production deployment should use HTTPS and a persistent writable disk for the SQLite database.

## Before publishing
- The company contact email is `dubiandeveloper@gmail.com`.
- Add the company's verified phone number, physical address and social links if desired.
- Replace the capability showcase with real client projects when available.
- Connect the contact form to a backend or form service if you want submissions stored online. The current form opens the visitor's email application.

## Publish
Deploy the Node application to a host that supports Node.js 22.13+ and persistent disk storage, set `NODE_ENV=production`, and configure the environment variables in the hosting dashboard.
