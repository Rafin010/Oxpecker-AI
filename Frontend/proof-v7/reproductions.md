# Voice assistant v7 — reproduction notes

Environment: local Next.js app on `http://localhost:3000`, voice flag enabled, browser viewport observed at 360px. The authenticated page loaded once, but reload later redirected to login because the local database at `oxpecker-pg-eastasia-26b.postgres.database.azure.com:5432` is unreachable.

## JSON spoken as conversation

Reproduction: start a voice call, ask a short identity or health question, and inspect the assistant transcription/audio. The user's supplied example contains a fenced JSON object with `ack`, `question`, `symptomSummary`, and other internal fields spoken as the reply.

Observed source cause: `liveSystemInstruction()` reused `brainSystem()`, whose output contract says `Return ONLY a JSON object` and includes the internal schema. That prompt is sent directly to Gemini Live from `/api/ai/voice/live-config` and was therefore instructing the spoken model to produce the internal data object.

## Conversation continuity

Reproduction: open an existing sidebar thread, note its thread ID and message count, tap Call, speak one turn, end the call, and check the active thread and sidebar.

Observed source cause: after Gemini Live connects, `VoiceCallScreen.start()` unconditionally calls `createNewThread("ভয়েস কল")`; this makes a duplicate conversation and routes voice transcripts there. The `/session` request also omits the active thread history, so the live model cannot use prior text turns.

## Overlay does not cover the page

Reproduction: on `/chat`, tap Call at 360px, observe the whole screen, composer, page content, waveform, and timer; then end the call.

Observed source cause: the mobile page variant renders a fixed `inset-0` overlay and a mobile `h-full` panel with a solid background, hiding the chat page. The previous browser capture at 360px showed the call filling the viewport, with no page context visible.

## Repeated action buttons

Reproduction: send two ordinary chat messages and compare the action buttons beneath each assistant answer; then start a voice call and inspect any action buttons behind/inside it.

Observed source area: `ChatInput` and the chat page's post-answer action panel. The action panel currently adds the same four generic chips, a doctor link, and a Health ID action after every last bot reply. Source inspection of the Health ID action is still in progress.

## After the first fixes

- Live-output regression test verifies Gemini Live receives spoken-conversation rules, excludes the JSON schema, and includes the active thread context. `voice-language.test.ts`: 56 passed, 0 failed.
- Thread-continuity source now binds the session to `activeThreadId`, seeds recent thread messages as context, and appends call transcriptions to that thread. The call-start code no longer creates a `ভয়েস কল` thread.
- Mobile call source now uses a compact overlay panel with a transparent full-screen hit-test layer; the chat page is not covered by an opaque background. The 360px preview was observed before the latest panel rewrite; updated authenticated screenshots remain blocked by the local login/database issue.
- Call-entry wiring now hides both header pills from the layout state and the smart-input/tablet-navbar entries through a root `data-voice-call-open` selector. The tablet navbar's `/voice-call` new-tab link was replaced with the same-page call event.
- The smart-input call icon now uses the existing solid SVG path (`fill="currentColor"`) at 17px, matching the send icon size; the outline-only Lucide phone was removed from that button.
- Targeted ESLint and `npx tsc --noEmit` passed for the call-entry wiring. The live browser could not be re-authenticated after reload because local Prisma could not reach Azure PostgreSQL.

## Verification limitation

After the live 360px call observation, a reload redirected the local browser to `/login`. Server logs show Prisma cannot connect to the configured Azure PostgreSQL host, so authenticated 390px and old-thread UI recordings are currently blocked by the local environment. No transcript, API key, or credential values are recorded here.
