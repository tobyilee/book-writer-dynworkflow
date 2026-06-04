# Project Harnesses

This project uses workflow-native harnesses built by `charlie-harness`. The single
source of truth (SSOT) for all registered artifacts is `.charlie/manifest.json`.

## Harness Pointers (Trigger Rules)

### ebook harness
- **Trigger:** Any ebook / e-book / 전자책 request — initial generation, chapter
  drafting, structure design, formatting, EPUB export, or publishing.
- **Follow-up trigger:** Re-run / 재실행 / 다시 실행 / update / 업데이트 / revise /
  수정 / 보완 / supplement / extend / refine of any previously generated ebook artifact.
- **Action:** Invoke the `ebook-harness` skill, which calls `Workflow({name:'ebook'})`.
  Do not handle ebook logic inline — all heavy logic lives in
  `.claude/workflows/ebook.js`.
- **Pattern:** producer-verifier. **Design score:** 70/40 (judge-panel aggregate).
- **Components:** agents (plan-architect, research-collector, fact-verifier,
  chapter-writer, manuscript-reviewer, epub-packager), schemas (BookOutline,
  RawSourceBundle, VerifiedClaimSet, ChapterDraft, ApprovedChapter, BookMetadata),
  trigger skill (ebook-harness), workflow (ebook).

## Change Ledger

| build_id | 변경 | 대상 | 사유 |
| --- | --- | --- | --- |
| ebook-build-2026-06-04 | 초기 구성 | ebook 하네스 | 설계 점수 70 / 패턴 producer-verifier |

> Ledger timestamps use the deterministic `build_id` (no wall-clock). Audit drift
> at this build: 0건 — no orphan_file / dangling_ref / version_skew; SSOT in sync.
> Verify: 15 artifacts total, 4 registered, 11 pending_fix (적대적 반박 11건).
