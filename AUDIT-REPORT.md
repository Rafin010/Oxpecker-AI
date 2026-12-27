# Oxpecker AI — Audit Report (Phase 0 Gate)

Date: 2026-12-14
Status: **STOPPED — potential credential exposure detected in reachable Git history**

## Critical — credential-like material in Git history

- **Classification:** Confirmed detector match; whether the credential is still valid has not been checked.
- **Evidence:** Secret-pattern scan of reachable Git history matched credential-shaped content in:
  - `Backend/Api Key Stacker/Api key.txt` — commits `b249bc5`, `8020750`, `e414746`.
  - `Backend/app/api/chat.py` — commits `b249bc5`, `8020750`, `e414746`.
  - `Frontend/src/app/api/ai/chat/route.ts` — commits `dfd0035`, `e481cc6`.
- **Impact:** A credential committed to Git may remain exposed to anyone who could access the repository or its clones, even if the file was later removed. Credential validity and provider are unverified.
- **Handling:** Secret values were not displayed, copied into this report, or tested.
- **Required owner action:** Revoke/rotate any affected provider credential immediately. Then coordinate repository history cleanup and verify the rotated credential is absent from all refs before any audit branch or PR is pushed. Review provider usage logs for unexpected use.

## Audit gate

The requested rule says to stop if a repository secret is found. Therefore no further build, route, API, database, security, performance, deployment, or end-to-end audit was run; no fixes, branch creation, commits, push, or PR were made for this audit. The working tree's pre-existing local changes were left untouched.

The detector output did not reveal the credential values. Validity remains unverified, so treat the finding as exposed until the owner completes rotation and repository cleanup.
