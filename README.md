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
5. Reload the extension after updating its files or permissions, pin it, and navigate to a page. Click its toolbar icon for bookmarks, window snapshots, and image clips; select **Manage** for settings and diagnostics (also available through extension options). An `!` badge indicates an archiver or management-storage failure; an `OFF` badge indicates paused history capture. `tabs` permits explicit window snapshots to include tab titles and URLs; `contextMenus`, `scripting`, and `activeTab` enable selected-text and visible-tab image clips. The extension has no browser decryption permission.

Keep Edge history wipe-on-close enabled and sync disabled. The extension records future top-level navigation commits and History API updates for single-page apps; it does not import existing history. History API events use the `history_state` transition type and can include repeat visits to the same URL. Subframes and fragment-only changes that do not produce a History API update are excluded. InPrivate access is disabled by the manifest, so Edge excludes InPrivate navigation events. Capture uses the navigation event directly, without requiring the tab to remain available for inspection. URLs (including query strings, fragments, and potentially sensitive parameters), visit times, and transition types are included. Browser restrictions can prevent observation of some pages.

### Avoid leaving an unencrypted history copy

For the intended privacy benefit, disable the browser's native history recording where supported, or configure it to clear **browsing history every time the browser closes**. In Edge, look in Settings for **Choose what to clear every time you close the browser**, enable browsing-history clearing, and keep history sync off. If automatic clearing is unavailable, clear native history manually and regularly.

The extension does **not** disable, encrypt, or delete Edge's own history. Leaving that plaintext copy intact largely defeats the archive's history-confidentiality benefit, even though the archive itself remains encrypted. Wipe-on-close leaves history accessible during the session and is not a guarantee of secure erasure from backups or disk. InPrivate is not a substitute for this setup: the collector deliberately excludes InPrivate visits.

## Management page

Management includes an enable/pause capture setting, reliability warnings, and the latest 100 diagnostic entries. Capture is enabled by default; pausing affects new visits, not requests already sent to the native host. Missed visits are not recovered when capture resumes.

The history counter increments only after the native host confirms a successful append, including repeat visits. It persists locally and updates on the management page without scanning the archive. Tracking starts at zero when this feature is first installed; older records are excluded. Opening or refreshing management checks filesystem metadata: confirmed absence or replacement of tracked segments resets the count; normal rotation does not. Host connection failures, permission errors, and invalid status responses do not reset it. Truncation of the same file is not detected by this metadata check.

Counts span retained segments. When an acknowledgment reports a different file identity, the collector rechecks the archive set before adopting it. A delayed acknowledgment for a retained earlier segment is counted without reverting the active path; one for a removed or replaced segment produces a warning instead. Normal rotation preserves totals; missing/replaced tracked segments reset them.

Clearing logs or pausing capture does not reset the count unless the archive is also confirmed missing. Clearing extension data resets it without deleting the archive. Interrupted confirmations or local storage failures can cause undercounting; this is not an authoritative archive total.

Management shows history, bookmark, text clip, and image clip totals separately, with compact capture/timestamp controls and visible diagnostics. Expand **Files & count details** for their archive paths, **Setup checks** for troubleshooting, or **Privacy & reliability** for limitations. The browser-history wipe-on-close/sync-off reminder stays visible.

**Encrypt archive timestamps** is on by default for new installations and previously unset settings; explicitly saved choices are preserved. Visit timestamps are always encrypted; this setting additionally replaces the new record's visible envelope `timestamp` with `null` and includes the actual sealing time as `archiveTimestamp` inside the encrypted payload. The updated reader accepts both forms and returns `archiveTimestamp` for timestamp-encrypted records. Existing records are not rewritten, and requests already sent keep their original setting. Diagnostics, filesystem metadata, record order, and live activity can still reveal timing.

Reload the extension after updating. The installed launcher uses this project's native host directly, so no re-registration is needed when its path is unchanged. Timestamp-encrypted visits use the distinct `visit-private-timestamps` message type: older hosts reject it rather than silently writing visible timestamps. Use the updated reader for archives containing these records.

