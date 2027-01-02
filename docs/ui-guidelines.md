# UI guidelines

This file codifies UI conventions for NotationApp. The app is **tablet-first**
(iPad portrait is the design target) and **keyboard-first** (every modal and
list must work with Esc / Enter / arrows). Most of what's here describes
patterns already in the codebase — read a similar existing component before
designing a new one. Coherence beats novelty.

> Update this file when you add a pattern that other components should follow.

## Principles

1. **Tablet-first.** Every control must work with a finger. Touch targets ≥ 44px.
   No hover-only affordances.
2. **Keyboard-first for power users.** Esc closes, Enter commits, ⌘⏎ saves.
   Arrow keys navigate lists when applicable. Always print supported keyboard
   shortcuts beside the action label (not only in a tooltip); show ⌘ on Apple
   platforms and Ctrl elsewhere, and retain a visible touch button when a
   browser may intercept a shortcut.
3. **Match what's already there.** Before designing, grep `src/components/` for
   a similar pattern and copy its sizing/colors.
4. **One primary action per surface.** Filled blue. Everything else is gray or
   ghost. Two filled-blue buttons in the same view is a smell.
5. **Empty states teach the next move.** "No X yet. Type Y above…" — never
   just "Empty."
6. **Multi-select beats per-row buttons when users act on >5 items.** Don't
   make them tap N times.
7. **No scroll-jail in modals.** Footer actions must be reachable without
   scrolling the body.

## Sizing tokens (from real usage)

- **Modal widths**: small `w-[440px]`, default `w-[560px]`, wide `w-[800px]`.
  Always cap with `max-w-[92vw]`. Don't invent new widths without a reason.
- **Row padding**: top-level `px-5 py-3` (~44–48px tall — meets touch target);
  sub-rows `px-5 py-2`.
- **Modal chrome**: `px-5` on header/footer/body; backdrop `bg-black/40`; z-50
  for primary, z-100 for stacked / nested.
- **Focus ring**: `focus:outline-none focus:ring-2 focus:ring-blue-500` on
  every interactive element.

## Buttons (four styles, no more)

- **Primary (blue, filled)** — main action.
  `px-4 py-1.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-lg`
- **Secondary (gray, ghost)** — Cancel, Close, side actions.
  `px-4 py-1.5 text-sm text-gray-700 hover:bg-gray-100 active:bg-gray-200 rounded-lg`
- **Destructive (red)** — Delete and similar. Always confirm with a preview
  of what's affected.
  `text-red-600 hover:bg-red-50 active:bg-red-100`
- **Ghost / icon-only** — Rename, kebab, close X.
  `p-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 active:bg-gray-200 rounded-lg`
  (or `w-11 h-11` for prominent icon buttons; matches the 44px target).

## Empty states

Three lines or fewer. `text-gray-500`. Include the next action inline:

- ✅ "No sets yet. Type a name above to create one — useful for grouping songs you play together at a gig or rehearsal."
- ❌ "No sets found." / "Empty."

## Lists

- One primary tap per row (loads / opens). Secondary actions inline on the
  right (Load button, kebab menu), `shrink-0`.
- Hover: `hover:bg-gray-50`. Active: blue text accent on the title.
- Kebab menus must use `fixed`-positioned popovers — `absolute` popovers
  get clipped by the modal's `overflow-y-auto`.

## Modals

- `fixed inset-0` overlay with `bg-black/40` backdrop. `z-50` for primary;
  stacked sheets at `z-[100]` or `z-[110]`.
- Esc closes (mandatory). Backdrop click closes unless busy/disabled.
- Header pattern: title + ghost X button on the right.
- One filled-blue primary action in the footer; ghost Cancel / Close to its
  left.

## Multi-select mode

When introducing multi-select to a list:

1. Add a `[Select]` toggle ghost button in the header. On = select mode;
   the button label flips to `[Cancel]`.
2. In select mode, rows render with a leading checkbox; the primary tap
   toggles selection instead of loading/opening.
3. Per-row secondary actions (Load button, kebab) hide while in select mode
   so the row is purely selection-focused.
4. A bulk-action bar appears at the bottom of the modal when ≥1 item is
   selected: `"N selected"` on the left; action buttons on the right
   (primary filled-blue for the most common action, ghost for the rest,
   destructive-red for Delete).
5. Esc or `[Cancel]` exits select mode and clears the selection.

## Sheets (modals stacked on modals)

When a sub-action needs a focused decision sheet (e.g. "Add to set"):

- Render at `z-[110]` so it sits above the parent modal's `z-50`.
- Reuse the small-modal styling from `AutosaveRecoveryDialog.tsx` —
  `w-[440px]` to `w-[560px]`, centred near the top of the viewport
  (`pt-[12vh]`).
- Same Esc / backdrop dismissal rules. Body click does NOT close the parent.

## Chord-chart keyboard entry

Chart lines are keyboard focus targets. Left/right selects a character column;
Ctrl+left/right selects an existing chord or bar across lines and sections;
up/down changes lines. Enter opens the entry field, and Enter/Escape from that
field returns focus to the line. On a focused line, Delete/Backspace removes
the selected token (undoable), and `|` toggles a bar. In the entry field,
Ctrl+left/right navigates tokens, up/down navigates lines, Tab navigates words,
and Option/Alt+left/right moves the current token. Empty drafts are cancelled
on blur or navigation; only an explicit empty Enter/Done deletes a token.

