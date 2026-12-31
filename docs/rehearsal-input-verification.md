# Rehearsal audio input: preflight and physical-device acceptance

The browser can grant one media track while the encoder writes two channels,
one of which contains no meaningful signal. In particular, a missing reported
`channelCount` should not disable a diagnostic. A browser's settings or a request
for two channels are neither an encoded-media check nor evidence about the
number of built-in microphone elements.

## What to try before a rehearsal

1. Open **Record rehearsal** and confirm everyone's permission to record,
   including conversation. Choose a specific external input if appropriate.
2. Leave **Recording mode** at **Native mono (recommended)**. This requests
   a one-channel stream and leaves the recorder's path native. Tap **Test
   microphone (3 seconds)** and speak or play a short sustained sound. The test
   clip is encoded with the same selection and recorder configuration, decoded,
   and checked in memory; it is not saved or uploaded.
3. If true stereo is needed, choose **Native stereo**, repeat the test, and
   move the sound source from left to right. A passing test means both decoded
   channels contain signal and are not simply duplicates. It does **not** prove
   access to the individual built-in microphone capsules or that a later
   reacquired stream will have the same characteristics.
4. If the browser ignores native mono and the test has only left or right signal,
   select **Center left input** or **Center right input** accordingly, and
   repeat the test. This explicit fallback makes a new recording by routing
   the selected live input to both sides; it is not stereo and it is not used
   without a passing test. No existing files are changed. If this path fails
   on an iPad (e.g. audio processing suspends), prefer native input or an
   external recorder rather than trying to recover missing audio.
5. Record a disposable minute and open or export the saved recording.
   The ongoing L/R diagnostic monitors the live recorder input, while the
   preflight checks the actual encoded test clip. A successful earlier test
   is evidence for that clip only. If capture mode or input changes, repeat it.

Physical iPad Pro acceptance (not covered by desktop Playwright/WebKit): test
Chrome and Safari individually, each in the orientation and activity pattern
used during rehearsal. Check built-in input and any external interface
separately. Verify at least 20 minutes of actual decoded recording per mode
with the screen unlocked, a chart change, pause/resume, and a short controlled
interruption. Compare the channel levels, captured duration, and saved chunk
timestamps against clock and spoken cues. If native stereo remains one-sided,
use verified centered mono and record true stereo separately (for instance,
with a verified native app or external stereo interface). Do not claim
physical-microphone support until measured on the actual device.

Existing original recordings remain untouched; centering a previously
recorded one-sided take is a separate listening copy, not a restoration of
missing stereo information. Do not infer an audio duration from the UI clock.
