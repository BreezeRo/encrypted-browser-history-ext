"use strict";

const crypto = require("node:crypto");

const VERSION = "eh-pq-v1";
const MODE = "X25519+ML-KEM-768/HKDF-SHA-256/AES-256-GCM";
const INFO = Buffer.from("edge-history-pq-archiver/eh-pq-v1/payload-key", "utf8");
const MAX_RECORD = 1024 * 1024;
const MAX_IMAGE_RECORD = 16 * 1024 * 1024;
const SCRYPT = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

function b64(value) {
  return value.toString("base64");
}

function decode(value, length, name) {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${name}`);
  }
  const bytes = Buffer.from(value, "base64");
  if (b64(bytes) !== value || (length !== null && bytes.length !== length)) {
    throw new Error(`Invalid ${name}`);
  }
  return bytes;
}

function publicDer(key) {
  return key.export({ type: "spki", format: "der" });
}

function keyId(x, ml) {
  return crypto.createHash("sha256").update(publicDer(x)).update(publicDer(ml)).digest("hex");
}

function generateKeys(passphrase) {
  const x = crypto.generateKeyPairSync("x25519");
  const ml = crypto.generateKeyPairSync("ml-kem-768");
  const xPrivate = x.privateKey.export({ type: "pkcs8", format: "der" });
  const mlPrivate = ml.privateKey.export({ type: "pkcs8", format: "der" });
  const secret = Buffer.allocUnsafe(4 + xPrivate.length + mlPrivate.length);
  secret.writeUInt32BE(xPrivate.length);
  xPrivate.copy(secret, 4);
  mlPrivate.copy(secret, 4 + xPrivate.length);
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  let key;
  try {
    key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("edge-history-pq-archiver/private-keys/v1"));
    const encrypted = Buffer.concat([cipher.update(secret), cipher.final(), cipher.getAuthTag()]);
    return {
      publicKeys: {
        version: VERSION,
        x25519: b64(publicDer(x.publicKey)),
        mlKem768: b64(publicDer(ml.publicKey)),
        keyId: keyId(x.publicKey, ml.publicKey)
      },
      privateKeys: { version: VERSION, saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(encrypted) }
    };
  } finally {
    xPrivate.fill(0);
    mlPrivate.fill(0);
    secret.fill(0);
    if (key) key.fill(0);
  }
}

function parsePublic(value) {
  if (!value || value.version !== VERSION || typeof value.keyId !== "string") throw new Error("Invalid public key file");
  const x = crypto.createPublicKey({ key: decode(value.x25519, null, "X25519 public key"), type: "spki", format: "der" });
  const ml = crypto.createPublicKey({ key: decode(value.mlKem768, null, "ML-KEM public key"), type: "spki", format: "der" });
  if (x.asymmetricKeyType !== "x25519" || ml.asymmetricKeyType !== "ml-kem-768" || value.keyId !== keyId(x, ml)) {
    throw new Error("Invalid public key file");
  }
  return { x, ml, keyId: value.keyId };
}

function unlockPrivate(value, publicKeys, passphrase) {
  if (!value || value.version !== VERSION) throw new Error("Invalid private key file");
  const salt = decode(value.saltB64, 32, "private key salt");
  const iv = decode(value.ivB64, 12, "private key IV");
  const ciphertext = decode(value.ciphertextB64, null, "private key ciphertext");
  if (ciphertext.length <= 20 || ciphertext.length > MAX_RECORD) throw new Error("Invalid private key ciphertext");
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
  let secret;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from("edge-history-pq-archiver/private-keys/v1"));
    decipher.setAuthTag(ciphertext.subarray(-16));
    secret = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
    const xLength = secret.readUInt32BE();
    if (!xLength || xLength >= secret.length - 4) throw new Error("Invalid private keys");
    const x = crypto.createPrivateKey({ key: secret.subarray(4, 4 + xLength), type: "pkcs8", format: "der" });
    const ml = crypto.createPrivateKey({ key: secret.subarray(4 + xLength), type: "pkcs8", format: "der" });
    const pub = parsePublic(publicKeys);
    if (x.asymmetricKeyType !== "x25519" || ml.asymmetricKeyType !== "ml-kem-768" ||
        keyId(crypto.createPublicKey(x), crypto.createPublicKey(ml)) !== pub.keyId) {
      throw new Error("Private keys do not match public keys");
    }
    return { x, ml, keyId: pub.keyId };
  } finally {
    key.fill(0);
    if (secret) secret.fill(0);
  }
}

function metadata(record) {
  return Buffer.from(JSON.stringify({
    version: record.version,
    timestamp: record.timestamp,
    saltB64: record.saltB64,
    ivB64: record.ivB64,
    kemCiphertextB64: record.kemCiphertextB64,
    ephemeralPublicKeyB64: record.ephemeralPublicKeyB64,
    keyId: record.keyId,
    mode: record.mode
  }), "utf8");
}

function derive(xSecret, mlSecret, salt) {
  const ikm = Buffer.concat([xSecret, mlSecret]);
  try {
    return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, INFO, 32));
  } finally {
    ikm.fill(0);
  }
}

function seal(visit, publicKeys, encryptTimestamps = false, maxRecord = MAX_RECORD) {
  if (typeof encryptTimestamps !== "boolean") throw new Error("Invalid timestamp encryption setting");
  if (maxRecord !== MAX_RECORD && maxRecord !== MAX_IMAGE_RECORD) throw new Error("Invalid record size limit");
  const pub = parsePublic(publicKeys);
  const ephemeral = crypto.generateKeyPairSync("x25519");
  const xSecret = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: pub.x });
  let mlSecret;
  let key;
  let plaintext;
  try {
    const encapsulated = crypto.encapsulate(pub.ml);
    mlSecret = encapsulated.sharedKey;
    const salt = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const archiveTimestamp = new Date().toISOString();
    const record = {
      version: VERSION,
      timestamp: encryptTimestamps ? null : archiveTimestamp,
      saltB64: b64(salt),
      ivB64: b64(iv),
      kemCiphertextB64: b64(encapsulated.ciphertext),
      ephemeralPublicKeyB64: b64(publicDer(ephemeral.publicKey)),
      keyId: pub.keyId,
      mode: MODE
    };
    key = derive(xSecret, mlSecret, salt);
    plaintext = Buffer.from(JSON.stringify(encryptTimestamps ? { ...visit, archiveTimestamp } : visit), "utf8");
    if (plaintext.length > maxRecord / 2) throw new Error("Record is too large");
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(metadata(record));
    record.ciphertextB64 = b64(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
    return record;
  } finally {
    xSecret.fill(0);
    if (mlSecret) mlSecret.fill(0);
    if (key) key.fill(0);
    if (plaintext) plaintext.fill(0);
  }
}

function open(record, privateKeys, maxRecord = MAX_RECORD) {
  if (maxRecord !== MAX_RECORD && maxRecord !== MAX_IMAGE_RECORD) throw new Error("Invalid record size limit");
  if (!record || record.version !== VERSION || record.mode !== MODE || record.keyId !== privateKeys.keyId ||
      (record.timestamp !== null &&
        (typeof record.timestamp !== "string" || !Number.isFinite(Date.parse(record.timestamp))))) {
    throw new Error("Invalid or unsupported archive record");
  }
  const salt = decode(record.saltB64, 32, "salt");
  const iv = decode(record.ivB64, 12, "IV");
  const encapsulated = decode(record.kemCiphertextB64, 1088, "KEM ciphertext");
  const ephemeral = crypto.createPublicKey({ key: decode(record.ephemeralPublicKeyB64, null, "ephemeral key"), type: "spki", format: "der" });
  if (ephemeral.asymmetricKeyType !== "x25519") throw new Error("Invalid ephemeral key");
  const ciphertext = decode(record.ciphertextB64, null, "ciphertext");
  if (ciphertext.length < 16 || ciphertext.length > maxRecord) throw new Error("Invalid ciphertext");
  const xSecret = crypto.diffieHellman({ privateKey: privateKeys.x, publicKey: ephemeral });
  let mlSecret;
  let key;
  let plaintext;
  try {
    mlSecret = crypto.decapsulate(privateKeys.ml, encapsulated);
    key = derive(xSecret, mlSecret, salt);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(metadata(record));
    decipher.setAuthTag(ciphertext.subarray(-16));
    plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
    const visit = JSON.parse(plaintext.toString("utf8"));
    if (record.timestamp === null &&
        (typeof visit?.archiveTimestamp !== "string" || !Number.isFinite(Date.parse(visit.archiveTimestamp)))) {
      throw new Error("Missing encrypted archive timestamp");
    }
    return visit;
  } finally {
    xSecret.fill(0);
    if (mlSecret) mlSecret.fill(0);
    if (key) key.fill(0);
    if (plaintext) plaintext.fill(0);
  }
}

module.exports = { generateKeys, unlockPrivate, seal, open, parsePublic, MAX_RECORD, MAX_IMAGE_RECORD };