Mouse focus must not rebuild text spans before click dispatch: Safari can
lose the click when the target's DOM changes between mousedown and mouseup.

## Authenticated songbooks

Songbook switching reloads the page into an account-and-book-specific editor
and cache namespace. Explicit book choices are remembered separately for each
verified `/me` subject, kept across ordinary sign-out and removed by Clear device.
Without a choice, a unique owned book named exactly My Songs is a navigation
fallback only; it establishes no personal-book marker or permission. A sole
membership can open directly; otherwise offer an explicit picker, never UUID order.
Duplicate book names include their verified roles in the picker.

Normal switches and successful ordinary sign-in carry a tab-local, single-use
resume instruction: reopen My Songs (or its empty picker) only after the same
account/book is verified on the new page. Pending invitations take precedence;
create/sign-out flows do not set it. No song rows or sync start without a verified
active membership. Keep My Songs directly reachable beside the top-level menus.
Never change storage keys under a running editor: delayed saves must stay
attached to the book where they started. A metadata persistence failure stops
cloud work until the document can be reloaded and verified. New-book and invitation
forms use a stacked modal, Enter to submit, Escape to close, and inline errors.
The active book appears alongside the account and in My Songs.

## Pre-flight checklist (run BEFORE designing any new component)

1. **Is there an existing component I can extend?** Grep `src/components/`
   for a similar pattern; copy its skeleton.
2. **Does the empty state teach the next action?**
3. **What does keyboard nav look like?** Esc, Enter, arrows where applicable.
4. **Is the primary action visible without scrolling?**
5. **Are touch targets ≥ 44px?**
6. **For lists >5 items, do users need multi-select?**
7. **Does it look right at iPad portrait (≈810×1080)?** Open DevTools at
   that viewport before merging.

## Multiple-book invitation preview

Sharing several books uses an explicit checkbox selection followed by a frozen
review of exact names and per-book Viewer/Editor roles before a second issuance
action. Every selected book defaults to Viewer. The
recipient's landing lists every selected book before one Join; existing rights
are labelled and preserved; a differing offered role never implies an upgrade or
downgrade. An all-member visitor reviews a role mismatch before opening existing
books without another grant. Email mode is available only when the server reports
configured verified-mailbox support. Private bearer links are clearly labelled.
See `MULTI-BOOK-INVITATIONS.md` for the feature-gated contract and local-only preview.

## Account details

The Account control beside Signed in is separate from the book label. Only an
authenticated `/me` response supplies the displayed account ID; cached JWT claims
are not profile proof. The opaque ID is labeled as an account ID, never an email.
Cookie sessions currently retain only subject/expiry, and `/me` does not supply
email or upstream sign-in method. Keep those fields explicitly unavailable.
Adding email requires a separately reviewed provider scope/verified-claim and
minimal server-session `/me` change; identifying Google/Apple/code additionally
requires a documented provider-verified method claim. Do not guess from an
address, change subject-based identity mapping, or retain/expose raw tokens.

## Rehearsal management and file saving

Keep the full Rehearsals manager separate from the quick recording controls.
The editor's Rehearsals action and the recorder's Manage rehearsals action
(in either Edit or Perform) open the same full-size owner-scoped manager.
An opened report overlays it; Back to recordings returns to the same list
without recreating the manager. Starting or continuing a rehearsal is a
separate explicit action that returns to the recorder.

Manual Back up all snapshots eligible local take IDs, uses one upload at a
time, shows each stage/error, continues on individual failures, and does not
remove originals. Retry uses fresh local state, including receipt-only
registration after a verified S3 backup. Stop after current take leaves
remaining rows pending; changing the manager view does not interrupt a
running queue. A new page never silently restarts a queue. If recording
starts while one upload is in flight, remaining queue items are not started.

Prepare audio, log, or ZIP creates an explicit file with name, size and format.
A separate save step is required so iOS can invoke its native share sheet with
a fresh gesture; expose Save as where supported and Download otherwise. The
browser chooses the download location; a requested download is not proof of
a finished save. The archive contains only local original audio blobs and
activity logs for the verified account, with a 256 MiB total / 200 entry
safety bound and per-rehearsal or individual export fallback. Never include
a cloud-only take, active recording, account token, or private S3 access URL.

## Linked musician references

Tools → Bass part review is a read-only comparison surface for a saved chord
chart. Import a validated user-provided reference pack, preview uniquely
matched song IDs, and explicitly link unresolved references to the correct
saved song. The source image and structured cues remain in a local, verified
account/book-scoped store; never add private source images to the repository,
upload them, or write them to the master. Clear device removes the local
reference database. The comparison is not a spatial floating annotation: it
shows cues beside proposed section matches, retains the original page, and
does not change the chart canvas or scrolling. If order, IDs, repeated passes
or endings change, withhold proposed section matches until explicit recheck.
No automatic replacement of the chart or tempo; near integer/compound pulse
ratios are counting candidates, not confirmed timing agreement. Different key
labels may reflect relative modes or capo. Mark actual symbol differences only
as review hints (bass-note/voicing ambiguity); do not infer missing bars or form.
