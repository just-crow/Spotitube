// Local admin helper for the Spotitube Supabase project. Not shipped in the app.
// Usage: node scripts/supabase-admin.mjs create-test-user <email> <password>
//        node scripts/supabase-admin.mjs list-unconfirmed
//        node scripts/supabase-admin.mjs confirm-user <email>
import { readFileSync } from 'node:fs';

const envPath = new URL('../.env.local', import.meta.url);
const env = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const base = env.SUPABASE_URL;
const secret = env.SUPABASE_SECRET_KEY;
if (!base || !secret) {
  console.error('SUPABASE_URL / SUPABASE_SECRET_KEY missing from .env.local');
  process.exit(1);
}

const [command, email, password] = process.argv.slice(2);

// Page through every auth user (the list endpoint caps at 50 per page).
async function allUsers() {
  const users = [];
  for (let page = 1; ; page++) {
    const response = await fetch(`${base}/auth/v1/admin/users?page=${page}&per_page=50`, {
      headers: { apikey: secret, authorization: `Bearer ${secret}` },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error('Failed to list users:', response.status, JSON.stringify(body));
      process.exit(1);
    }
    users.push(...(body.users || []));
    if (!body.users || body.users.length < 50) return users;
  }
}

if (command === 'create-test-user') {
  if (!email || !password) {
    console.error('Usage: node scripts/supabase-admin.mjs create-test-user <email> <password>');
    process.exit(1);
  }
  const response = await fetch(`${base}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: secret,
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Failed:', response.status, JSON.stringify(body));
    process.exit(1);
  }
  console.log('OK — confirmed user created:', body.email, `(id ${body.id})`);
} else if (command === 'delete-test-user') {
  if (!email) {
    console.error('Usage: node scripts/supabase-admin.mjs delete-test-user <email>');
    process.exit(1);
  }
  const list = await fetch(
    `${base}/auth/v1/admin/users?page=1&per_page=50`,
    { headers: { apikey: secret, authorization: `Bearer ${secret}` } },
  ).then((r) => r.json());
  const match = (list.users || []).find((u) => u.email === email);
  if (!match) {
    console.log('No user with that email.');
    process.exit(0);
  }
  const del = await fetch(`${base}/auth/v1/admin/users/${match.id}`, {
    method: 'DELETE',
    headers: { apikey: secret, authorization: `Bearer ${secret}` },
  });
  console.log(del.ok ? 'Deleted.' : `Delete failed: ${del.status}`);
} else if (command === 'list-unconfirmed') {
  // Users who signed up while email confirmation was still on and never
  // clicked the emailed link (it pointed at localhost). They stay blocked
  // even after "Confirm email" is switched off in the dashboard.
  const unconfirmed = (await allUsers()).filter((u) => !u.email_confirmed_at && !u.confirmed_at);
  if (!unconfirmed.length) {
    console.log('No unconfirmed users.');
    process.exit(0);
  }
  for (const user of unconfirmed) console.log(user.email, `(id ${user.id})`);
  console.log(`\n${unconfirmed.length} unconfirmed. Confirm with: node scripts/supabase-admin.mjs confirm-user <email>`);
} else if (command === 'confirm-user') {
  if (!email) {
    console.error('Usage: node scripts/supabase-admin.mjs confirm-user <email>');
    process.exit(1);
  }
  const match = (await allUsers()).find((u) => u.email === email);
  if (!match) {
    console.log('No user with that email.');
    process.exit(0);
  }
  const response = await fetch(`${base}/auth/v1/admin/users/${match.id}`, {
    method: 'PUT',
    headers: {
      apikey: secret,
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email_confirm: true }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Failed:', response.status, JSON.stringify(body));
    process.exit(1);
  }
  console.log('OK — confirmed:', body.email);
} else {
  console.error('Unknown command. Try: create-test-user | delete-test-user | list-unconfirmed | confirm-user');
  process.exit(1);
}
