# ebook 하네스

주제와 기획 내용을 입력하면 **웹 리서치 → 사실 검증 → 챕터 집필 → EPUB 패키징**을 거쳐 `.epub` 전자책을 자동 생성하는 워크플로우 네이티브 하네스입니다.

charlie-harness 메타 빌더로 생성된 결정적(deterministic) JavaScript Workflow 오케스트레이터이며, 모든 생성 단계 뒤에 적대적 검증 게이트가 붙는 **producer-verifier** 패턴입니다.

---

## 빠른 시작

`ebook` / `전자책` / `epub` / `원고` / `챕터` / `출판` 등을 언급하면 `ebook-harness` 스킬이 자동 트리거되어 `Workflow({name:'ebook'})`를 실행합니다.

직접 호출:

```
Workflow({
  name: 'ebook',
  args: {
    topic: '책 주제',
    plan: '기획 내용 — 대상 독자 / 범위 / 톤 / 구성 의도'
  }
})
```

- `topic` (필수): 책 주제. 없으면 워크플로우가 즉시 종료합니다(큰 소리 실패).
- `plan` (선택): 저작 의도·독자·범위·톤. 생략 시 주제로부터 합리적 범위를 추론합니다.
- `args`에 문자열만 넘기면 그 값을 `topic`으로 취급합니다.

대화로 요청할 때 예시:

```
"사내 LLM 도입 가이드로 ebook 만들어줘.
 기획: 비개발 실무자 대상, 5~7챕터, 실용적이고 친근한 톤, 도입 절차 중심."
```

---

## 파이프라인 (8단계)

```
Plan ─▶ PlanVerify ─▶ Research ─▶ FactVerify ─▶ Write ─▶ Review ─▶ Package ─▶ PackageVerify
```

| 단계 | 에이전트 | 모델 | 하는 일 |
|------|----------|------|---------|
| **Plan** | plan-architect | opus | 주제+기획 → 책 구조(BookOutline): 챕터별 제목·학습목표·핵심논점·리서치 쿼리 + 메타데이터(title/author/language). 후속 SSOT |
| **PlanVerify** | (적대적 3관점) | opus | 개요를 도메인전문가·편집자·리서치리드 관점으로 반박 시도. 과반 reject 시 중단 |
| **Research** | research-collector | haiku | 쿼리별 WebSearch+WebFetch → 원문·URL·게시일·발췌 수집(RawSourceBundle). 판단 없는 fan-out 수집 |
| **FactVerify** | fact-verifier | opus | 클레임마다 **3표 적대적 게이트**. 소스 대조·환각·모순·약한출처 검사. 2표 이상 반박 시 클레임 제거 |
| **Write** | chapter-writer | sonnet | 검증 통과 클레임 + 개요 → 챕터 본문(XHTML/Markdown), 인용 반영(ChapterDraft) |
| **Review** | manuscript-reviewer | opus | 본문 ↔ 개요·검증클레임 대조. 사실일탈·미인용·구조이탈·톤불일치 검수. reject 시 챕터 탈락 |
| **Package** | epub-packager | sonnet | 승인 챕터 + 메타데이터 → EPUB3 조립(mimetype·content.opf·nav.xhtml·챕터 XHTML) → `.epub` 기록 + 구조 점검 |
| **PackageVerify** | (적대적 3관점) | opus | spine/manifest/nav/mimetype 무결성·메타데이터 충실도 최종 검증 |

검증 게이트 4개(PlanVerify, FactVerify, Review, PackageVerify)가 각 생산물을 막아 환각·미인용을 EPUB 진입 전에 차단합니다.

---

## 데이터 흐름

```
plan-architect ──BookOutline──▶ research-collector ──RawSourceBundle──▶ fact-verifier
fact-verifier  ──VerifiedClaimSet──▶ chapter-writer ◀──BookOutline── plan-architect
chapter-writer ──ChapterDraft──▶ manuscript-reviewer ──ApprovedChapter──▶ epub-packager
plan-architect ──BookMetadata──▶ epub-packager ──▶ .epub
```

모든 에이전트 경계는 JSON Schema 계약입니다(`ebook.js` 인라인 스키마가 런타임 정본 SSOT, `.charlie/schemas/*.json`이 그 미러). 필드는 camelCase.

---

## 출력

워크플로우 반환 객체:

```js
{
  epub: { path: '<.epub 경로>', spineOrder: [...], structureChecks: {...} } | null,
  packageApproved: true/false,
  metadata: { title, author, language, ... },
  chapters: { planned, approved: [{chapterId,title}], rejected: [...] },
  claims:   { extracted, verified, approved, killed },
  stats:    { researchBundles, claimsApproved, chaptersApproved, agentCalls, ... }
}
```

`epub.path`가 최종 `.epub` 파일. `packageApproved=false`면 PackageVerify가 반려한 것으로 `packageIssues`를 확인하세요.

---

## 튜닝 파라미터

`.claude/workflows/ebook.js` 상단 상수로 조절합니다.

| 상수 | 기본 | 의미 |
|------|------|------|
| `FACT_VOTES` | 3 | 클레임당 적대적 검증 투표 수 |
| `FACT_REFUTES_REQUIRED` | 2 | 클레임을 제거하는 반박 표 수(≥2/3) |
| `OUTLINE_PERSPECTIVES` | 3 | 개요 검증 관점 수 |
| `PACKAGE_PERSPECTIVES` | 3 | EPUB 검증 관점 수 |
| `MAX_CHAPTERS` | 16 | 개요 최대 챕터 수 |
| `MAX_QUERIES_PER_CHAPTER` | 5 | 챕터당 리서치 쿼리 상한 |
| `MAX_CLAIMS_VERIFIED` | 60 | FactVerify에 진입하는 클레임 전역 상한 |

비용·동적 fan-out은 `budget.total`로 캡되며, 드롭/캡은 전부 `log()`로 가시화됩니다(무성 truncation 없음).

---

## 디렉토리 구조

```
.claude/
  agents/                 # 6개 에이전트 페르소나 (ebook.js가 agentType으로 디스패치)
    plan-architect.md  research-collector.md  fact-verifier.md
    chapter-writer.md  manuscript-reviewer.md epub-packager.md
  workflows/ebook.js      # 결정적 오케스트레이터 (런타임 SSOT)
  skills/ebook-harness/   # 얇은 트리거 스킬 → Workflow({name:'ebook'})
.charlie/
  manifest.json           # SSOT 레지스트리 (에이전트·스킬·워크플로우·스키마)
  schemas/*.json          # 6개 경계 스키마 (ebook.js 인라인 스키마의 미러)
CLAUDE.md                 # 하네스 포인터 + 변경 이력
```

> `.charlie/_builder/`는 하네스를 생성·수정한 빌드 산출물(provenance)이며 런타임 동작과 무관합니다.

---

## 결정성 보장

- 벽시계 시각·난수·인자 없는 날짜 생성자 미사용 — 모든 변형은 `args`·인덱스 기반.
- 동일 `{topic, plan}` 입력 → 동일 구조의 에이전트 호출 셋(재현 가능).
- 실패 시 `resumeFromRunId`로 실패 지점부터 재개, 나머지는 저널 캐시 재사용.

---

## 후속 작업

수정·재실행·보완·확장·재생성 요청도 `ebook-harness` 스킬로 라우팅됩니다. 하네스 자체의 구조 변경(역할 추가, 스키마 변경 등)은 `charlie-harness` 메타 빌더로 수행하세요.
