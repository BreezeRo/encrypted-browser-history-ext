# Edge History PQ Archiver

A Windows/Edge extension sends each top-level navigation to a local native host immediately. The host seals it and appends one JSON record to an archive outside the Edge profile. An external CLI reads the archive; the extension has no decryption interface or private key.

## Requirements and setup

1. Install Node.js 24.20 or newer with OpenSSL ML-KEM support. Keep Node and this project at their installed paths: the native host launcher refers to both by absolute path.
2. In PowerShell, from this project directory, create a keypair:

   ```powershell
   node .\native\cli.js init
   ```

   Enter and confirm a strong passphrase interactively. Back up both `%LOCALAPPDATA%\EdgeHistoryPQArchive\private-keys.json` and `public-keys.json` securely, along with the passphrase. Losing them makes the archive unreadable. Initialization never overwrites existing keys.
3. Open `edge://extensions`, enable Developer mode, select **Load unpacked**, and choose the `extension` directory in this project. Copy its extension ID.
4. Register the native host for that exact ID:

   ```powershell
   node .\native\cli.js install YOUR_EXTENSION_ID
   ```

   This writes a launcher and host manifest in `%LOCALAPPDATA%\EdgeHistoryPQArchive` and registers the manifest under the current user's `HKCU\Software\Microsoft\Edge\NativeMessagingHosts` registry key. Run it again if the extension ID or project/Node path changes. The launcher paths cannot contain `%`, quotes, or newlines.
5. Reload the extension after updating its files or permissions, pin it, and navigate to a page. Click its toolbar icon to open Management (also available through extension options). An `!` badge indicates a capture or management-storage failure; an `OFF` badge indicates paused capture.

Keep Edge history wipe-on-close enabled and sync disabled. The extension records future top-level navigation commits and History API updates for single-page apps; it does not import existing history. History API events use the `history_state` transition type and can include repeat visits to the same URL. Subframes and fragment-only changes that do not produce a History API update are excluded. InPrivate access is disabled by the manifest, so Edge excludes InPrivate navigation events. Capture uses the navigation event directly, without requiring the tab to remain available for inspection. URLs (including query strings, fragments, and potentially sensitive parameters), visit times, and transition types are included. Browser restrictions can prevent observation of some pages.

### Avoid leaving an unencrypted history copy

For the intended privacy benefit, disable the browser's native history recording where supported, or configure it to clear **browsing history every time the browser closes**. In Edge, look in Settings for **Choose what to clear every time you close the browser**, enable browsing-history clearing, and keep history sync off. If automatic clearing is unavailable, clear native history manually and regularly.

The extension does **not** disable, encrypt, or delete Edge's own history. Leaving that plaintext copy intact largely defeats the archive's history-confidentiality benefit, even though the archive itself remains encrypted. Wipe-on-close leaves history accessible during the session and is not a guarantee of secure erasure from backups or disk. InPrivate is not a substitute for this setup: the collector deliberately excludes InPrivate visits.

## Management page

Management includes an enable/pause capture setting, reliability warnings, and the latest 100 diagnostic entries. Capture is enabled by default; pausing affects new visits, not requests already sent to the native host. Missed visits are not recovered when capture resumes.

The Stored pages counter increments only after the native host confirms a successful append, including repeat visits. It persists locally and updates on the management page without scanning the archive. Tracking starts at zero when this feature is first installed; older archive records are excluded. Opening or refreshing management asks the native host to check filesystem metadata: confirmed absence resets the count. A recreated or replaced file gets a new identity, so subsequent confirmations count against that file, starting at one. Host connection failures, permission errors, and invalid status responses do not reset the count; the page displays the failed check while keeping saved settings and diagnostics accessible. Truncation of the same file is not detected by this metadata check.

When an acknowledgment reports a different file identity, the collector rechecks the current archive before adopting it. A delayed acknowledgment for an older or missing file produces a warning rather than reverting the current identity or incrementing its count.

Clearing logs or pausing capture does not reset the count unless the archive is also confirmed missing. Clearing extension data resets it without deleting the archive. Interrupted confirmations or local storage failures can cause undercounting; this is not an authoritative archive total.

The page also displays the archive path reported by the native host during status checks or successful appends.

**Encrypt archive timestamps** is on by default for new installations and previously unset settings; explicitly saved choices are preserved. Visit timestamps are always encrypted; this setting additionally replaces the new record's visible envelope `timestamp` with `null` and includes the actual sealing time as `archiveTimestamp` inside the encrypted payload. The updated reader accepts both forms and returns `archiveTimestamp` for timestamp-encrypted records. Existing records are not rewritten, and requests already sent keep their original setting. Diagnostics, filesystem metadata, record order, and live activity can still reveal timing.

