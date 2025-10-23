require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const RouterOS = require('node-routeros').RouterOSClient; // package name
const crypto = require('crypto');

const app = express();
// Paystack webhooks send JSON
app.use(bodyParser.json());

// helper: make random voucher
function makeVoucher(len = 8) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // avoid ambiguous chars
  let s = '';
  for (let i=0;i<len;i++) s += chars[Math.floor(Math.random()*chars.length)];
  return s;
}

// Verify Paystack transaction by reference
async function verifyPaystack(ref) {
  const url = `https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`;
  const res = await axios.get(url, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET}` }
  });
  return res.data; // inspect data.status and data.data.amount etc
}

// Add voucher to MikroTik hotspot users (RouterOS API)
async function addVoucherToMikrotik({ code, profile, uptimeLimit }) {
  const client = new RouterOS({
    host: process.env.MIKROTIK_HOST,
    user: process.env.MIKROTIK_USER,
    password: process.env.MIKROTIK_PASS,
  });
  try {
    await client.connect();
    // example command: /ip/hotspot/user/add name=CODE password=CODE profile=PROFILE limit-uptime=1h
    await client.menu('/ip/hotspot/user').call('add', {
      name: code,
      password: code,
      profile: profile,
      'limit-uptime': uptimeLimit // e.g. "1h"
    });
    await client.close();
    return true;
  } catch (err) {
    try { await client.close(); } catch(e){}
    throw err;
  }
}

// Webhook endpoint
app.post('/webhook/paystack', async (req, res) => {
  // Optional: verify webhook signature (if you set a secret). Otherwise verify via API.
  const event = req.body;
  if (!event || !event.event) return res.status(400).send('bad request');

  // Only handle successful charges
  if (event.event !== 'charge.success' && event.event !== 'transfer.success' && event.event !== 'payment.success') {
    return res.status(200).send('ignored');
  }

  const ref = event.data.reference || event.data.reference;
  try {
    // 1) Verify transaction with Paystack
    const verification = await verifyPaystack(ref);
    if (!verification || verification.data.status !== 'success') {
      console.log('paystack verification failed', verification && verification.data.status);
      return res.status(400).send('verification failed');
    }

    // optional: check amount equals expected (Paystack reports in kobo/cents for NGN/GHS? — make sure to check currency)
    // Example: if currency is GHS Paystack reports amount in pesewas? Confirm via your Paystack settings.
    // const amount = verification.data.amount; // do checks here

    // 2) Create voucher code & push to MikroTik
    const voucher = makeVoucher(8);
    const profileName = process.env.MIKROTIK_PROFILE || '5ghc-profile';
    // uptime limit example "1h" or "5h" depending on plan
    const uptimeLimit = '1h'; // change to match 5GHC profile (e.g., 1 hour)
    await addVoucherToMikrotik({ code: voucher, profile: profileName, uptimeLimit });

    // 3) Deliver voucher to customer
    const phone = event.data.customer && event.data.customer.phone ? event.data.customer.phone : (event.data.metadata && event.data.metadata.phone);
    // Option A: return JSON for your client (if client is waiting)
    // Option B: send SMS via SMS provider - implement here
    // For demo, we just log and return 200
    console.log('Voucher created', voucher, 'for phone', phone, 'ref', ref);

    // you should save this voucher and mapping (ref -> voucher -> phone) in DB for auditing
    // TODO: send SMS here if you want automatic SMS
    return res.status(200).json({ ok: true, voucher });
  } catch (err) {
    console.error('webhook error', err);
    return res.status(500).send('server error');
  }
});

app.listen(3000, () => console.log('listening on 3000'));
