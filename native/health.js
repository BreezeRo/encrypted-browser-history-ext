"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const { paths, readPublicKeys, archiveStatus } = require("./archive");
const { ArchiverError, classifyError } = require("./errors");

function checkCrypto() {
  let encapsulated;
  let decapsulated;
  let xSecret;
  let key;
  try {
    const x = crypto.generateKeyPairSync("x25519");
    const peer = crypto.generateKeyPairSync("x25519");
    xSecret = crypto.diffieHellman({ privateKey: x.privateKey, publicKey: peer.publicKey });
    const ml = crypto.generateKeyPairSync("ml-kem-768");
    encapsulated = crypto.encapsulate(ml.publicKey);
    decapsulated = crypto.decapsulate(ml.privateKey, encapsulated.ciphertext);
    if (!decapsulated.equals(encapsulated.sharedKey) || x.publicKey.asymmetricKeyType !== "x25519") {
      throw new Error("Cryptography self-test failed");
    }
    key = Buffer.from(crypto.hkdfSync("sha256", xSecret, crypto.randomBytes(32),
      Buffer.from("edge-history-pq-archiver/health-check"), 32));
    const cipher = crypto.createCipheriv("aes-256-gcm", key, crypto.randomBytes(12));
    cipher.final();
    cipher.getAuthTag();
  } catch (error) {
    throw new ArchiverError("cryptoUnavailable", error);
  } finally {
    if (encapsulated) encapsulated.sharedKey.fill(0);
    if (decapsulated) decapsulated.fill(0);
    if (xSecret) xSecret.fill(0);
    if (key) key.fill(0);
  }
}

function checkArchive(directory) {
  let dirStat;
  try {
    dirStat = fs.statSync(directory);
  } catch (error) {
    throw classifyError(error, error.code === "ENOENT" ? "archiveDirectoryMissing" : "archiveFailed");
  }
  if (!dirStat.isDirectory()) throw new ArchiverError("archivePathInvalid");
  fs.accessSync(directory, fs.constants.W_OK);
  for (const kind of ["history", "bookmarks"]) {
    const status = archiveStatus(directory, kind);
    if (!status.archiveExists) continue;
    const fd = fs.openSync(status.archivePath, "r+");
    try {
      const size = fs.fstatSync(fd).size;
      if (size > 0) {
        const lastByte = Buffer.alloc(1);
        if (fs.readSync(fd, lastByte, 0, 1, size - 1) !== 1 || lastByte[0] !== 10) {
          throw new ArchiverError("archiveIncomplete");
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

function checkLock(directory) {
  const files = paths(directory);
  for (const lockPath of [files.lock, files.bookmarksLock]) {
    try {
      fs.statSync(lockPath);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new ArchiverError("archiveLockBusy");
  }
}

function healthCheck(directory) {
  const checks = [
    ["crypto", checkCrypto],
    ["publicKeys", () => readPublicKeys(directory)],
    ["archive", () => checkArchive(directory)],
    ["lock", () => checkLock(directory)]
  ].map(([id, check]) => {
    try {
      check();
      return { id, ok: true };
    } catch (error) {
      const classified = classifyError(error);
      console.error(`Health check ${id}:`, error);
      return { id, ok: false, errorCode: classified.code };
    }
  });
  return { protocolVersion: 1, checks };
}

module.exports = { healthCheck };