Only the capture/timestamp settings, plaintext domain exclusion rules, separate history/bookmark/clip/image counts, reported archive paths/segment identities, and diagnostic timestamps/codes persist in `chrome.storage.local`. No plaintext visit payloads, URLs, raw native error messages, passwords, or keys are stored there. Diagnostics survive ordinary browser restarts but can be removed by extension/browser data clearing; they are not an audit log or proof that all visits were archived. Native failures use fixed, URL-free descriptions. Check the native host/service worker console for deeper troubleshooting.

Diagnostics distinguish unregistered/forbidden native hosts, startup failures, missing or invalid public keys, missing crypto support, permission denial, full disks, busy locks, and incomplete archives. Unknown or older-host failures retain a generic description; raw native error text is never persisted by the extension.

Native requests have a 10-second response timeout. A timed-out visit may already have been appended: the collector does not automatically retry or count a late response. The timeout stops waiting; it does not guarantee termination of the native process or cancel a disk write. Status-check timeouts leave the saved counter intact and keep management settings accessible.

Refresh updates the page; Clear logs removes diagnostic entries and acknowledges the error badge without repairing failures. Settings changes and storage failures are reported on the page. If management storage cannot be loaded, capture stops rather than assuming settings. The warnings cannot verify Edge wipe-on-close or sync settings. Archive paths, cryptography, key management, and decryption remain outside Edge.

After updating, old tab-inspection errors remain in diagnostics until cleared. Reload the extension to activate the updated collector, clear those historical entries, and navigate to a new page to check capture.

## Encrypted bookmarks

Click the extension icon on a regular HTTP(S) page, optionally edit the title, and select **Save encrypted bookmark**. The compact popup shows the saved bookmark count, reports success only after a confirmed flushed append and local counter update, and provides **Manage** access. Expand **File & reader** for the bookmark archive path and CLI command. It refuses InPrivate/browser-internal pages and detects when the selected page changed after the popup opened. Titles are limited to 1024 characters in the popup and 4096 UTF-8 bytes by the native host.

Bookmarks are saved to `%LOCALAPPDATA%\EdgeHistoryPQArchive\bookmarks.jsonl`, with their own `bookmarks.lock`, using the same recipient public keys and hybrid encryption as history. The encrypted payload contains `kind: "bookmark"`, title, URL, and creation time. The shared **Encrypt archive timestamps** setting controls whether the envelope's sealing time is also encrypted. Existing history records and the history counter are unchanged; manual bookmark saves remain available when automatic history capture is paused.

This is a **save-only** popup: it does not list/decrypt saved bookmarks or create entries in Edge's native bookmark store. Page/title data exists transiently during the save but is not persisted in `chrome.storage.local`. No passwords or private keys enter Edge. Duplicate saves are separate append-only records; editing/deleting saved bookmarks and importing existing browser bookmarks are not implemented.

The bookmark counter persists locally and increments only after confirmed appends. It starts at zero when introduced, excludes older records, and never scans the archive. Opening the popup or refreshing Management checks bookmark file metadata: confirmed absence or replacement resets only the bookmark count. Connection/permission errors preserve it and show a failed check. Delayed confirmations for older files do not revert the current count. Pausing, changing settings, and clearing logs preserve the counters.

If an append is confirmed but its file/count cannot be verified or persisted, the popup reports that explicitly and disables another save in that session to avoid duplicate retries. A counter is not an authoritative record total; clearing extension data, missed acknowledgments, and same-file truncation have the same limitations as the history counter. Session confirmations report only that an append was flushed; they do not prove the archive remains present afterward.

Read saved bookmarks from an external terminal:

```powershell
node .\native\cli.js read-bookmarks
```

Enter the same key-file passphrase interactively. Decrypted bookmarks are printed as JSON Lines; output redirection creates a plaintext copy. Back up the bookmarks file alongside the history archive and both key files. Close Edge before reading either archive. A timeout means a bookmark may already have been written; the popup does not retry automatically or allow another save after an uncertain timeout in that popup session.

## Tab-session snapshots