Reload the extension after updating. The installed launcher uses this project's native host directly, so no re-registration is needed when its path is unchanged. Timestamp-encrypted visits use the distinct `visit-private-timestamps` message type: older hosts reject it rather than silently writing visible timestamps. Use the updated reader for archives containing these records.

Only the capture/timestamp settings, stored page count, last reported archive path/file identity, and diagnostic timestamps/codes persist in `chrome.storage.local`. No plaintext visit payloads, URLs, raw native error messages, passwords, or keys are stored there. Diagnostics survive ordinary browser restarts but can be removed by extension/browser data clearing; they are not an audit log or proof that all visits were archived. Native failures use fixed, URL-free descriptions. Check the native host/service worker console for deeper troubleshooting.

Diagnostics distinguish unregistered/forbidden native hosts, startup failures, missing or invalid public keys, missing crypto support, permission denial, full disks, busy locks, and incomplete archives. Unknown or older-host failures retain a generic description; raw native error text is never persisted by the extension.

Native requests have a 10-second response timeout. A timed-out visit may already have been appended: the collector does not automatically retry or count a late response. The timeout stops waiting; it does not guarantee termination of the native process or cancel a disk write. Status-check timeouts leave the saved counter intact and keep management settings accessible.

Refresh updates the page; Clear logs removes diagnostic entries and acknowledges the error badge without repairing failures. Settings changes and storage failures are reported on the page. If management storage cannot be loaded, capture stops rather than assuming settings. The warnings cannot verify Edge wipe-on-close or sync settings. Archive paths, cryptography, key management, and decryption remain outside Edge.

After updating, old tab-inspection errors remain in diagnostics until cleared. Reload the extension to activate the updated collector, clear those historical entries, and navigate to a new page to check capture.

### Setup health check

Select **Run health check** in Management to verify native host connectivity/protocol, compiled X25519/ML-KEM/AES support, recipient public keys, archive access, and lock availability. It does not write a test visit, create the archive, unlock private keys, or remove a lock. It examines file metadata and, for an existing archive, only its last byte to check for an incomplete record; it does not decrypt or count records.

The result is a point-in-time check, not a guarantee of disk capacity, future writes, correct browser privacy settings, or an entirely valid archive. A busy lock can belong to an active writer; do not remove it while hosts are running.

For the local crypto/file checks outside Edge:

```powershell
node .\native\cli.js doctor
```

This prints structured check results and exits nonzero if any check fails. Native host registration/connectivity is tested by the management page, not this direct CLI command.

## Read the archive

Close Edge and wait for its native hosts to exit, then run:

```powershell
node .\native\cli.js read
```

Enter the passphrase at the terminal. Decrypted visits are printed as JSON Lines to standard output; redirecting it creates a **plaintext** file. The reader stops on an invalid, unauthenticated, or incomplete record. Read with Edge closed to avoid racing an append.

The archive is `%LOCALAPPDATA%\EdgeHistoryPQArchive\archive.jsonl`.

## Encryption design and quantum resistance

### Hybrid sealing

The native host uses Node's `node:crypto` API backed by compiled OpenSSL cryptography, including ML-KEM. Cryptography is not implemented in the extension or replaced with a JavaScript/password-based imitation of a post-quantum KEM.

Each visit is sealed independently:

1. Generate a fresh ephemeral **X25519** keypair and derive a 32-byte shared secret using the recipient's X25519 public key.
2. Encapsulate to the recipient's **ML-KEM-768** public key, producing a second 32-byte shared secret and a 1,088-byte KEM ciphertext.
3. Concatenate the two fixed-length secrets, in X25519-then-ML-KEM order. **HKDF-SHA-256** derives a 32-byte payload key using a fresh 32-byte random salt and the domain-separated info string `edge-history-pq-archiver/eh-pq-v1/payload-key`.
4. Encrypt the JSON visit using **AES-256-GCM**, a fresh 12-byte random nonce, and a 16-byte authentication tag. The envelope metadata is authenticated as additional authenticated data (AAD).
5. Append the sealed record, flush it to disk, and clear accessible secret/plaintext buffers on a best-effort basis. No payload key or ephemeral private key is intentionally written to disk.

The external reader needs both recipient private keys to reconstruct the shared secrets and authenticate/decrypt the payload. The collector and native sealer need only the public keys; the passphrase and private keys are never sent through Edge.

### What makes it quantum-resistant?

**X25519 alone is not post-quantum.** A sufficiently capable quantum computer running Shor's algorithm could defeat its elliptic-curve security. The post-quantum component here is **ML-KEM-768**, a lattice-based key-encapsulation mechanism standardized in [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final). Its security relies on problems currently believed to resist both classical and quantum attacks.

