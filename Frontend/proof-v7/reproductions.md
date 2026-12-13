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

Observed source area: `ChatInput`/message rendering in the chat page; source inspection is in progress. Must reproduce in an authenticated thread before changing.

## Verification limitation

After the live 360px call observation, a reload redirected the local browser to `/login`. Server logs show Prisma cannot connect to the configured Azure PostgreSQL host, so authenticated 390px and old-thread UI recordings are currently blocked by the local environment. No transcript, API key, or credential values are recorded here.