Select **Save window snapshot** in the popup to save eligible HTTP(S) tabs in that popup's window. The encrypted session contains the capture time and each tab's title, URL, tab-strip index, and pinned state. InPrivate and browser-internal tabs are skipped, with their number reported; no inaccessible-tab URL is saved. Snapshots work while history capture is paused and are not affected by history exclusions.

Snapshots are point-in-time tab metadata, not saved page contents, browser session cookies, or guaranteed recovery of unsaved forms. Up to 200 eligible tabs can be saved per snapshot; titles are limited to 4096 UTF-8 bytes and the combined payload to below 512 KiB. Oversized snapshots fail rather than silently dropping eligible tabs. No restore/decryption UI is added in Edge.

Read them externally with `node .\native\cli.js read-sessions`. If a save times out, it may already have been written; the popup disables another snapshot attempt in that session. An append confirmed while its diagnostics cannot be saved is also reported as uncertain.

## Selected-text clips

Select text on an HTTP(S) page and choose **Save encrypted clip** from its right-click menu. The encrypted clip contains the selected text, source URL, containing page URL, page title, and capture time. For HTTP(S) frames, the source is the frame URL. A fresh tab check and an explicit, one-shot frame script verify the page, frame, and selected text before saving. If a browser truncates the context-menu selection or denies access to a cross-origin frame, the selection changes, or the click is in an editable field, the clip is rejected rather than silently saving partial text. Clips work while history capture is paused and are not affected by history exclusions.

Selected text is limited to 256 KiB in UTF-8, titles to 4096 UTF-8 bytes, and the combined payload to below 512 KiB. Confirmed saves show a six-second **Encrypted text clip saved.** notice in the selected frame, using the same appearance as image-save notices. Clip successes/errors appear in Management diagnostics. If the page changes or blocks the notice after a save, diagnostics report the notice failure; the saved clip and count are unchanged, so do not save again just to get a notice. A successful save may show an `OK` badge when history is active and no errors are logged; failures show `!`. A timeout does not cancel a possible append: inspect diagnostics before manually retrying. There are no automatic retries.

Read clips externally with `node .\native\cli.js read-clips`. Neither selected text nor session tab data is persisted in extension storage.

The clip count in Management starts at zero when introduced; existing clips are not reconstructed. It increments only after a confirmed append and successful local tracking, without scanning records. Refreshing Management checks clip archive metadata: confirmed missing or replaced tracked segments reset only this count, normal rotation preserves it, and failed checks leave it unchanged. Interrupted confirmations, extension-data clearing, and same-file truncation have the same limitations as the history counter. If an appended clip's count cannot be verified or saved, diagnostics report the uncertainty; check before retrying.

## Encrypted image clips

On a regular HTTP(S) page, choose **Crop encrypted image** from the page's right-click menu or the extension popup. The right-click action also works over images, links, selected text, and media; it starts a visible-tab crop, not a download of the clicked image. Drag across the visible page, in either direction; press Escape to cancel. Keep the tab and window focused and do not scroll or resize while selecting. A notification and Management diagnostics report success or failure; menu-start failures appear in diagnostics and the `!` badge. The selector expires after one minute. InPrivate and browser-internal pages are excluded.

If the selector cannot start, reload the extension and the page, then check that Edge allows the extension to access that site. Some browser-protected pages do not permit extension scripts.

The browser briefly captures the **entire visible tab in memory**; only the selected rectangle is cropped and sent to the native host. Neither the screenshot nor the crop is saved as plaintext by the extension. Live page content may change while capturing, and page/browser restrictions or a changed tab, viewport, or scroll position can cause capture to fail. The selection overlay is removed before capturing. Image clips are explicit saves: they work while history is paused and ignore history exclusions.

Images are lossless PNGs, limited to 16 million pixels and 6 MiB minus 4096 bytes; oversized crops are rejected without rescaling or recompression. Each encrypted record includes the PNG, original page URL and title, capture time, and pixel dimensions. The timestamp setting also applies to the envelope. A separate local Image clips counter starts at zero and follows the same confirmed-append, rotation, missing/replaced-file, and failure rules as the text clip counter.

