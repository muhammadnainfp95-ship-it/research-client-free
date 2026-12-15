import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeCloudflareEmail,
  extractContactPageUrls,
  extractEmailsFromTextOrHtml,
  extractFirstYouTubeVideoUrl,
  extractInstagramHandleFromHtml,
  isAcceptablePublicEmail,
  isSafePublicHttpUrl,
} from './emailFinder.ts';

test('decodeCloudflareEmail decodes hex data-cfemail strings accurately', () => {
  // Key = 0x2a, "hi@tutor.dev" XOR 0x2a
  const key = 0x2a;
  const plain = 'hi@tutor.dev';
  const hex =
    key.toString(16).padStart(2, '0') +
    Array.from(plain)
      .map((ch) => (ch.charCodeAt(0) ^ key).toString(16).padStart(2, '0'))
      .join('');
  assert.equal(decodeCloudflareEmail(hex), 'hi@tutor.dev');
});

test('extractEmailsFromTextOrHtml handles mailto, obfuscation, cfemail, and prioritizes matching domain', () => {
  const key = 0x15;
  const cfPlain = 'tutor@mathhub.org';
  const cfHex =
    key.toString(16).padStart(2, '0') +
    Array.from(cfPlain)
      .map((ch) => (ch.charCodeAt(0) ^ key).toString(16).padStart(2, '0'))
      .join('');

  const html = `
    <html>
      <body>
        <img src="logo@2x.png" />
        <a href="mailto:noreply@mathhub.org?subject=hi">NoReply</a>
        <a href="/cdn-cgi/l/email-protection#${cfHex}">Protected</a>
        <p>Write to booking [at] mathhub [dot] org or hello@gmail.com</p>
      </body>
    </html>
  `;

  const emails = extractEmailsFromTextOrHtml(html, 'https://mathhub.org');
  assert.ok(emails.includes('tutor@mathhub.org'));
  assert.ok(emails.includes('booking@mathhub.org'));
  assert.ok(!emails.includes('noreply@mathhub.org'));
  assert.ok(!emails.some((e) => e.endsWith('.png')));
  // Domain-matched email should rank before gmail.com
  assert.equal(emails[0].endsWith('@mathhub.org'), true);
});

test('isAcceptablePublicEmail rejects system, asset, and placeholder emails', () => {
  assert.equal(isAcceptablePublicEmail('icon@2x.png'), false);
  assert.equal(isAcceptablePublicEmail('noreply@company.com'), false);
  assert.equal(isAcceptablePublicEmail('abc@sentry.io'), false);
  assert.equal(isAcceptablePublicEmail('contact@real-tutor.edu'), true);
});

test('extractContactPageUrls finds same-origin contact/about pages and adds standard fallbacks', () => {
  const html = `
    <nav>
      <a href="/contact-me">Contact</a>
      <a href="https://external.com/contact">External</a>
      <a href="/pricing">Pricing</a>
    </nav>
  `;
  const urls = extractContactPageUrls(html, 'https://tutorsite.com/courses', 3);
  assert.equal(urls[0], 'https://tutorsite.com/contact-me');
  assert.ok(urls.includes('https://tutorsite.com/contact'));
  assert.equal(urls.some((u) => u.includes('external.com')), false);
});

test('extractInstagramHandleFromHtml and extractFirstYouTubeVideoUrl extract expected values', () => {
  assert.equal(
    extractInstagramHandleFromHtml('<a href="https://www.instagram.com/python.tutor/">IG</a>'),
    'python.tutor'
  );
  assert.equal(
    extractFirstYouTubeVideoUrl('{"videoId":"dQw4w9WgXcQ"}'),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  );
});

test('isSafePublicHttpUrl allows public http/https URLs and blocks loopback, metadata, and private IPs', () => {
  assert.equal(isSafePublicHttpUrl('https://cascadecrest.com/about'), true);
  assert.equal(isSafePublicHttpUrl('http://example.org'), true);
  assert.equal(isSafePublicHttpUrl('http://localhost:3000'), false);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:8080/admin'), false);
  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicHttpUrl('http://10.0.0.5/internal'), false);
  assert.equal(isSafePublicHttpUrl('http://192.168.1.1'), false);
  assert.equal(isSafePublicHttpUrl('http://172.16.5.4'), false);
  assert.equal(isSafePublicHttpUrl('http://[::1]:3000'), false);
  assert.equal(isSafePublicHttpUrl('http://[::ffff:127.0.0.1]:8080'), false);
  assert.equal(isSafePublicHttpUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'), false);
  assert.equal(isSafePublicHttpUrl('http://[::ffff:10.0.0.5]/'), false);
  assert.equal(isSafePublicHttpUrl('http://[::ffff:192.168.1.1]/'), false);
  assert.equal(isSafePublicHttpUrl('ftp://example.com/file'), false);
});
