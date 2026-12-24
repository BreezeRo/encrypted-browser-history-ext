"use strict";

const MESSAGES = {
  visitInvalid: "The native host rejected an invalid visit.",
  bookmarkInvalid: "The native host rejected an invalid bookmark. Use an HTTP(S) URL and a title of at most 4096 UTF-8 bytes.",
  sessionInvalid: "The native host rejected an invalid session. Save 1-200 ordered HTTP(S) tabs with titles of at most 4096 UTF-8 bytes.",
  clipInvalid: "The native host rejected an invalid clip. Use HTTP(S) sources and selected text of at most 256 KiB.",
  imageInvalid: "The native host rejected an invalid or oversized PNG image clip.",
  archiveSegmentMissing: "An archive segment is missing or incorrectly numbered. Restore the complete set outside Edge.",
  archiveRotationLimit: "The archive segment numbering limit was reached. Preserve the archives and configure a new installation outside Edge.",
  publicKeysMissing: "Public keys are missing. Run key initialization outside Edge.",
  publicKeysInvalid: "Public keys are invalid. Restore the correct public key file.",
  cryptoUnavailable: "Required X25519, ML-KEM-768, or AES-256-GCM support is unavailable.",
  archivePermissionDenied: "Archive or key-file access was denied. Check Windows file permissions.",
  archiveDiskFull: "The archive could not be written because the disk or quota is full.",
  archiveLockBusy: "The archive lock is busy. Close Edge and check for a stale lock before removing it.",
  archiveIncomplete: "The archive has an incomplete last record. Preserve it and repair or restore it outside Edge.",
  archivePathInvalid: "The archive path is not a regular file.",
  archiveDirectoryMissing: "The archive directory is missing. Complete native host setup.",
  archiveFailed: "The native host could not complete the archive operation."
};

class ArchiverError extends Error {
  constructor(code, cause) {
    super(MESSAGES[code], cause ? { cause } : undefined);
    this.code = code;
  }
}

function classifyError(error, fallback = "archiveFailed") {
  if (error instanceof ArchiverError) return error;
  const code = ["EACCES", "EPERM"].includes(error.code) ? "archivePermissionDenied" :
    ["ENOSPC", "EDQUOT"].includes(error.code) ? "archiveDiskFull" : fallback;
  return new ArchiverError(code, error);
}

module.exports = { ArchiverError, classifyError };
