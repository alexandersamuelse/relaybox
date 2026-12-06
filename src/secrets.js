const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// APP_SECRET signs sessions and encrypts stored mailbox passwords.
// In development a random one is generated once and kept in data/.secret.
function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  if (process.env.NODE_ENV === 'production') throw new Error('APP_SECRET must be set in production');
  const file = path.join(__dirname, '..', 'data', '.secret');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return fs.readFileSync(file, 'utf8').trim();
}

const SECRET = loadSecret();
const KEY = crypto.createHash('sha256').update(SECRET + ':mailbox').digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function decrypt(payload) {
  const [iv, tag, enc] = payload.split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function token(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

module.exports = { SECRET, encrypt, decrypt, token };
