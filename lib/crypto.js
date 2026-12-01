const crypto = require("crypto");

/**
 * Compatibilidad exacta byte a byte con .NET Rfc2898DeriveBytes(password, salt, 100000) -> 32 bytes (PBKDF2-HMAC-SHA1).
 * Garantiza que los administradores y clientes migrados desde SQLite conserven exactamente su contraseña actual.
 */
function hashPassword(password, saltBuffer = null) {
  const salt = saltBuffer || crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(password), salt, 100000, 32, "sha1");
  return {
    salt: salt.toString("base64"),
    hash: hash.toString("base64")
  };
}

function verifyPassword(password, saltBase64, expectedHashBase64) {
  try {
    if (!password || !saltBase64 || !expectedHashBase64) return false;
    const salt = Buffer.from(String(saltBase64), "base64");
    const expected = Buffer.from(String(expectedHashBase64), "base64");
    const actual = crypto.pbkdf2Sync(String(password), salt, 100000, 32, "sha1");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

function generateResetCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return {
    rawCode: raw,
    formattedCode: `${raw.slice(0, 4)}-${raw.slice(4, 8)}`
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  generateResetCode
};
