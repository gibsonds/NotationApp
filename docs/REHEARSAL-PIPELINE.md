# Automatic private rehearsal reports

**Review status** — The worker is disabled by default. The application release alone cannot provision it. Only use synthetic recordings in an isolated environment until the infrastructure, identity, device and release gates below pass.

## Recorder and review

1. The signed-in owner opens the recorder. If the account is enabled, **Automatically back up new takes and prepare private reports** is available and initially off. The choice applies to future recordings for this account on this device, including on cellular. Participant consent remains separate.
2. Stop and save. Charts keeps the original fragments and activity in IndexedDB. The device must finish sending both objects. Reopening Charts or reconnecting resumes opted-in, finalized takes for the verified owner. Unfinished recordings still require **Recover** after confirming recording stopped in any other tab.
3. The server can finish verification and processing after the browser closes once both objects arrive. The original remains available if conversion fails. **Sync report (no re-upload)** retries a missing receipt for a saved backup. **Retry processing without uploading** starts another bounded attempt cycle after terminal failure.
4. Open the rehearsal report to inspect each take, including its original, listening copy, waveform and separate audio and activity durations. An interrupted capture, decoder damage, a missing stop or a clock more than two seconds ahead of decoded audio marks a take partial. Missing audio is never synthesized. Times near a capture gap may be unreliable even before the measured end.
5. Review ready takes together, select up to eight, and edit or remove suggested chart openings and explicit markers. These are navigation hints. Add discussion notes only after listening. Draft edits are local to this browser, account and take. A late take adds its own result without overwriting previous takes or their edits. Ordinals are assigned at preview. The owner can approve up to 40 timestamps across the selected takes.
6. Preview and confirm a link, three days by default. Nothing is sent automatically. A listening link has a separate active record from original and manual links. Replacing a listening link invalidates the previous listening link for that rehearsal. New takes never change an issued link. Revocation blocks subsequent range requests. Recipients can retain bytes they have already downloaded.

## What authorizes a job

All API calls reuse the existing backup route, verified identity, browser checks and operation limits. The server derives the owner hash from the verified subject. No request supplies an owner, bucket, key or worker destination. Both the server configuration and the per-take recorder opt-in are required. Existing untyped receipts, combined reviews and manual M4A uploads stay manual.

| State | Durable evidence and next action |
| --- | --- |
| Waiting | Before any PUT, the server checks for existing objects and conditionally reserves an unused take with a random registration, owner hash, rehearsal and expected metadata. There is no receipt or processing trigger yet. |
| Verifying | Conditional signed PUTs bind the expected size, MIME and registration to the original audio and activity keys. A precondition failure still requires verification. The verifier checks both HEAD responses, reads a bounded UTF-8 archive and validates recorder flags, metadata, take identity, event order and times. These checks establish workflow provenance. They cannot attest which physical microphone produced the bytes. |
| Queued | One [DynamoDB transaction](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html) inserts the immutable receipt fields and advances the reservation to queued. Exact replays preserve its state. The [transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) holds no media, chart text, credentials or links. |
| Running | A filtered job-table stream wakes the worker. It re-reads the live owner and take, claims a conditional 16-minute lease and checks the committed receipt. S3 events cannot enqueue work. A five-minute schedule also queries the due index for up to six waiting registrations and one queued or expired claim per invocation. No bucket listing or table scan is needed. |
| Ready | The worker writes a separate, versioned listening key using [If-None-Match](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) and SHA-256. A retry can adopt existing bytes only after a matching checksum, type and length. A lease-checked transaction commits the result on the original receipt and closes the job. The owner catalog groups these results by rehearsal. No second receipt is emitted. |
| Failed or parked | Three processing attempts, including expired leases, lead to a visible failure. The owner can retry without PUTs. Incomplete registrations back off for a week, then leave the due index. The original device can resume the registration or send a missing receipt later. |

The decoder runs in the worker, outside the API. It reads a local file descriptor with fixed demuxers for MP4, WebM and Ogg, strips metadata and runs without inherited cloud credentials. Streaming PCM measurements bound memory and yield at most 512 peak bins. The worker retains balanced stereo, centers a strongly imbalanced signal, checks for inverted polarity and limits peaks. It decodes the AAC output again to check duration and channel energy. It labels silence for owner review. Only original audio and private activity are inputs. The private listening artifact is never uploaded to the original prefix.

