# Rehearsal recorder MVP (#230)

## Workflow
Open Charts on a signed-in device, tap the persistent Rehearsal button, obtain participant consent and allow the microphone. Auto S3 backup is enabled by default in authenticated cloud builds and can be turned off. Use Back up now on an individual saved take to upload it manually, including takes saved with auto-backup off. An existing upload does not block starting a new take. Keep the browser open and awake. Open/perform different charts within the current songbook normally. Charts reloads when changing books, so the recorder blocks book changes during capture and finalization; stop and save before changing books. Stop & save at the end. Review the local audio and timestamped activity JSON, export either to Files, and see pending/uploading/verified S3 status. No charts, permissions, or songbook contents are modified. Audio and conversation are private to the recording account; no publishing, transcription or external AI calls.

MediaRecorder requests music-friendly capture, stereo where supported, 160 kbps, AAC/M4A first and Opus fallback. Actual device settings may differ. Five-second chunk events go to IndexedDB; audio and per-session counters are committed in one transaction. Timeslice cadence is not guaranteed. Browser storage can be evicted. The UI asks before recovering a session marked unfinished; interrupted containers may need repair. Export originals for durability. Maximum session size 512 MiB. Activity is limited to chart changes, coarse chart scroll, visibility, optional marker and stop, not raw clicks, text, credentials or third-party app activity. Monotonic elapsed timestamps are alignment hints rather than sample timecodes.

After Stop, the client composes one original-media Blob from saved fragments and sends it directly to private S3 using a short-lived authenticated grant. The activity log is a separate object. No AWS keys in the client and no proxy of audio through API Gateway. The server derives the key from a hashed verified subject and validated UUID; fixed MIME/size bounds and conditional PUT, no overwrite. Both objects must be confirmed by server HEAD size and MIME before local status becomes saved. This is existence/size/type verification, not cryptographic content verification. Retry on reconnect or reopening Charts; manual retry also available. Local audio is retained after success. No background work after tab close and no resumable multipart upload yet (failed whole-object PUT retries from the beginning). A pending upload does not silently mark a session saved. AWS costs apply. Cloud browsing, delete/retention UI, audio import, pause/redact and sharing/analysis are later work.

## Deployment gates
The existing release workflow is deliberately constrained to exact reviewed main commits, the current Lambda/site and specified invitation routes. It cannot provision the new bucket, microphone header, IAM permission, new route or environment variable. Do not broaden its role or bypass its tests. Infrastructure review and a separately authorized deployment are required:
- Dedicated private, versioned, encrypted S3 bucket; no CloudFront public origin; TLS enforced; exact production CORS origin; only signed PUT headers.
- Lambda role: GetObject/PutObject limited to the new bucket's accounts/* objects; REHEARSAL_BUCKET environment; authenticated POST /rehearsals/{id}/backup; existing auth, CSRF and rate limits.
- CloudFront headers: allow microphone only for self on authenticated Charts and add the exact recording bucket origin to connect-src. Preserve camera/geolocation denials and every other security header. Inspect actual live configuration and CDK drift before applying any changes; do not blindly deploy the historical stack.
- The SDK signing dependencies are already locked transitive packages, now declared directly at their exact locked versions. No unreviewed package upgrades.
- Run full CI, CDK synth/diff and isolated integration tests, including authenticated/unauthenticated and cross-account requests; do not deploy until passing. Confirm live host is charts.collisionstorm.com and actual browser Origin accepted. Verify S3 signed Content-Length and content-type on Safari iPad/iPhone (browser sets length automatically). Confirm 412 retry, network loss, HEAD failure, expired grant, and no overwrite.
- Test 2+ hours on the actual iPad, including chart changes, switching Perform mode, wake lock, microphone interruptions, external interface, storage quota, recording recovery and export. iOS screen lock and switching to another app may suspend web capture; don't promise those modes until tested. Keep the app in foreground and screen on for the first rehearsal; use an independent recorder as a backup.

### Measured waveforms for listening copies

The processed M4A's waveform is measured from that file, not from the source
rehearsal's captured levels (the listening copy may concatenate several takes,
remove gaps, or adjust levels). The browser produces at most 512 quantized
aggregate points locally. Regular single-track AAC M4A files up to 128 MiB
and 400,000 packets are inspected through a bounded MP4 sample table and
decoded in slices of at most 20 seconds / 2 MiB compressed, with small AAC
preroll and explicit media edit offset; the decoder resamples to 8 kHz. This
avoids a 90-minute file's full PCM allocation. For short files a bounded Web
Audio decode is sufficient. Fragmented/encrypted/multi-track or unsupported
formats fail closed: show a warning and allow an audio-only share, never
reuse an unrelated waveform.

An already-shared M4A can be repaired from its private report: **Share
rehearsal → Add waveform to existing link → Measure waveform → confirm →
Update existing waveform**. The owner UI reads the exact cloud take and
measures local audio. The API verifies owner, group, active grant, take ID,
bytes, MIME, full aggregate timeline and duration against the receipt; a
conditional transaction updates only the matching take's waveform while
guarding the existing token digest and TTL. It never replaces the link,
audio, title, timestamp cues or expiry. A stale, expired, replaced or revoked
capability cannot be revived by this operation. A wall-clock receipt that
cannot corroborate the measured duration is insufficient for this repair.
