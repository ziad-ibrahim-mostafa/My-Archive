import { createEnrollmentToken } from '../src/lib/services/devices';
import { closeDatabases } from '../src/lib/db';

function main() {
  const label = process.argv[2] ?? 'Replacement Primary Windows PC (SSH Break-Glass)';
  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );

  const token = createEnrollmentToken({
    purpose: 'replace_admin',
    label,
    createdVia: 'cli',
  });

  const url = `${siteUrl}/auth/enroll/${token.rawToken}`;
  const expiresIso = new Date(token.expiresAt).toISOString();

  console.log('==============================================================');
  console.log('  SSH Break-Glass: Primary Admin Device Replacement Link');
  console.log('==============================================================');
  console.log(`Device Label : ${token.label}`);
  console.log(`Purpose      : ${token.purpose} (requires BE=0 device-bound passkey)`);
  console.log(`Expires At   : ${expiresIso} (10 minutes, single use)`);
  console.log(`Enrollment   : ${url}`);
  console.log('==============================================================');

  closeDatabases();
}

main();