Read externally with `node .\native\cli.js read-images`. Output is JSON Lines with `imageB64` containing the PNG. To extract the first image as a **plaintext file**, explicitly run:

```powershell
node .\native\cli.js read-images | Out-File -FilePath .\image-records.jsonl -Encoding utf8 -NoClobber
$record = Get-Content .\image-records.jsonl | Select-Object -First 1 | ConvertFrom-Json
$bytes = [Convert]::FromBase64String($record.imageB64)
$file = [System.IO.File]::Open((Join-Path (Get-Location).Path "image.png"), [System.IO.FileMode]::CreateNew)
try { $file.Write($bytes, 0, $bytes.Length) } finally { $file.Dispose() }
```

Both output files contain plaintext; secure or remove them separately when finished. `CreateNew` refuses to overwrite an existing image. A timed-out save may already be in the archive; no automatic retry is made.

## Separate local archive browser

The gallery is an **external reader**, not an extension page. The extension remains write-only and has no gallery connection, reader keys, password field, or decryption permissions.

```powershell
node .\native\cli.js gallery
```

Enter your archive passphrase **in the terminal**. The reader authenticates all existing archive types, then prints a random loopback URL and a one-time code. Open that URL and enter the code in its login form. Neither the passphrase nor private keys enter the browser; the access code is not placed in a URL. Keep the terminal and code private.

The read-only browser has **History**, **Favorites**, **Clips**, **Sessions**, and **Images** tabs, with 12 records per page and snapshot totals independent of the extension's counters. Missing archive types appear empty; images are not required to start it.

Search titles/URLs, clip previews (the first 240 characters), and session tab titles/URLs. Filter capture dates using inclusive **From/To UTC days**, sort by newest, oldest, site, or title, and optionally group by site. Grouping uses the URL hostname; mixed-site sessions are grouped as **Multiple sites**, and groups can span pages. Expand **Read full clip** or **Show tabs** to decrypt complete records on demand. Images keep their existing gallery layout.

There is no automatic site loading, remote favicon fetching, edit, deletion, or export action. **Open site** is available only for HTTP(S) addresses and asks for confirmation: opening it creates fresh browsing activity. It opens a separate tab without an opener or referrer. Browser extensions and sync may still observe that new browsing activity.

Select **Lock & exit**, close/navigate away from the gallery tab, or press **Ctrl+C** in the terminal to stop the reader. It also stops after **5 minutes without gallery navigation** or **30 minutes total**, including time waiting for login. After locking, restart the command and unlock again. Reloading the gallery is not a way to resume a session.

### Isolation and limitations

- The server binds only to `127.0.0.1` on a random port. A single-use random code grants an in-memory authorization token; authenticated fetches and host/origin/fetch-site checks prevent cross-site access. No authentication cookie is used, avoiding cookie sharing across loopback ports. There is no CORS access, embedding, external script, or external network dependency.
- Responses use `Cache-Control: no-store`, a restrictive content security policy, and no-referrer headers. The page uses no local storage, IndexedDB, service worker, or persistent thumbnail cache. Startup decrypts each complete record to authenticate it and extract metadata, discarding full clip/image data afterward; this can take time for large archives. Metadata, clip previews, and searchable session-tab metadata are retained in reader memory. Requested details/images are decrypted again; images use temporary blob URLs, revoked when clearing the view, not exported to disk.
- The reader opens archives read-only and indexes a fixed snapshot of all retained segments. New captures require restarting the reader. Missing segments, incomplete tails, invalid records in any existing type, or changes to a requested record fail closed. Do not edit archives while viewing; a simultaneous append can cause startup to fail, in which case wait and retry.
- **This is not protection against a compromised live browser or computer.** History, favorites, selected text, session tabs, and images are plaintext in browser memory when viewed. Other extensions, screenshots, developer tools, OS paging/crash dumps, browser session machinery, and terminal logging can expose data. No-store and clearing the page cannot guarantee forensic erasure; JavaScript strings and native key objects cannot be reliably zeroized.
- Prefer a separate browser profile with no untrusted extensions, sync disabled, and history cleared on exit. Pause capture in the collector if using the same profile. The archive-browser URL can appear in browser history, but contains no code or private record metadata. Saving/downloading images or taking screenshots explicitly creates plaintext outside this protection.

