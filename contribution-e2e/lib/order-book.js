#!/usr/bin/env node
// Local stand-ins for checkout, and a look at a contribution link's state.
//
//   node lib/order-book.js order <bookId> <contributionId>
//       Marks the book ordered with the same call checkout-api makes after a
//       purchase (BooksApiService::updateBookOrders): book-api's internal
//       PUT /v3.2/books/<userId>/<bookId>?isSystemCall=true with
//       { is_editable: false, order: { purchased_time, order_id, user_id } }.
//       book-api then closes the book's contribution link.
//
//   node lib/order-book.js link <contributionId>
//       Prints the link's row: { allow_contributing, master_user_id, reference_id }.
//
// Reads ~/code/micro/book-api/.env and ~/code/micro/contribution-api/.env, and
// queries MySQL through the pastbook_mysql container (no local mysql client).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CODE = process.env.CODE_DIR || path.join(os.homedir(), 'code');

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function linkRow(contributionId) {
  if (!/^[0-9a-f-]{36}$/.test(contributionId)) throw new Error(`Bad contribution id ${contributionId}`);
  const env = readEnv(path.join(CODE, 'micro/contribution-api/.env'));
  const out = execFileSync('docker', [
    'exec', '-e', `MYSQL_PWD=${env.CONTRIBUTION_PASSWORD}`, 'pastbook_mysql',
    'mysql', '-u', 'root', '-N', '-B', 'contribution-db', '-e',
    `select allow_contributing, master_user_id, reference_id from contributions where id='${contributionId}'`,
  ], { encoding: 'utf8' }).trim();
  if (!out) throw new Error(`No contribution ${contributionId}`);
  const [allow, user, ref] = out.split('\t');
  return { allow_contributing: Number(allow), master_user_id: Number(user), reference_id: ref };
}

async function order(bookId, contributionId) {
  const env = readEnv(path.join(CODE, 'micro/book-api/.env'));
  const userId = linkRow(contributionId).master_user_id;
  const base = process.env.BOOK_API_URL || `http://localhost:${env.APP_PORT || 8071}`;
  const url = `${base}/v3.2/books/${userId}/${bookId}?isSystemCall=true&token=${env.CHECKOUT_API_INTERNAL_ACCESS_TOKEN}`;
  const orderId = 900000 + Math.floor(Math.random() * 99999);
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      book: { is_editable: false, order: { purchased_time: Math.floor(Date.now() / 1000), order_id: orderId, user_id: userId } },
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`book-api ${res.status}: ${body.slice(0, 400)}`);
  return { status: res.status, order_id: orderId, user_id: userId };
}

(async () => {
  const [cmd, ...args] = process.argv.slice(2);
  let result;
  if (cmd === 'order') result = await order(args[0], args[1]);
  else if (cmd === 'link') result = linkRow(args[0]);
  else throw new Error('usage: order-book.js order <bookId> <contributionId> | link <contributionId>');
  console.log(JSON.stringify(result));
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