Combining the classical and post-quantum secrets provides defense in depth: the intent is to preserve confidentiality when one component is broken but the other shared secret remains hidden, assuming the HKDF combination and authenticated encryption remain secure. Their advertised security strengths are not added together. This project's hybrid construction has not undergone an independent cryptographic audit.

This is intended to reduce **harvest-now, decrypt-later** risk: an attacker who copies an archive today should not gain its plaintext merely by later breaking X25519, while ML-KEM and the symmetric cryptography remain secure. AES-256 supplies additional margin against theoretical quantum key search, but this does **not** mean the complete system has 256-bit quantum security.

Post-quantum resistance is a security assumption, not a guarantee of being "quantum-proof." It depends on sound algorithms, implementations, randomness, key protection, and future cryptanalysis. Using a NIST-standardized algorithm does not make this project or its Node/OpenSSL installation FIPS-validated.

### Envelope and visible metadata

Records use version `eh-pq-v1` and mode `X25519+ML-KEM-768/HKDF-SHA-256/AES-256-GCM`.

| Field | Contents |
| --- | --- |
| `version`, `mode` | Format and algorithm identifiers |
| `timestamp` | Visible sealing time, or `null` when timestamp encryption is enabled |
| `saltB64`, `ivB64` | Base64-encoded HKDF salt and GCM nonce |
| `kemCiphertextB64` | ML-KEM encapsulation ciphertext |
| `ephemeralPublicKeyB64` | Ephemeral X25519 public key in DER/SPKI format |
| `keyId` | SHA-256 identifier of the recipient public key pair |
| `ciphertextB64` | Base64-encoded encrypted payload followed by the GCM tag |

All listed metadata except `ciphertextB64` is included in AAD; GCM authenticates the encrypted payload as well. Altering authenticated fields causes decryption to fail. Unsupported algorithms/versions and invalid records are rejected rather than falling back to weaker encryption.

URLs, visit times, and transition types are inside the encrypted payload. With timestamp encryption enabled (the default for unset settings), the sealing time is also encrypted as `archiveTimestamp`. Public envelope fields, ciphertext lengths, record order/count, filesystem metadata, and local diagnostics still leak some information. Base64 is an encoding, not additional encryption.

GCM authentication is **not a digital signature** or proof that a record came from this collector: anyone possessing the public keys can create a new valid sealed record. There is no authenticated archive-wide chain preventing whole-record deletion, reordering, or rollback.

### Private key protection

The private key file contains both recipient private keys encrypted with AES-256-GCM. Its 32-byte encryption key is derived from the interactively entered passphrase using **scrypt** (`N = 131072`, `r = 8`, `p = 1`) and a fresh 32-byte salt; the file also uses a fresh 12-byte nonce and a 16-byte tag. Private-key encryption has a separate AAD domain: `edge-history-pq-archiver/private-keys/v1`.

The passphrase does not contribute to the archive's hybrid KEM and is not a substitute for ML-KEM. It protects the stored private keys against offline guessing; weak or reused passphrases remain a weak point despite AES-256 and post-quantum sealing. Keep a strong passphrase and secure backups, and protect the public key file against replacement.

Fresh per-record keys do **not** provide forward secrecy against later compromise of the recipient private key pair: those keys can decrypt earlier records too. An attacker who obtains the private keys, guesses the key-file passphrase, or compromises the unlocked reader can bypass the intended protection. This is at-rest/post-session protection, not a defense against a compromised live system.

## Reliability and security limits

- Immediate sealing minimizes, but cannot eliminate, lost visits: Edge or Windows can terminate the extension or native process before an append completes. Failures are not queued or retried. Very long URLs are rejected. There is no guarantee that a final visit survives browser shutdown.
- The host serializes concurrent writers using an exclusive lock and flushes each append to disk before reporting success. If a host is forcibly killed, `archive.lock` may remain. Close Edge, ensure all archiver native processes have exited, and remove that specific lock file before resuming. Never remove an active lock.
- An incomplete last record stops both reading and subsequent appends. Preserve the archive and restore a valid backup or repair it deliberately before resuming. Make independent backups of the archive and keys.
- Append-only describes normal host behavior, not enforced access control or tamper-evident logging. An attacker with filesystem access can delete, truncate, reorder, replace, or roll back entire records or key files without necessarily being detected. Records may be appended in a different order than their navigation timestamps.
- This protects against offline access to a properly protected archive, not live compromise, malicious extensions, a compromised Node installation, or access to the reader while unlocked. Protect the public key and project files against replacement, and restrict Windows account and file access. JavaScript and OpenSSL can retain copies of secrets; buffer clearing is best effort, not guaranteed zeroization.
- Key rotation and multi-user access are not implemented. Reinitializing keys does not make old records readable under new keys.

## Tests

```powershell
npm test
```
