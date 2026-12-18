# JarvisType

JarvisType is a [Lumiverse](https://lumiverse.chat/) extension for composing chat messages by voice. It provides a private working draft where users can dictate a message in multiple recordings, inspect context-aware normalization, manage a personal glossary, and approve the final text before it is sent.

> **Project status:** Phase 7 release-candidate hardening is underway in `1.6.30`. Phases 0–6.5 passed local and hosted validation. Routine composition lives exclusively in the floating workspace; the drawer retains launch, diagnostics, context settings, and permanent searchable glossary management.

## What JarvisType is designed to do

- Use recent Lumiverse messages to improve transcription accuracy.
- Let the user select a dedicated Lumiverse text connection and search its available models for post-transcription normalization.
- Build one message progressively across multiple recordings.
- Review and accept or reject every **Record Message** transcription before it can enter the current draft.
- Interpret separate **Record Edit** recordings as editing instructions.
- Always apply local spacing, casing, and punctuation cleanup to edited sentences, with an optional conservative, reviewable provider grammar repair.
- Offer an opt-in, copyable debug timing log with backend system timestamps and durations; it records metadata only, never draft text or provider output.
- Number paragraphs for precise spoken references.
- Show the current message and the latest diff after every change.
- Support undo and repeated editing before submission.
- Handle common spoken punctuation commands.
- Accept explicit letter-by-letter spelling for difficult words.
- Apply spoken capitalization commands during editing.
- Use explanatory references to distinguish homophones and other confusable words.
- Maintain a personal spelling glossary for words, names, acronyms, and specialized terms.
- Send nothing to the Lumiverse chat until the user explicitly confirms it.

## Intended workflow

```text
Open JarvisType
      |
Record Message ----> Transcribe and normalize ----> Accept / Reject
                                                       |
                                              Append accepted segment
                                                       |
Record Edit ------> Transcribe -> Interpret intent -> Validate patch
                                                    |
                                             Show draft + diff
                                     |
                           Edit again / Undo
                                     |
                              Confirm & Send
                                     |
                           Add clean text to chat
```

Message recording and editing use separate controls so JarvisType does not have to guess whether speech is content or a command. **Record Message** always appends by default; location-specific insertion is performed through **Record Edit**.

## Context-aware transcription

By default, JarvisType scans the five most recent eligible chat messages for names, spelling, specialized terminology, and subject references. The user can select between zero and twenty messages; zero excludes chat history entirely. From that selected history, only the two newest messages and a compact extracted reference list are supplied to contextual normalization, with separate hard size limits keeping the request bounded.

Each contextual normalization request can also use:

- The current recording and up to two recent chat messages for continuity.
- The user's personal spelling glossary.
- Preferred capitalization, spelling, and hyphenation.

The working draft is not sent. Historical context is intended to correct recognition errors and resolve references, not rewrite the message or activate spoken commands.

## Explicit spelling and word references

Users can spell a difficult word letter by letter and optionally follow it with a whole-word pronunciation cue. For example, "C-A-E-S-A-R, Caesar" is interpreted as one occurrence of `Caesar`; the spelled letters are authoritative and the trailing rendition is not duplicated.

Once an explicitly spelled token is committed through either message recording or editing, JarvisType automatically adds or updates it in the user's personal spelling glossary. The entry is available to later recordings immediately. Provisional, cancelled, rejected, or ambiguous results are not learned, conflicts never overwrite an existing mapping silently, and every automatic update includes an independent **Undo** action.

Referential corrections also work for ordinary words, homophones, and near-homophones—not only proper nouns. For example:

> In the sentence where I say "can the worker," I meant "Ken the worker." Ken, as in Barbie and Ken.

JarvisType treats `as in` as a reference cue only when the intended token occurs immediately before the cue and either repeats afterward, as `Ken` does in the example, or appears in an unmistakably related inflection such as `filled, as in filling something up`. Otherwise, `as in` remains literal wording. A qualified explanation may disambiguate newly dictated text in a replace, insert, prepend, or append operation and is omitted from the draft. One-time references remain local to the current session unless the user explicitly asks to remember them.

## Conversational editing

The draft editor will assign display-only numbers to non-empty paragraphs. This enables instructions such as:

- “In paragraph two, replace ‘steeper’ with ‘more difficult.’”
- “Insert a new paragraph after paragraph three.”
- “Delete the second sentence in paragraph one.”
- “Move paragraph four before paragraph two.”

JarvisType uses semantic natural-language interpretation as the primary command interface, so users do not need to memorize stock phrases. The editing audio is first preserved as an instruction transcript. A language model then converts the flexible wording into an allowlisted, structured operation; it never edits the draft directly.

Message dictation uses guarded deterministic cues only. Ordinary punctuation terminology such as “the semicolon is optional” or “a question mark appeared” remains literal. Every punctuation and layout term can be forced literal with wording such as “the word period” or “the phrase new paragraph,” and can be forced as a command with wording such as “insert period,” “punctuation colon,” or “command new line.” Bare `quote`/`quotation` and `single quote`/`single quotation` require a complete pair; unmatched occurrences remain words.

A deterministic resolver validates the target and draft version, and a deterministic patch engine applies the operation and produces the diff. Ambiguous changes require confirmation, and applied changes remain undoable. A small stock-phrase recognizer may accelerate simple commands such as "undo" or "delete paragraph three," but it must emit the same operation schema and pass through the same validation and patch pipeline.

Editing commands also support explicit casing transformations:

- "Capitalize Caesar."
- "In paragraph two, make NASA all caps."
- "Change the quoted phrase to lowercase."

These transformations affect only the targeted letters and preserve surrounding punctuation, whitespace, and formatting.

Paragraph numbers, diff markers, segment metadata, and editing history are never included in the submitted message.

## Documentation

The [Product Requirements Document](./PRD.md) is the source of truth for product behavior, scope, acceptance scenarios, platform constraints, privacy requirements, and unresolved decisions.

The [Phase 0 Validation Register](./PHASE0-VALIDATION.md) records the completed feasibility evidence and known provider limitations. The [Phase 1 Validation Register](./PHASE1-VALIDATION.md) records the completed production-foundation exit gate. The [Phase 2 Validation Register](./PHASE2-VALIDATION.md) records the completed draft-lifecycle and safe-send exit gate. The [Phase 3 Validation Register](./PHASE3-VALIDATION.md) records the completed voice-recording, transcription, sequential-append, and recording-cleanup exit gate. The [Phase 7 Validation Register](./PHASE7-VALIDATION.md) tracks release-candidate recovery, privacy, security, accessibility, performance, compatibility, and safe-send evidence.

The [historical Lumiverse STT API Proposal](./LUMIVERSE-STT-API-PROPOSAL.md) records the backend contract proposed against Lumiverse 1.2.4. Lumiverse 1.2.5 instead shipped the official frontend [Speech-to-text API](https://docs.lumiverse.chat/frontend-api/speech-to-text/), which is now the primary integration target.

Lumiverse extension development references:

- [Spindle Extension Developer Guide](https://docs.lumiverse.chat/)
- [Permissions](https://docs.lumiverse.chat/getting-started/permissions/)
- [Chats API](https://docs.lumiverse.chat/backend-api/chats/)
- [Chat Mutation API](https://docs.lumiverse.chat/backend-api/chat-mutation/)
- [UI Placement API](https://docs.lumiverse.chat/frontend-api/ui-placement/)

## Planned Lumiverse integration

The current design expects to use:

- An input-bar action and extension-owned composition surface.
- Browser microphone capture.
- Frontend/backend extension messaging.
- Lumiverse chat access for recent context.
- Chat mutation for confirmed submission.
- Frontend `ctx.stt` behind `speech-to-text-v1`, reusing the user's selected or explicitly configured STT connection without exposing credentials.
- User-scoped storage for settings and personal spelling glossary entries.

The validated primary placement is an extension-owned floating workspace opened from the composer toolbar, drawer action, or registered Extras fallback. Lumiverse 1.2.5 is the minimum voice-capable host, and the tested configured STT connection returns batch-only final transcripts. Drafts persist per user and per owning chat across reloads and extension restarts. Context ceilings, supported languages, and draft expiry/discard UX remain open product decisions documented in the PRD.

## Current development build

Version `1.6.30` is the Phase 7 release-candidate hardening build. It retains the accepted Phase 6.5 floating workflow and adds:

- Redacted operational failures with bounded diagnostic references instead of provider exception text.
- Failure-injection and protocol-hardening coverage for draft preservation and safe retries.
- Accessibility, responsive-layout, compatibility, and performance verification tracked in the Phase 7 register.
- Automatic loading of each chat's own saved draft when the active Lumiverse chat changes, including race-safe rapid switching and completion of an in-flight private save.
- A bounded, keyboard-focusable numbered-paragraph region so long drafts do not expand the floating workspace indefinitely.
- Context-aware spoken punctuation with literal-word protection, explicit punctuation fallbacks, paired single quotes, ellipsis aliases, semicolon variants, and distinct hyphen/en-dash/em-dash commands.
- Reliable proposal review when Lumiverse's backend active-chat lookup is transient: non-mutating normalization may complete, while the frontend discards proposals after a real chat transition and confirmation still revalidates backend ownership before any draft mutation.
- Glossary entries can list words that must never be transcribed, so a known mishearing such as "Alice" is always rewritten to its canonical spelling "Ellis".
- Casing restoration no longer promotes a capitalized spelling to a name when the approved draft already uses the same word lowercase. An ordinary verb such as “lie” in “as I lie beside her” stays lowercase even when a cached chat reference or the character card capitalizes “Lie” at a sentence opening.
- Short-name recognition now keeps voiced and unvoiced consonants apart. A name such as “Kat” no longer rewrites the ordinary word “God” (the coarse sound key reduces both to `KAT`, although /ɡɒd/ and /kæt/ differ in voicing at both consonants), while genuine homophones such as “Cat” → “Kat” and “Can” → “Ken” still correct.
- A new `Continue` command merges a spoken sentence with the sentence after it, or with an explicit continuation phrase, by replacing the terminal punctuation with a comma and lowering the first word; it supports `X…` → `X, Y…` and inherits `?`, `!`, `…`, and their combinations. It can locate the source by description, as in `Continue the sentence about Erin relaxing with and then she slouches`, using the same guarded about-resolution flow as delete, move, and replace. Leading filler words in the continuation, such as `the phrase,` or `the sentence`, are dropped along with their attached punctuation. When a continuation is enclosed in quotes or another wrapper pair, the pair stays intact, a quoted utterance starts a fresh sentence, and the inherited terminator stays inside the enclosure.
- The `Join` command merges two directly adjacent inline sentences or fragments: `Join the sentence 'I look at the man from across the room' with the sentence 'And I decide to wave.'` produces `I look at the man from across the room, and I decide to wave.` The first operand keeps its casing verbatim and its terminal punctuation becomes a comma; the second operand starts with a lowercased ordinary word (proper nouns and `I` keep capitalization); the merged sentence inherits `?`, `!`, `…`, or their combinations. Wrappers (quotes, parentheses, brackets, etc.) stay attached to the first operand and close right after the joining comma. Operands can be given as fragments of their sentences (`Join the sentence 'Maeve waits' with the sentence 'Until it's no longer'`), and fragmented operands must be back to back in the same paragraph; either operand may instead be resolved by description (`Join the sentence about Erin relaxing with the sentence about Maeve waiting`) or mixed with a literal operand.
- The `Split` command now exposes the same shape: `Split the sentence 'He stares at it. She left.' before 'She left.'` releases two independently terminated sentences. Comma and semicolon at the joint turn into a period (other terminators keep their character); the second part starts with a capital ordinary word (`I` and proper nouns keep casing); the source sentence can also be located by description (`Split the sentence about Erin relaxing before/after the word 'and'`). Either side of the command may also be a literal fragment that locates its sentence: in `It's been a long while that Maeve waits until it's no longer possible to do so.`, `Split the sentence 'it's been a long while' after 'Maeve waits'` produces `It's been a long while that Maeve waits. Until it's no longer possible to do so.` If the anchor `B` does not occur inside the located `A` sentence, the command fails closed; if more than one sentence pair (or anchor occurrence) qualifies, choose-the-target opens so the user can pick the intended split position.
- The `Continue`/`Join`/`Split` commands now operate inside full wrapper support: `Put single quotes around ...`, `Put single quotation marks around ...`, `Put parens around ...`, `Put parentheses around ...`, `Put brackets around ...`, `Put square brackets around ...`, `Put curly braces around ...`, `Put angle brackets around ...`, and the `from X to Y` / `between X and Y` forms each wrap with the marker the speaker named — e.g. `Put angle brackets around the first paragraph.` produces `<First paragraph text.>` and `Put single quotes from X to Y.` wraps the range exactly once. All three executor pathways treat outer pairs the same whether they're straight quotes, curly quotes, parentheses, square or curly braces, or angle brackets. The bare imperative form also works for inserting a single marker: `Open quote the first sentence.` puts `“` before it, `Close quote the first sentence.` puts `”` after it, `Close bracket the last paragraph.` appends `]` to it, and so on for every wrapper family, including single quotes, angle brackets, parentheses, and curly braces.
- The same wrapper vocabulary works during dictation, not only in edit commands: `open quote … close quote`, `open single quote … close single quote`, `open quotation mark … close quotation mark`, `open double quotation mark … close double quotation mark`, `open single quotation mark … close single quotation mark`, `open brace` / `open curly bracket` / `open curly brace` (`{`, plus the matching close variants), and `open angle bracket` / `close angle bracket` / `begin angle bracket` / `end angle bracket` (`<` / `>`), alongside the explicit punctuation forms `command open brace`, `punctuation close angle bracket`, and so on.
- `Join` can also name the neighbouring sentence directly instead of restating it: `Join the sentence 'Maeve waits.' with the next`, `Join the sentence 'Erin unwinds herself.' with the previous`, `Join the sentence about Erin relaxing with the next`, and `Join the sentence about Maeve waiting with the previous` all merge the resolved source with the sentence immediately following or preceding it in the same paragraph. The same about-resolution and literal-matching rules apply to the source operand, and the result inherits the same punctuation/wrapper behavior as the rest of `Join`. When the source is literal and matches multiple locations in the draft, or no neighbouring neighbour exists, the request fails closed instead of guessing.
- The universal punctuation checker now preserves paired Markdown emphasis (`*`, `**`, and `***`) at sentence starts, including pairs that span several sentences or whose closing marker begins a later sentence; only unpaired markers are still treated as stray punctuation. It also keeps the capitalization of quoted dialogue when an edit rewrites the preceding period as a comma, so `A. "B."` becomes `A, "B."` rather than `A, "b."`.
- The in-app command list and help text document the new `Continue`, `Join`, and `Split` forms, described operands, wrapper families, and spoken punctuation commands.
- Wrapper ranges close exactly where the spoken range ends and keep punctuation that belongs to the quoted words inside the wrapper. `Put quotations from alpha to beta.` turns `Alpha beta.` into `“Alpha beta.”`, `Alpha beta, gamma.` into `“Alpha beta,” gamma.`, and `Alpha beta?!` into `“Alpha beta?!”`. A semicolon, colon, or em dash that joins the quotation to the rest of the sentence stays outside (`“Alpha beta”; gamma.`, `“Alpha beta”: gamma.`), and words after the end target stay outside too, so `Alpha beta gamma.` becomes `“Alpha beta” gamma.`. The same rule applies to parentheses, brackets, square brackets, curly braces, angle brackets, and single quotes, and to wrapper plans produced by the provider.
- Spoken closing enclosure commands keep their sentence punctuation, including combined runs: `Begin speech, abcd, end speech?` produces `“Abcd?”`, `end speech!?` produces `“Abcd!?”`, and `end speech…?` produces `“Abcd…?”`. The comma a speech pause puts before the closing command is not copied into the enclosure (`end speech` alone closes at `“Abcd”`); it stays inside only when a dialogue tag follows (`end speech, she said` → `“Abcd,” she said`). All families follow the same rule — `open bracket, abcd, close bracket?` keeps `?` after the bracket, `open brace` and `close curly brace?!` keep `?!`, and the pause comma is dropped — while a payload that already ends with punctuation is not doubled. A misheard closing alias is recovered when the phrase ends the segment and exactly one opening alias is open: `and speech` and `in speech` both close a `begin speech` quotation. When a range start phrase appears more than once, the copy that begins a sentence opens the quotation: `Put quotations from half a loaf to morning with you.` starts at `“Half a loaf.` rather than the same words mid-sentence, and the command no longer fails with an ambiguous-start error. Starts that are still ambiguous (several sentence openings, or none) stay unresolved.
- Punctuation targets resolve by the mark the speaker names even when the anchor phrase repeats: `Delete the question mark after bacon and sausage.` removes the `?` from the occurrence that actually has one, not a later copy of the same words that ends with a comma. An anchor that already contains the mark (`… after bacon and sausage?`) targets that attached mark, and the same rule covers commas, semicolons, colons, dashes, ellipses, exclamation marks, quotes, and brackets in either direction. Punctuation-relative delete, replace, and insert commands now resolve without a provider call, with or without “the word”/“the phrase” before the anchor: `Delete the question mark after the word sausage.` and `Replace the comma before “bacon and sausage” with a semicolon.`
- A provider that renders the very marks a spoken quotation command asks for no longer duplicates them: `Open quote “hello” close quote` becomes `“hello”`, `Open bracket [hello] close bracket` becomes `[hello]`, and `“Open quote, hello, close quote”` becomes `“Hello”`. A leftover command beside an already-rendered mark is also removed in either direction, including a straight quote: `"Help undress me," close quote.` becomes `"Help undress me."` and `Open quote "hello"` becomes `"hello"`. A dialogue tag keeps its comma inside (`"Hello," close quote, she said.` → `"Hello," she said.`), each command set in isolation still contributes exactly one mark (`Open quote` → `“`, `close bracket]` → `]`), and ordinary prose quotations and nested enclosures are left untouched.
- Plural spoken enclosure commands pair the same way as the singular forms: `Open quotes, hello there, close quotes.` produces `“Hello there.”`, and `open brackets`, `open square brackets`, `open parentheses`, `open round brackets`, `open braces`, `open curly braces`, `open curly brackets`, `open angle brackets`, `open quotation marks`, `open double quotation marks`, `open single quotes`, and `open single quotation marks` all work with their matching closing commands (`open quotes` and `close quotes` alone each produce one mark). Singular and plural forms can be mixed in either direction within a family, so `Open quotes, hello there, close quote.` and `Open bracket, hi, close brackets.` pair exactly like the matching forms.
- Insert, Replace, Append, and Prepend accept a quoted payload after “the sentence” or “the phrase”: `Insert after tolerable the sentence "My name is Ken."`, `Insert before tolerable the sentence "My name is Ken."`, `Replace tolerable with the sentence "my name is Ken."`, `Append to paragraph 1 the sentence "My name is Ken."`, and `Prepend to the first paragraph the phrase "my name is Ken."` treat the quotation marks as delimiters rather than inserted text. Spoken enclosure commands inside those quotes keep working, so `Replace tolerable with the sentence "begin speech hello there end speech"` inserts “hello there”, and the same applies to single quotes, quotation marks, parentheses, brackets, curly braces, and angle brackets.
- Replacing a sentence or phrase keeps that sentence's ending punctuation. A described target such as `Replace the phrase about a barista blowing me with I was just with someone.` replaces the whole sentence part, so the dictated text adopts the replaced part's `.`, `!`, `?`, or `…` instead of fusing with the next sentence; a payload that already supplies its own punctuation is left exactly as dictated.
- The existing review-first recording, structured editing, glossary, undo/redo, and exactly-once confirmed-send safeguards.

See [PHASE7-VALIDATION.md](./PHASE7-VALIDATION.md) for current automated evidence and the hosted release-candidate test sequence.

## Historical Phase 0 remote capability probe

Probe 0.6.1, preserved in repository history and summarized in the Phase 0 register, invoked Lumiverse's native frontend STT API and verified the platform path that JarvisType depends on:

- Drawer-tab registration and input-bar activation.
- Frontend/backend messaging and Lumiverse version discovery.
- Secure-context and browser media API availability.
- Runtime `MediaRecorder` MIME support.
- Bounded microphone recording, cancellation, and media-track cleanup.
- Resumable staged upload from the browser.
- Backend byte-size and hash verification.
- Explicit deletion of the completed staged upload.
- Reload/disable cleanup receipts for active recording and upload resources.
- Drawer activation counters and a responsive-layout/accessibility self-check.
- Sanitized discovery of any host API capable of invoking Lumiverse's configured STT connection.
- Native `ctx.stt` provider discovery, configured-connection capture, interim/final reconciliation, cancellation, and teardown cleanup.
- Forward-compatible conformance testing for the proposed `stt-invocation-v1` API.
- Deterministic audio edge-case checks and device/visibility/track-ending observations.
- A numbered-paragraph composition fixture with long text, diff, edit history, focus, keyboard, and narrow-layout checks.
- Explicitly authorized append-only and append-with-generation tests in a disposable chat.
- Sanitized JSON evidence export.

The probe declares only Lumiverse's `media` permission and does not read chat messages, connection identifiers, or credentials. Native provider discovery does not start the microphone; configured-connection capture begins only from the explicit start button and may send audio to the user's configured STT provider under that provider's policy. The live transcript is visible in the drawer but excluded from the JSON export, which retains only sanitized metadata such as length, hash, lifecycle counts, and error names. Chat mutation is possible only after an explicit disposable-chat confirmation: append-only requests `chat_mutation`, while append-and-generate also requests `generation` and can incur configured-provider usage. Recorded audio is not retained after the page or extension is unloaded, and a completed historical conformance upload is deleted by the backend in `finally`.

### Build verification

```bash
npm ci
npm test
```

The compiled `dist/backend.js` and `dist/frontend.js` files are committed so the VPS can install the branch without relying on its extension builder.

### Remote test procedure

The following procedure is historical and applies to probe 0.6.x, not the current `development` build. Current Phase 1 verification is maintained in `PHASE1-VALIDATION.md`.

#### Native STT 0.6.x focused test

1. For historical reproduction only, check out commit `1130daa` and verify the displayed probe version is `0.6.1`. Approve the declared `media` permission if Lumiverse asks during installation.
2. Open **JarvisType Probe** and select **Discover native providers**. This action must not start the microphone.
3. Confirm the status says the configured connection is available. If it does not, download the JSON and stop; do not continue with capture.
4. Select **Start configured STT**. If Lumiverse requests `media`, approve it and then select **Start configured STT** a second time as instructed.
5. After the status says it is listening, say: “JarvisType uses a Pip-Boy. Caesar is spelled C-A-E-S-A-R.” Watch the visible transcript, then select **Stop and finalize**.
6. Confirm the status reports a passed transcription and an authoritative final transcript. `genuine-interim` means live partials were observed; `batch-only` is also a valid API run but leaves genuine provider partials unconfirmed.
7. Start another run, speak briefly, and select **Cancel and discard** while it is listening. Confirm cancellation passes and the visible transcript is discarded.
8. Select **Download JSON** and retain this first report. Under `nativeStt`, confirm `apiAvailable: true`, an available `connection` provider, a passing `liveRun`, a passing `cancellationRun` with `aborted: true`, and `lateResultCount: 0`. Confirm no transcript text or audio appears in the file.
9. For teardown cleanup, start configured STT once more and wait for the listening status. While it is active, reload Lumiverse or disable and re-enable the extension.
10. Reopen the probe and select **Download JSON** again. Confirm the recovered cleanup receipt has `nativeSttWasActive: true`, `nativeSttCancelRequested: true`, and `passed: true`.

Keep both JSON reports. Do not post them publicly without reviewing `origin` and `userAgent`; neither is a credential, but both describe the test environment.

#### Full regression procedure

1. For historical reproduction only, install commit `1130daa` using the VPS deployment workflow.
2. Enable **JarvisType Phase 0 Probe**. Probe 0.6.1 should declare only the `media` permission.
3. Open **JarvisType Probe** from the chat input-bar Extras menu. Confirm that **Input-action activations** and **Drawer activations** increase once, then open the same drawer through `Ctrl+K` and confirm only the drawer count increases.
4. Reload Lumiverse. Confirm there is exactly one JarvisType sidebar entry, one Extras action, one command-palette result, and **Active probe instances** is `1`.
5. Confirm that the backend and frontend Lumiverse versions appear in **Host and lifecycle**.
6. Select **Start recording**, grant microphone permission, speak briefly, and select **Stop and keep sample**. Confirm the sample is non-empty and **Tracks stopped** reports **Yes**.
7. Select **Upload and verify sample**. Confirm the final status says the bytes matched and staged-upload deletion was confirmed.
8. Repeat once with **Cancel recording** and once with **Cancel upload**.
9. Start a recording and, while it is active, reload the page or disable then re-enable the extension. Reopen the probe and confirm a cleanup receipt has `recordingWasActive: true`, `tracksStopped: true`, and `passed: true`.
10. Select **Start paced teardown upload** and immediately reload or disable/re-enable the extension while its percentage is still advancing. Confirm a cleanup receipt has `uploadWasActive: true`, `uploadAbortRequested: true`, and `passed: true`. Any interrupted partial upload expires under Lumiverse's staged-upload policy.
11. Select **Run deterministic audio checks** while no recording is active. Confirm zero-byte and oversized samples are rejected and repeated idle terminal actions are ignored.
12. Revoke microphone permission in the browser, select **Start recording**, deny the prompt if one appears, and confirm the export records a capture error such as `NotAllowedError` with all acquired tracks stopped. Restore permission afterward.
13. Start another recording, switch to a different tab and back, and confirm visibility changes are counted. If practical, disconnect or change the active microphone and confirm a device change or unexpected track ending is recorded. Cancel the recording and confirm cleanup.
14. In **Composition UI fixture**, select **Run composition UI check**. Confirm three numbered editable paragraphs, wrapped long text, one deletion and insertion in the diff, three history entries, successful focus movement, and no overflow.
15. Make the drawer as narrow as the host permits. Edit all three paragraphs, inspect the diff and history, then use only `Tab`, `Shift+Tab`, `Enter`, and `Space` to reach and operate every enabled control.
16. Create or open a disposable chat. Check the disposable-chat authorization box and select **Test append only**. Approve `chat_mutation`; confirm exactly one marker is added and no generation starts.
17. In that disposable chat, select **Test append and generation**. Approve `generation`; confirm exactly one marker is added and a normal response begins. This can incur configured-provider usage.
18. Select **Inspect host STT surface**. This inspects API names and capability flags only; it does not send audio or invoke the configured provider.
19. Record the displayed conclusion. **Candidate STT invocation API found** means the exported report contains one or more callable candidate paths. **Only provider-registration surfaces were found** means the host lets extensions supply an STT engine but exposes no callable route to the user's configured engine.
20. Select **Check proposed API**. On Lumiverse 1.2.4, confirm it reports capability version `0`, lists the five missing methods, and does not show a permission prompt.
21. On a host implementing the proposal, record yourself saying “JarvisType uses a Pip-Boy,” select **Check proposed API**, and then select **Grant permission and transcribe sample**. Approve only the `stt` permission.
22. Confirm genuine partials appear incrementally when supported, the final transcript is authoritative, applied/unsupported features are reported, and staged-upload deletion is confirmed. The visible transcript is not included verbatim in exported JSON.
23. Repeat with a longer sample and select **Cancel STT test** after provider processing starts. Confirm the result is aborted, no late text is accepted, and upload deletion is confirmed.
24. Run the focused native STT procedure above, then select **Download JSON** and retain the resulting evidence files. They contain environment and result metadata, cleanup booleans, counters, sanitized API/provider summaries, chat-test booleans, and transcript length/hash, but no audio, transcript text, chat/message identifiers, connection identifiers, settings, or credentials.

Do not post the complete JSON report publicly without reviewing its `origin` and `userAgent` fields. Neither field is a credential, but both describe the test environment.

## Contributing

Proposed product changes should begin with an update to `PRD.md` so implementation and documentation remain aligned. Phase 0 implementation evidence belongs in `PHASE0-VALIDATION.md`.
