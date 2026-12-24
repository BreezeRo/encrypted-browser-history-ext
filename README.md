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

Keep Edge history wipe-on-close enabled and sync disabled. The extension records future top-level navigation commits only; it does not import existing history. InPrivate access is disabled by the manifest, so Edge excludes InPrivate navigation events. Capture uses the navigation event directly, without requiring the tab to remain available for inspection. URLs (including query strings, fragments, and potentially sensitive parameters), visit times, and transition types are included. Browser restrictions can prevent observation of some pages.

## Management page

Management includes an enable/pause capture setting, reliability warnings, and the latest 100 diagnostic entries. Capture is enabled by default; pausing affects new visits, not requests already sent to the native host. Missed visits are not recovered when capture resumes.

The Stored pages counter increments only after the native host confirms a successful append, including repeat visits. It persists locally and updates on the management page without scanning the archive. Tracking starts at zero when this feature is first installed; older archive records are excluded. Opening or refreshing management asks the native host to check filesystem metadata: confirmed absence resets the count. A recreated or replaced file gets a new identity, so subsequent confirmations count against that file, starting at one. Host connection failures, permission errors, and invalid status responses do not reset the count; the page displays the failed check while keeping saved settings and diagnostics accessible. Truncation of the same file is not detected by this metadata check.

Clearing logs or pausing capture does not reset the count unless the archive is also confirmed missing. Clearing extension data resets it without deleting the archive. Interrupted confirmations or local storage failures can cause undercounting; this is not an authoritative archive total.

The page also displays the archive path reported by the native host during status checks or successful appends.

**Encrypt archive timestamps** is on by default for new installations and previously unset settings; explicitly saved choices are preserved. Visit timestamps are always encrypted; this setting additionally replaces the new record's visible envelope `timestamp` with `null` and includes the actual sealing time as `archiveTimestamp` inside the encrypted payload. The updated reader accepts both forms and returns `archiveTimestamp` for timestamp-encrypted records. Existing records are not rewritten, and requests already sent keep their original setting. Diagnostics, filesystem metadata, record order, and live activity can still reveal timing.

Reload the extension after updating. The installed launcher uses this project's native host directly, so no re-registration is needed when its path is unchanged. Timestamp-encrypted visits use the distinct `visit-private-timestamps` message type: older hosts reject it rather than silently writing visible timestamps. Use the updated reader for archives containing these records.

Only the capture/timestamp settings, stored page count, last reported archive path/file identity, and diagnostic timestamps/codes persist in `chrome.storage.local`. No plaintext visit payloads, URLs, raw native error messages, passwords, or keys are stored there. Diagnostics survive ordinary browser restarts but can be removed by extension/browser data clearing; they are not an audit log or proof that all visits were archived. Native failures use fixed, URL-free descriptions. Check the native host/service worker console for deeper troubleshooting.

Refresh updates the page; Clear logs removes diagnostic entries and acknowledges the error badge without repairing failures. Settings changes and storage failures are reported on the page. If management storage cannot be loaded, capture stops rather than assuming settings. The warnings cannot verify Edge wipe-on-close or sync settings. Archive paths, cryptography, key management, and decryption remain outside Edge.

After updating, old tab-inspection errors remain in diagnostics until cleared. Reload the extension to activate the updated collector, clear those historical entries, and navigate to a new page to check capture.

## Read the archive

Close Edge and wait for its native hosts to exit, then run:

```powershell
node .\native\cli.js read
```

Enter the passphrase at the terminal. Decrypted visits are printed as JSON Lines to standard output; redirecting it creates a **plaintext** file. The reader stops on an invalid, unauthenticated, or incomplete record. Read with Edge closed to avoid racing an append.

The archive is `%LOCALAPPDATA%\EdgeHistoryPQArchive\archive.jsonl`. Each record uses fresh X25519 ephemeral keys, ML-KEM-768 encapsulation, a random salt for HKDF-SHA-256, and AES-256-GCM with a fresh nonce. The version, recipient key ID, algorithms, salt, nonce, KEM material, and envelope timestamp (or `null` when encrypted) are authenticated but visible. The private key file is protected using scrypt and AES-256-GCM; its passphrase is never passed through the extension or persisted in settings.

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