## Reproduce verification

Use Node 22, the checked-in lockfiles and a disposable checkout. The ordinary tests use synthetic data and mocks.

```sh
npm ci
npm ci --prefix infra
npm test -- rehearsal listening-copy
npm run build --prefix infra
npx tsc --noEmit --incremental false
npm test
npm run test:static-security
python3 -m unittest discover -s scripts/tests -p 'test_charts_release.py'
node scripts/security-audit.mjs
```

For the native tests, run DynamoDB Local on loopback only and use an absolute path to a trusted FFmpeg build supporting the [fd protocol](https://ffmpeg.org/ffmpeg-protocols.html#fd), native AAC, Opus and the filters in the worker. Generating test fixtures also requires lavfi and libopus. The tests set synthetic credentials, intercept all S3 calls in memory, and create random local tables. The longer test generates temporary test tones and checks both ends of each file.

```sh
export DDB_ENDPOINT=http://127.0.0.1:8000
export REHEARSAL_FFMPEG=/absolute/path/to/ffmpeg
node --import tsx --test infra/local/rehearsal-pipeline.test.ts
REHEARSAL_LONG_TESTS=1 node --import tsx --test infra/local/rehearsal-media.test.ts
```

Start each Playwright run with port 3001 free so the correct build flags apply. Use the repo's Chromium, WebKit and portrait iPad-sized WebKit projects.

```sh
npx playwright test --workers=2 e2e/rehearsal-{health,marker,report,setup,share-range}.spec.ts
NEXT_PUBLIC_OAUTH_ISSUER=https://issuer.invalid NEXT_PUBLIC_OAUTH_CLIENT_ID=test \
NEXT_PUBLIC_API_BASE=http://127.0.0.1:9999 \
npx playwright test --workers=2 e2e/rehearsal-automatic.spec.ts e2e/listening-copy-share.spec.ts
```

## Infrastructure review and activation gates

- Synthesize `NotationAuth` offline with both contexts absent, then with both `rehearsalFfmpegLayer` and `rehearsalProcessingOwners` supplied. The latter is a comma-separated list of one to eight approved lower-case SHA-256 owner hashes. Use synthetic values for review. Reject partial configuration or a layer outside the stack account and region. The default template must add no worker, job table, schedule, grants or CORS permissions.
- Independently review the pinned Linux x86-64 layer version, provenance, license, size, patches, supported protocols and exact codec behavior. The executable must be at `/opt/bin/ffmpeg`. Keep the same build for retries. A codec change that produces different bytes requires a new output version and migration review. A local media test does not qualify a Lambda layer.
- Compare the proposed IAM, DynamoDB, stream, CORS and Lambda settings with the intended isolated AWS target. Check the owner-key restrictions, conditional listening-only writes, read-only original keys and absence of share, session, secret or delete permissions for the worker. Validate the actual browser Origin, signed size and metadata headers, S3 preconditions, checksum responses and range playback in staging. Verify scheduled recovery with stream delivery stopped. Monitor worker failures, throttles, iterator age, duration and the redacted outcome events. Never log signed requests, audio, events or share links.
- Exercise a physical iPad for at least two hours. Check external input channels, awake and background behavior, pauses, disconnects, low storage, original export, network loss, recovery, second-device report loading and signed-out seeking after an explicit test share. Keep a separate recorder and the existing manual review fallback until the real workflow has passed.
- Require normal protected-branch review, exact-revision CI and CodeQL, separate infrastructure approval and the [Charts release preflight](deployment/charts-oidc-release.md). The application release role cannot install the worker. Never use a feature-branch deployment or broaden that role to work around a failed gate.

If processing must pause after activation, disable the event source and scheduled rule through a separately reviewed change. Preserve the table, jobs, receipts, bucket versions, read paths and active grants. Let in-flight leases settle. Inspect failed states and restored delivery on synthetic data before resuming. Removing the construct from a live stack could orphan its retained table. Do not recreate a fresh table over outstanding work or republish a link as a recovery step.