The archive encryption and native append-only collector are unchanged. This optional viewer relaxes the original no-browser-viewing goal only for the external reader.

## History exclusions

Expand **History exclusions** in Management and enter up to 100 domain names, one per line. A rule matches that hostname and its subdomains, not lookalike suffixes. Names are normalized to lowercase/punycode, and duplicate rules are removed. URLs, paths, ports, and wildcards are rejected.

Exclusions affect future automatic navigation and History API capture only. Explicit bookmarks, snapshots, text clips, and image clips still work. No excluded-visit log containing a URL is created. Rules themselves are stored in **plaintext local settings**, so they reveal the domains you excluded. Existing encrypted records and Edge's own history are unchanged.

## Retained archive rotation

Each record type has an independent 50 MiB rotation threshold and lock:

| Records | First file | Subsequent segments | External reader |
| --- | --- | --- | --- |
| History | `archive.jsonl` | `archive.000001.jsonl`, ... | `read` |
| Bookmarks | `bookmarks.jsonl` | `bookmarks.000001.jsonl`, ... | `read-bookmarks` |
| Sessions | `sessions.jsonl` | `sessions.000001.jsonl`, ... | `read-sessions` |
| Clips | `clips.jsonl` | `clips.000001.jsonl`, ... | `read-clips` |
| Image clips | `image-clips.jsonl` | `image-clips.000001.jsonl`, ... | `read-images` |

Before an append would exceed **50 × 1024 × 1024 bytes**, the host creates the next numbered file under the same record-type lock. A record fitting exactly at the threshold remains in the current file. Records are never split between files. Existing archives, including already-oversized files, are not renamed, rewritten, or removed.

**All files are retained indefinitely. There is no automatic deletion, retention cleanup, or archive-delete action.** Disk use keeps growing; manage capacity and backups outside Edge. The only files removed by normal host operation are its temporary lock files.

Readers process the original file and every numbered segment in numeric order, unlocking keys once. Close Edge before reading or backing up the complete set. Missing interior numbered segments stop readers and appends and fail the health check; loss of the newest segment cannot always be detected from filenames alone. Incomplete current tails cannot be bypassed by rotating. Metadata checks do not count raw records. Extension counters survive normal rotation, but detecting a removed/replaced tracked segment resets the corresponding local total; same-file truncation is still not detected. Segment names, sizes, number, and filesystem timestamps remain visible.

## Setup health check

Expand **Setup checks** and select **Run health check** in Management to verify native host connectivity/protocol, compiled X25519/ML-KEM/AES support, recipient public keys, all five archive sets, and their locks. It does not write a record, create an archive, unlock private keys, or remove a lock. It examines file metadata and the last byte of each existing segment to check for an incomplete record; it does not decrypt or count records.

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
- The host serializes writers per record type using an exclusive lock and flushes each append before reporting success. If a host is forcibly killed, the corresponding `archive.lock`, `bookmarks.lock`, `sessions.lock`, `clips.lock`, or `image-clips.lock` may remain. Close Edge, ensure all native hosts have exited, and remove only the specific stale lock before resuming. Never remove an active lock.
- An incomplete last record stops both reading and subsequent appends. Preserve the archive and restore a valid backup or repair it deliberately before resuming. Make independent backups of the archive and keys.
- Append-only describes normal host behavior, not enforced access control or tamper-evident logging. An attacker with filesystem access can delete, truncate, reorder, replace, or roll back entire records or key files without necessarily being detected. Records may be appended in a different order than their navigation timestamps.
- This protects against offline access to a properly protected archive, not live compromise, malicious extensions, a compromised Node installation, or access to the reader while unlocked. Protect the public key and project files against replacement, and restrict Windows account and file access. JavaScript and OpenSSL can retain copies of secrets; buffer clearing is best effort, not guaranteed zeroization.
- Key rotation and multi-user access are not implemented. Reinitializing keys does not make old records readable under new keys.

## Tests

```powershell
npm test
```
