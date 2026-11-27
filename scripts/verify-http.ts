import assert from 'node:assert/strict';

const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3000';

async function main() {
  console.log(`=== HTTP End-to-End Verification (${BASE_URL}) ===`);

  // 1. Health endpoint
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.equal(healthRes.status, 200, 'GET /api/health must return 200');
  const healthJson = (await healthRes.json()) as { ok: boolean };
  assert.equal(healthJson.ok, true, 'GET /api/health must return { ok: true }');
  console.log('1. ✓ GET /api/health -> 200 {"ok":true}');

  // 2. Default Arabic RTL on GET /
  const arHomeRes = await fetch(`${BASE_URL}/`);
  assert.equal(arHomeRes.status, 200, 'GET / must return 200');
  const arHtml = await arHomeRes.text();
  assert.match(arHtml, /<html[^>]*lang="ar"[^>]*dir="rtl"/, 'Default HTML must have lang="ar" dir="rtl"');
  assert.match(arHtml, /أرشيفي/, 'Arabic homepage must render site name أرشيفي');
  assert.match(arHtml, /24 نوفمبر 2026/, 'Arabic homepage must render Western digits in Arabic date');
  console.log('2. ✓ GET / (default) -> lang="ar" dir="rtl", "أرشيفي", "24 نوفمبر 2026"');

  // 3. Switch locale via POST /api/locale -> en
  const localeRes = await fetch(`${BASE_URL}/api/locale`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locale: 'en' }),
  });
  assert.equal(localeRes.status, 200, 'POST /api/locale must return 200');
  const setCookie = localeRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /locale=en/, 'POST /api/locale must set locale=en cookie');

  // 4. English LTR on GET / with Cookie: locale=en
  const enHomeRes = await fetch(`${BASE_URL}/`, {
    headers: { Cookie: 'locale=en' },
  });
  assert.equal(enHomeRes.status, 200);
  const enHtml = await enHomeRes.text();
  assert.match(enHtml, /<html[^>]*lang="en"[^>]*dir="ltr"/, 'English HTML must have lang="en" dir="ltr"');
  assert.match(enHtml, /My Archive/, 'English homepage must render site name My Archive');
  assert.match(enHtml, /24 Nov 2026/, 'English homepage must render canonical "24 Nov 2026"');
  console.log('3. ✓ GET / (Cookie: locale=en) -> lang="en" dir="ltr", "My Archive", "24 Nov 2026"');

  // 5. Bilingual Admin Desk (/admin) in both AR and EN
  const arAdminRes = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: 'locale=ar' },
  });
  assert.equal(arAdminRes.status, 200);
  const arAdminHtml = await arAdminRes.text();
  assert.match(arAdminHtml, /مكتب الإدارة/, 'Admin page in AR must render مكتب الإدارة');

  const enAdminRes = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: 'locale=en' },
  });
  assert.equal(enAdminRes.status, 200);
  const enAdminHtml = await enAdminRes.text();
  assert.match(enAdminHtml, /Admin Desk/, 'Admin page in EN must render Admin Desk');
  console.log('4. ✓ GET /admin verified in both Arabic RTL and English LTR');

  // 6. Windows Hello WebAuthn Spike API
  const regOptRes = await fetch(`${BASE_URL}/api/spike/webauthn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'register-options',
      role: 'admin_device',
      label: 'HTTP Verify Spike',
    }),
  });
  assert.equal(regOptRes.status, 200);
  const regOptJson = (await regOptRes.json()) as {
    ok: boolean;
    options: {
      challenge: string;
      attestation: string;
      authenticatorSelection: {
        authenticatorAttachment: string;
        residentKey: string;
        userVerification: string;
      };
    };
  };
  assert.equal(regOptJson.ok, true);
  assert.equal(regOptJson.options.attestation, 'direct');
  assert.equal(
    regOptJson.options.authenticatorSelection.authenticatorAttachment,
    'platform'
  );
  assert.equal(
    regOptJson.options.authenticatorSelection.residentKey,
    'required'
  );
  assert.equal(
    regOptJson.options.authenticatorSelection.userVerification,
    'required'
  );

  const dbCheckRes = await fetch(`${BASE_URL}/api/spike/webauthn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'simulate-be1-db-check' }),
  });
  assert.equal(dbCheckRes.status, 200);
  const dbCheckJson = (await dbCheckRes.json()) as {
    ok: boolean;
    rejectedAsExpected: boolean;
  };
  assert.equal(dbCheckJson.rejectedAsExpected, true);
  console.log('5. ✓ WebAuthn Spike API options & BE=1 database rejection verified');

  console.log('=== All HTTP End-to-End Checks Passed ===');
}

main().catch((err) => {
  console.error('HTTP Verification Failed:', err);
  process.exit(1);
});
