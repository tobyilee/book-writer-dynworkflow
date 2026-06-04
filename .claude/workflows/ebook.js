export const meta = {
  name: 'ebook',
  description: 'Deterministic producer-verifier ebook pipeline: plan a book outline, fan-out research, adversarially fact-verify claims, write chapters, adversarially review the manuscript, then package a validated EPUB3.',
  phases: [
    { title: 'Plan', detail: 'plan-architect (opus) turns topic+plan into a BookOutline — chapters, learning objectives, core arguments, research queries, and book metadata. Single source of truth.' },
    { title: 'PlanVerify', detail: 'Adversarial perspective-diverse verify of the BookOutline (producer gate): coherence, non-redundancy, research-readiness, metadata completeness.' },
    { title: 'Research', detail: 'research-collector (haiku) fan-out per chapter: WebSearch + WebFetch each research query into a RawSourceBundle of raw quotes, URLs, publish dates, sources. No synthesis.' },
    { title: 'FactVerify', detail: 'fact-verifier (opus) 3-vote adversarial gate per claim: cross-check each claim against its source, flag hallucination/contradiction/weak-sourcing, approve only quorum-passing claims with citation meta → VerifiedClaimSet.' },
    { title: 'Write', detail: 'chapter-writer (sonnet) fan-out per chapter: synthesize VerifiedClaimSet + BookOutline into chapter body (XHTML/markdown) with inline citations → ChapterDraft.' },
    { title: 'Review', detail: 'manuscript-reviewer (opus) adversarial gate per chapter: cross-check draft against outline + verified claims for fact-drift, uncited claims, structural/tone deviation → ApprovedChapter.' },
    { title: 'Package', detail: 'epub-packager (sonnet) assembles ApprovedChapters + BookMetadata into EPUB3 (mimetype, content.opf, nav.xhtml, chapter XHTML), writes the .epub, runs an epubcheck-level structural lint.' },
    { title: 'PackageVerify', detail: 'Adversarial perspective-diverse verify of the packaged EPUB (producer gate): spine/manifest/nav/mimetype integrity and metadata fidelity.' },
  ],
}

// ── ebook · producer-verifier ──────────────────────────────────────────────
// buildId: ebook-build-2026-06-04
//
// Data flow (single source of truth = BookOutline from Plan):
//   plan-architect ──BookOutline──▶ research-collector ──RawSourceBundle──▶ fact-verifier
//   fact-verifier  ──VerifiedClaimSet─▶ chapter-writer ◀──BookOutline── plan-architect
//   chapter-writer ──ChapterDraft──▶ manuscript-reviewer ──ApprovedChapter──▶ epub-packager
//   plan-architect ──BookMetadata──▶ epub-packager
//
// Determinism rules honored:
//   - No now()/random()/argless Date. All variation derives from args + array indices.
//   - pipeline(items, ...stages) is the default; parallel() barriers are used ONLY where a
//     downstream agent needs the whole upstream pool assembled first (justified inline).
//   - Every cross-agent boundary returns a schema-validated object via agent(prompt,{schema}).
//   - Model tiers per role: collection/extraction=haiku, synthesis=sonnet, verification=opus.
//   - Every producer artifact passes an adversarial verify step (majority-refute or
//     perspective-diverse) before flowing downstream.
//   - Drops/caps are surfaced via log(). Dynamic fan-out is guarded by budget.total.

// ── Tunables ───────────────────────────────────────────────────────────────
const FACT_VOTES = 3            // adversarial votes per claim (opus)
const FACT_REFUTES_REQUIRED = 2 // ≥2/3 refutes kill a claim
const OUTLINE_PERSPECTIVES = 3  // perspective-diverse verify of the outline
const PACKAGE_PERSPECTIVES = 3  // perspective-diverse verify of the EPUB
const MAX_CHAPTERS = 16         // hard cap on outline size
const MAX_QUERIES_PER_CHAPTER = 5
const MAX_CLAIMS_VERIFIED = 60  // global cap on claims entering FactVerify

// ── budget guard (dynamic fan-out cap) ───────────────────────────────────────
// cap(items, reserve, label): reserve = calls this fan-out must leave for later stages.
// budget.total unset → no cap (logged, as mandated).
function cap(items, reserve, label) {
  const total = budget && typeof budget.total === 'number' ? budget.total : undefined
  if (total === undefined) {
    log('[budget] ' + label + ': budget.total unset → spawning all ' + items.length + ' (no cap; unbounded-spawn caution).')
    return items
  }
  const room = Math.max(0, total - reserve)
  if (items.length <= room) return items
  log('[budget] ' + label + ': budget.total=' + total + ', room=' + room + ' → dropping ' + (items.length - room) + '/' + items.length + ' (cap).')
  return items.slice(0, room)
}

// ── Schemas (cross-agent boundaries) ─────────────────────────────────────────
// BookOutline — plan-architect → research-collector & chapter-writer (SSOT).
const BOOK_OUTLINE_SCHEMA = {
  type: 'object',
  required: ['metadata', 'chapters'],
  properties: {
    metadata: {
      type: 'object',
      required: ['title', 'author', 'language'],
      properties: {
        title: { type: 'string' },
        author: { type: 'string' },
        language: { type: 'string' },
        subtitle: { type: 'string' },
        description: { type: 'string' },
        identifier: { type: 'string' },
      },
    },
    chapters: {
      type: 'array', minItems: 1, maxItems: MAX_CHAPTERS,
      items: {
        type: 'object',
        required: ['id', 'title', 'learningObjectives', 'coreArguments', 'researchQueries'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          learningObjectives: { type: 'array', minItems: 1, items: { type: 'string' } },
          coreArguments: { type: 'array', minItems: 1, items: { type: 'string' } },
          researchQueries: { type: 'array', minItems: 1, maxItems: MAX_QUERIES_PER_CHAPTER, items: { type: 'string' } },
        },
      },
    },
    arc: { type: 'string' },
  },
}

// Perspective-diverse outline verdict (adversarial producer gate).
const OUTLINE_VERDICT_SCHEMA = {
  type: 'object',
  required: ['reject', 'issues', 'confidence'],
  properties: {
    reject: { type: 'boolean' },
    confidence: { enum: ['high', 'medium', 'low'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'detail'],
        properties: {
          kind: { enum: ['incoherence', 'redundancy', 'thin-research', 'metadata-gap', 'scope-drift', 'other'] },
          detail: { type: 'string' },
          chapterId: { type: 'string' },
        },
      },
    },
  },
}

// RawSourceBundle — research-collector → fact-verifier (raw, no synthesis).
const RAW_SOURCE_BUNDLE_SCHEMA = {
  type: 'object',
  required: ['chapterId', 'sources'],
  properties: {
    chapterId: { type: 'string' },
    sources: {
      type: 'array', maxItems: 12,
      items: {
        type: 'object',
        required: ['url', 'claims'],
        properties: {
          url: { type: 'string' },
          title: { type: 'string' },
          publishDate: { type: 'string' },
          sourceType: { enum: ['primary', 'secondary', 'reference', 'blog', 'forum', 'unknown'] },
          claims: {
            type: 'array', maxItems: 6,
            items: {
              type: 'object',
              required: ['claim', 'quote'],
              properties: {
                claim: { type: 'string' },
                quote: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
}

// fact-verifier per-claim verdict (one adversarial vote).
const FACT_VERDICT_SCHEMA = {
  type: 'object',
  required: ['refuted', 'reason', 'confidence'],
  properties: {
    refuted: { type: 'boolean' },
    reason: { type: 'string' },
    confidence: { enum: ['high', 'medium', 'low'] },
    flag: { enum: ['hallucination', 'contradiction', 'weak-source', 'quote-mismatch', 'none'] },
  },
}

// ChapterDraft — chapter-writer → manuscript-reviewer.
const CHAPTER_DRAFT_SCHEMA = {
  type: 'object',
  required: ['chapterId', 'title', 'body', 'format', 'citationsUsed'],
  properties: {
    chapterId: { type: 'string' },
    title: { type: 'string' },
    body: { type: 'string' },
    format: { enum: ['xhtml', 'markdown'] },
    citationsUsed: { type: 'array', items: { type: 'string' } },
  },
}

// manuscript-reviewer verdict → gates ApprovedChapter.
const REVIEW_VERDICT_SCHEMA = {
  type: 'object',
  required: ['reject', 'issues', 'confidence'],
  properties: {
    reject: { type: 'boolean' },
    confidence: { enum: ['high', 'medium', 'low'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'detail'],
        properties: {
          kind: { enum: ['fact-drift', 'uncited-claim', 'structure-deviation', 'tone-mismatch', 'other'] },
          detail: { type: 'string' },
        },
      },
    },
  },
}

// epub-packager → packaged EPUB descriptor.
const EPUB_PACKAGE_SCHEMA = {
  type: 'object',
  required: ['epubPath', 'manifestItems', 'spineOrder', 'structureChecks'],
  properties: {
    epubPath: { type: 'string' },
    manifestItems: { type: 'array', items: { type: 'string' } },
    spineOrder: { type: 'array', items: { type: 'string' } },
    structureChecks: {
      type: 'object',
      required: ['mimetypeOk', 'opfValid', 'navValid'],
      properties: {
        mimetypeOk: { type: 'boolean' },
        opfValid: { type: 'boolean' },
        navValid: { type: 'boolean' },
        epubcheckLevel: { type: 'string' },
        warnings: { type: 'array', items: { type: 'string' } },
      },
    },
  },
}

// Perspective-diverse EPUB verdict (adversarial producer gate).
const PACKAGE_VERDICT_SCHEMA = {
  type: 'object',
  required: ['reject', 'issues', 'confidence'],
  properties: {
    reject: { type: 'boolean' },
    confidence: { enum: ['high', 'medium', 'low'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'detail'],
        properties: {
          kind: { enum: ['spine-mismatch', 'manifest-gap', 'nav-broken', 'mimetype-bad', 'metadata-drift', 'other'] },
          detail: { type: 'string' },
        },
      },
    },
  },
}

// ── Input ────────────────────────────────────────────────────────────────────
// args carries topic + plan: a string, or {topic, plan, title?, author?, language?}.
const RAW = (typeof args === 'object' && args) ? args : { topic: (typeof args === 'string' ? args : '') }
const TOPIC = (RAW.topic || '').toString().trim()
const PLAN = (RAW.plan || '').toString().trim()
if (!TOPIC) {
  return { error: "No topic provided. Pass Workflow({name:'ebook', args:{topic:'<subject>', plan:'<intent/audience/scope/tone>'}})." }
}
log('topic: ' + TOPIC.slice(0, 80) + (TOPIC.length > 80 ? '…' : ''))

// ════════════════════════════════════════════════════════════════════════════
// PHASE 1 — Plan  (producer: plan-architect, opus)
// ════════════════════════════════════════════════════════════════════════════
phase('Plan')
const outline = await agent(
  '## plan-architect — Book Outline (single source of truth)\n\n' +
  '**Topic:** ' + TOPIC + '\n' +
  '**Plan (authorial intent / audience / scope / tone):**\n' + (PLAN || '(none supplied — infer a sensible audience and scope from the topic)') + '\n\n' +
  '## Task\n' +
  'Design a complete, internally consistent book outline. Prefer a tight, deep structure over a sprawling one.\n' +
  'For EACH chapter provide: a stable id (e.g. "ch1"), a title, ≥1 learning objective, ≥1 distinct core argument, and 1-' + MAX_QUERIES_PER_CHAPTER + ' concrete research queries a downstream agent can run verbatim against a search engine.\n' +
  'Chapters must follow a logical arc (foundation → mechanics → application → synthesis) and must NOT overlap in core argument.\n' +
  'Also produce book metadata: title, author, language (BCP-47, e.g. "en" or "ko"); optionally subtitle, description, identifier.\n\n' +
  'Determinism: given the same topic+plan, keep chapter count and arc stable.\n' +
  'Structured output only.',
  { label: 'plan:outline', phase: 'Plan', model: 'opus', agentType: 'plan-architect', schema: BOOK_OUTLINE_SCHEMA }
)
if (!outline || !outline.chapters || outline.chapters.length === 0) {
  return { error: 'plan-architect produced no usable outline.' }
}
log('outline: "' + outline.metadata.title + '" — ' + outline.chapters.length + ' chapters')

// ── PHASE 1b — PlanVerify (adversarial producer gate, perspective-diverse, opus) ──
// Barrier is intentional: the full outline must exist before it can be adjudicated;
// each perspective reviews the SAME complete artifact, so parallel() over perspectives.
phase('PlanVerify')
const OUTLINE_PERSPECTIVE_LENS = [
  'a domain expert hunting for factual incoherence and a broken learning arc',
  'a developmental editor hunting for redundant/overlapping chapters and scope drift',
  'a research lead checking every chapter has runnable, high-signal research queries and that metadata (title/author/language) is complete and valid',
]
const outlineBlock =
  'Title: ' + outline.metadata.title + ' | Author: ' + outline.metadata.author + ' | Language: ' + outline.metadata.language + '\n' +
  (outline.arc ? 'Arc: ' + outline.arc + '\n' : '') +
  outline.chapters.map((c, i) =>
    '[' + i + '] ' + c.id + ' · ' + c.title + '\n' +
    '   objectives: ' + c.learningObjectives.join('; ') + '\n' +
    '   arguments: ' + c.coreArguments.join('; ') + '\n' +
    '   queries: ' + c.researchQueries.join(' | ')
  ).join('\n')

const outlineVerdicts = (await parallel(
  OUTLINE_PERSPECTIVE_LENS.slice(0, OUTLINE_PERSPECTIVES).map((lens, p) => () =>
    agent(
      '## Adversarial Outline Verifier (perspective ' + (p + 1) + '/' + OUTLINE_PERSPECTIVES + ')\n\n' +
      'Review as **' + lens + '**. Be skeptical: try to REJECT this outline.\n\n' +
      '**Topic:** ' + TOPIC + '\n**Plan:** ' + (PLAN || '(inferred)') + '\n\n' +
      '## Outline under review\n' + outlineBlock + '\n\n' +
      '## Checklist\n' +
      '1. Coherence: does the chapter arc build logically toward the stated objectives?\n' +
      '2. Non-redundancy: do any two chapters share a core argument? (overlap is a defect)\n' +
      '3. Research-readiness: is every research query concrete and runnable, not vague?\n' +
      '4. Metadata: are title/author/language present and valid (language is a real BCP-47 code)?\n' +
      '5. Scope: does the outline stay on the declared topic/audience without drifting?\n\n' +
      'reject=true if any material defect exists. Default reject=true if uncertain. Cite the chapterId for each issue.\n' +
      'Structured output only.',
      { label: 'planverify:p' + p, phase: 'PlanVerify', model: 'opus', schema: OUTLINE_VERDICT_SCHEMA }
    )
  )
)).filter(Boolean)

const outlineRejects = outlineVerdicts.filter(v => v.reject).length
const outlineIssues = outlineVerdicts.flatMap(v => v.issues || [])
if (outlineVerdicts.length === 0 || outlineRejects > outlineVerdicts.length / 2) {
  return {
    error: 'BookOutline rejected by adversarial verify (' + outlineRejects + '/' + outlineVerdicts.length + ' reject).',
    outline,
    issues: outlineIssues,
  }
}
log('PlanVerify: ' + (outlineVerdicts.length - outlineRejects) + '/' + outlineVerdicts.length + ' pass' + (outlineIssues.length ? ' (' + outlineIssues.length + ' advisory issues)' : ''))

// ════════════════════════════════════════════════════════════════════════════
// PHASE 2 — Research  (producer: research-collector, haiku · cheap fan-out)
// PHASE 3 — FactVerify (verifier: fact-verifier, opus · adversarial gate)
// pipeline: per-chapter collect → flatten claims → 3-vote verify. No barrier between
// collectors (each chapter is independent); verification needs the global claim pool,
// so its parallel() barrier is justified below.
// ════════════════════════════════════════════════════════════════════════════
phase('Research')
// Reserve later-stage calls so fan-out doesn't exhaust the budget: verify (claims*votes)
// + write (chapters) + review (chapters) + package (1) + packageVerify (perspectives) + 1 synth slack.
const reserveAfterResearch =
  MAX_CLAIMS_VERIFIED * FACT_VOTES +
  outline.chapters.length * 2 +
  1 + PACKAGE_PERSPECTIVES + 1
const researchChapters = cap(outline.chapters, reserveAfterResearch, 'research-collector')

const bundles = (await pipeline(
  researchChapters,
  // stage 1 — research-collector (haiku): WebSearch + WebFetch each query, package raw.
  ch => agent(
    '## research-collector — raw source bundle for chapter "' + ch.title + '"\n\n' +
    'Chapter id: ' + ch.id + '\n' +
    'Core arguments to source: ' + ch.coreArguments.join('; ') + '\n' +
    'Run these research queries (use WebSearch, then WebFetch the best results):\n' +
    ch.researchQueries.map((q, i) => '  ' + (i + 1) + '. ' + q).join('\n') + '\n\n' +
    '## Task\n' +
    'For each query: WebSearch, pick the most credible results, WebFetch them, and extract raw factual claims.\n' +
    'Each claim MUST carry a verbatim supporting quote and live under its source URL (with title, publish date, source type if visible).\n' +
    'Do NOT synthesize, judge, or editorialize — collect raw material only. If a fetch fails or is irrelevant, omit it.\n' +
    'Structured output only.',
    { label: 'research:' + ch.id, phase: 'Research', model: 'haiku', agentType: 'research-collector', schema: RAW_SOURCE_BUNDLE_SCHEMA }
  ).then(b => {
    if (!b) return null
    const n = (b.sources || []).reduce((a, s) => a + (s.claims ? s.claims.length : 0), 0)
    log('research ' + ch.id + ': ' + (b.sources || []).length + ' sources, ' + n + ' claims')
    return { chapterId: ch.id, sources: b.sources || [] }
  }).catch(e => {
    log('research ' + ch.id + ' failed: ' + (e.message || e))
    return { chapterId: ch.id, sources: [] }
  })
)).filter(Boolean)

// Flatten to a global claim pool, keyed by chapter, ready for adversarial verification.
const allClaims = bundles.flatMap(b =>
  (b.sources || []).flatMap(s =>
    (s.claims || []).map(c => ({
      chapterId: b.chapterId,
      claim: c.claim,
      quote: c.quote,
      url: s.url,
      sourceType: s.sourceType || 'unknown',
      publishDate: s.publishDate || '',
    }))
  )
)
const claimsToVerify = cap(allClaims, 0, 'fact-verify-pool').slice(0, MAX_CLAIMS_VERIFIED)
if (allClaims.length > claimsToVerify.length) {
  log('FactVerify: capping claim pool ' + allClaims.length + ' → ' + claimsToVerify.length)
}
log('Research done: ' + bundles.length + ' bundles → ' + allClaims.length + ' claims → verifying ' + claimsToVerify.length)

// ── PHASE 3 — FactVerify (adversarial 3-vote gate, opus) ──
// Barrier: the claim pool must be fully assembled and capped before ranking/verifying.
phase('FactVerify')
const verifiedClaims = claimsToVerify.length === 0 ? [] : (await parallel(
  claimsToVerify.map(c => () =>
    parallel(
      Array.from({ length: FACT_VOTES }, (_, v) => () =>
        agent(
          '## fact-verifier — adversarial claim check (voter ' + (v + 1) + '/' + FACT_VOTES + ')\n\n' +
          'Be SKEPTICAL. Try to REFUTE this claim. ≥' + FACT_REFUTES_REQUIRED + '/' + FACT_VOTES + ' refutes kill it.\n\n' +
          '**Claim:** "' + c.claim + '"\n' +
          '**Source:** ' + c.url + ' (' + c.sourceType + (c.publishDate ? ', ' + c.publishDate : '') + ')\n' +
          '**Supporting quote:** "' + c.quote + '"\n\n' +
          '## Checklist\n' +
          '1. Does the quote actually support the claim, or is it an overreach/misread? (quote-mismatch)\n' +
          '2. Is the claim contradicted by other credible evidence? (WebSearch if needed — contradiction)\n' +
          '3. Is the source strong enough for the claim? Extraordinary claims need primary sources. (weak-source)\n' +
          '4. Does the claim assert facts the source never states? (hallucination)\n\n' +
          'refuted=true if quote-mismatch / contradicted / weak-source-for-strong-claim / hallucination. Default refuted=true if uncertain.\n' +
          'Set flag to the dominant failure mode, or "none" if it passes.\n' +
          'Structured output only.',
          { label: 'factverify:' + c.chapterId + ':v' + v, phase: 'FactVerify', model: 'opus', agentType: 'fact-verifier', schema: FACT_VERDICT_SCHEMA }
        )
      )
    ).then(verdicts => {
      const valid = verdicts.filter(Boolean)
      const refutes = valid.filter(v => v.refuted).length
      const survives = valid.length >= FACT_REFUTES_REQUIRED && refutes < FACT_REFUTES_REQUIRED
      return { ...c, refutes, votesCounted: valid.length, survives, verdicts: valid }
    })
  )
)).filter(Boolean)

const approvedClaims = verifiedClaims.filter(c => c.survives)
const killedClaims = verifiedClaims.filter(c => !c.survives)
log('FactVerify done: ' + verifiedClaims.length + ' claims → ' + approvedClaims.length + ' approved, ' + killedClaims.length + ' killed')

// VerifiedClaimSet, regrouped by chapter for the writer.
const claimsByChapter = new Map()
for (const ch of outline.chapters) claimsByChapter.set(ch.id, [])
for (const c of approvedClaims) {
  if (!claimsByChapter.has(c.chapterId)) claimsByChapter.set(c.chapterId, [])
  claimsByChapter.get(c.chapterId).push({
    claim: c.claim, quote: c.quote, url: c.url,
    citation: '[' + c.url + ']', vote: (c.votesCounted - c.refutes) + '-' + c.refutes,
  })
}

// ════════════════════════════════════════════════════════════════════════════
// PHASE 4 — Write  (producer: chapter-writer, sonnet · synthesis)
// PHASE 5 — Review (verifier: manuscript-reviewer, opus · adversarial gate)
// pipeline: per-chapter write → review. Chapters are independent → no cross-item barrier.
// ════════════════════════════════════════════════════════════════════════════
phase('Write')
const reserveAfterWrite = outline.chapters.length /* review */ + 1 + PACKAGE_PERSPECTIVES
const writeChapters = cap(outline.chapters, reserveAfterWrite, 'chapter-writer')

const reviewed = (await pipeline(
  writeChapters,
  // stage 1 — chapter-writer (sonnet): synthesize verified claims + outline into a chapter.
  ch => {
    const cset = claimsByChapter.get(ch.id) || []
    const claimBlock = cset.length
      ? cset.map((c, i) => '  [' + i + '] ' + c.claim + '\n     quote: "' + c.quote + '"\n     cite: ' + c.citation).join('\n')
      : '  (no verified claims survived — write conceptually from the outline ONLY; make NO unsupported factual assertions.)'
    return agent(
      '## chapter-writer — chapter "' + ch.title + '" (' + ch.id + ')\n\n' +
      'Language: ' + outline.metadata.language + ' · Book: "' + outline.metadata.title + '"\n' +
      'Learning objectives: ' + ch.learningObjectives.join('; ') + '\n' +
      'Core arguments (must all be developed): ' + ch.coreArguments.join('; ') + '\n\n' +
      '## Verified claims you MAY cite (and ONLY these for factual assertions)\n' + claimBlock + '\n\n' +
      '## Task\n' +
      'Write the chapter body. Every factual assertion must trace to a verified claim above and carry its citation inline.\n' +
      'Maintain a consistent tone and a clear structure (intro → development of each core argument → recap).\n' +
      'Prefer xhtml (valid, EPUB3-ready: <section>, <h2>, <p>, <cite>); markdown is acceptable. Declare which format you used.\n' +
      'List every citation marker you actually placed in citationsUsed.\n' +
      'Structured output only.',
      { label: 'write:' + ch.id, phase: 'Write', model: 'sonnet', agentType: 'chapter-writer', schema: CHAPTER_DRAFT_SCHEMA }
    ).then(draft => {
      if (!draft) return null
      log('write ' + ch.id + ': ' + draft.format + ', ' + (draft.body ? draft.body.length : 0) + ' chars, ' + (draft.citationsUsed || []).length + ' cites')
      return { ch, draft, cset }
    }).catch(e => {
      log('write ' + ch.id + ' failed: ' + (e.message || e))
      return null
    })
  },
  // stage 2 — manuscript-reviewer (opus): adversarial gate vs outline + verified claims.
  bundle => {
    if (!bundle) return null
    const { ch, draft, cset } = bundle
    const allowed = cset.length ? cset.map((c, i) => '  [' + i + '] ' + c.claim + ' — cite ' + c.citation).join('\n') : '  (none)'
    return agent(
      '## manuscript-reviewer — final quality gate for chapter "' + ch.title + '" (' + ch.id + ')\n\n' +
      'Be adversarial: try to REJECT this draft before it reaches EPUB packaging.\n\n' +
      '## Outline contract\n' +
      'Objectives: ' + ch.learningObjectives.join('; ') + '\n' +
      'Core arguments (all must be present): ' + ch.coreArguments.join('; ') + '\n\n' +
      '## Verified claims that may be cited\n' + allowed + '\n\n' +
      '## Draft (' + draft.format + ')\n' + (draft.body || '').slice(0, 8000) + '\n\n' +
      '## Checklist\n' +
      '1. fact-drift: any factual statement NOT backed by a verified claim above?\n' +
      '2. uncited-claim: any assertion that should cite but does not?\n' +
      '3. structure-deviation: are all core arguments developed; is the structure coherent?\n' +
      '4. tone-mismatch: is tone consistent with a published book chapter?\n\n' +
      'reject=true if any material defect. Default reject=true if uncertain.\n' +
      'Structured output only.',
      { label: 'review:' + ch.id, phase: 'Review', model: 'opus', agentType: 'manuscript-reviewer', schema: REVIEW_VERDICT_SCHEMA }
    ).then(verdict => {
      const ok = verdict && !verdict.reject
      log('review ' + ch.id + ': ' + (ok ? '✓ approved' : '✗ rejected') + ((verdict && verdict.issues && verdict.issues.length) ? ' (' + verdict.issues.length + ' issues)' : ''))
      return { ch, draft, verdict: verdict || { reject: true, issues: [{ kind: 'other', detail: 'reviewer returned nothing' }], confidence: 'low' }, approved: ok }
    }).catch(e => {
      log('review ' + ch.id + ' failed: ' + (e.message || e))
      return { ch, draft, verdict: { reject: true, issues: [{ kind: 'other', detail: e.message || String(e) }], confidence: 'low' }, approved: false }
    })
  }
)).filter(Boolean)

// Review runs fused inside the pipeline's stage-2 (per-chapter, no cross-item barrier);
// emit the phase marker here so meta.phases maps 1:1 with phase() calls.
phase('Review')
// ApprovedChapter set, kept in outline order for a stable spine.
const approvedChapters = outline.chapters
  .map(ch => reviewed.find(r => r.ch.id === ch.id))
  .filter(r => r && r.approved)
  .map(r => ({ chapterId: r.ch.id, title: r.ch.title, body: r.draft.body, format: r.draft.format, citationsUsed: r.draft.citationsUsed || [] }))
const rejectedChapters = reviewed.filter(r => !r.approved).map(r => ({ chapterId: r.ch.id, issues: r.verdict.issues }))
log('Review done: ' + approvedChapters.length + '/' + outline.chapters.length + ' chapters approved')

if (approvedChapters.length === 0) {
  return {
    error: 'No chapters survived manuscript review — nothing to package.',
    metadata: outline.metadata,
    rejected: rejectedChapters,
    stats: { chapters: outline.chapters.length, claimsApproved: approvedClaims.length, claimsKilled: killedClaims.length },
  }
}

// ════════════════════════════════════════════════════════════════════════════
// PHASE 6 — Package  (producer: epub-packager, sonnet · deterministic format)
// Single agent: assembling one EPUB from the approved set is one synthesis task,
// not a cross-agent fan-out → no parallel() barrier needed.
// ════════════════════════════════════════════════════════════════════════════
phase('Package')
const meta = outline.metadata // BookMetadata edge: plan-architect → epub-packager
const chaptersForPackaging = approvedChapters
  .map((c, i) => '  ' + (i + 1) + '. ' + c.chapterId + ' · "' + c.title + '" (' + c.format + ', ' + c.body.length + ' chars)')
  .join('\n')

const epub = await agent(
  '## epub-packager — assemble EPUB3\n\n' +
  '**Book metadata:** title="' + meta.title + '", author="' + meta.author + '", language="' + meta.language + '"' +
  (meta.identifier ? ', identifier="' + meta.identifier + '"' : '') + (meta.subtitle ? ', subtitle="' + meta.subtitle + '"' : '') + '\n' +
  'Build id: ebook-build-2026-06-04\n\n' +
  '## Approved chapters (spine order is exactly this order)\n' + chaptersForPackaging + '\n\n' +
  'Chapter bodies (verbatim content to wrap into XHTML documents) are available in the run context; preserve them faithfully.\n\n' +
  '## Task\n' +
  '1. Build a valid EPUB3 structure: `mimetype` (uncompressed, "application/epub+zip"), `META-INF/container.xml`, `OEBPS/content.opf`, `OEBPS/nav.xhtml`, and one XHTML document per chapter.\n' +
  '2. content.opf: metadata (dc:title, dc:creator, dc:language, dc:identifier — derive a stable identifier from the build id if none given), a manifest covering every file, and a spine in the order listed above.\n' +
  '3. nav.xhtml: an EPUB3 <nav epub:type="toc"> linking every chapter in order.\n' +
  '4. Zip into a single .epub at a deterministic path under the project (e.g. ./dist/<slug>.epub).\n' +
  '5. Run an epubcheck-level structural lint: mimetype correctness, OPF validity, manifest/spine consistency, nav integrity. Report results — do not silently pass.\n\n' +
  'Return the epub path, manifest item list, spine order, and structure checks. Structured output only.',
  { label: 'package:epub', phase: 'Package', model: 'sonnet', agentType: 'epub-packager', schema: EPUB_PACKAGE_SCHEMA }
)
if (!epub) {
  return {
    error: 'epub-packager produced no package.',
    metadata: meta,
    approvedChapters: approvedChapters.map(c => ({ chapterId: c.chapterId, title: c.title })),
  }
}
log('Package: ' + epub.epubPath + ' — ' + epub.spineOrder.length + ' in spine, ' + epub.manifestItems.length + ' manifest items')

// ── PHASE 7 — PackageVerify (adversarial producer gate, perspective-diverse, opus) ──
// Barrier: every perspective audits the SAME completed package → parallel() over perspectives.
phase('PackageVerify')
const PACKAGE_PERSPECTIVE_LENS = [
  'an epubcheck-strict validator auditing mimetype, OPF schema, and manifest completeness',
  'a reading-system QA checking spine order and nav.xhtml link integrity against the approved chapter list',
  'a metadata steward checking dc:title/dc:creator/dc:language fidelity to the book metadata',
]
const checkBlock =
  'epubPath: ' + epub.epubPath + '\n' +
  'manifestItems: ' + epub.manifestItems.join(', ') + '\n' +
  'spineOrder: ' + epub.spineOrder.join(' → ') + '\n' +
  'structureChecks: mimetypeOk=' + epub.structureChecks.mimetypeOk + ', opfValid=' + epub.structureChecks.opfValid + ', navValid=' + epub.structureChecks.navValid +
  (epub.structureChecks.epubcheckLevel ? ', epubcheck=' + epub.structureChecks.epubcheckLevel : '') + '\n' +
  'expected spine (approved order): ' + approvedChapters.map(c => c.chapterId).join(' → ')

const pkgVerdicts = (await parallel(
  PACKAGE_PERSPECTIVE_LENS.slice(0, PACKAGE_PERSPECTIVES).map((lens, p) => () =>
    agent(
      '## Adversarial EPUB Verifier (perspective ' + (p + 1) + '/' + PACKAGE_PERSPECTIVES + ')\n\n' +
      'Review as **' + lens + '**. Be skeptical: try to REJECT this package.\n\n' +
      '**Book metadata:** title="' + meta.title + '", author="' + meta.author + '", language="' + meta.language + '"\n\n' +
      '## Package under review\n' + checkBlock + '\n\n' +
      '## Checklist\n' +
      '1. mimetype: present, uncompressed, exactly "application/epub+zip"?\n' +
      '2. manifest: every chapter XHTML + nav + opf referenced; no dangling/missing items?\n' +
      '3. spine: order matches the approved chapter order above exactly?\n' +
      '4. nav: nav.xhtml is valid EPUB3 toc linking every chapter?\n' +
      '5. metadata: dc:title/dc:creator/dc:language faithful to the book metadata?\n\n' +
      'reject=true on any structural or fidelity defect. Default reject=true if uncertain.\n' +
      'Structured output only.',
      { label: 'pkgverify:p' + p, phase: 'PackageVerify', model: 'opus', schema: PACKAGE_VERDICT_SCHEMA }
    )
  )
)).filter(Boolean)

const pkgRejects = pkgVerdicts.filter(v => v.reject).length
const pkgIssues = pkgVerdicts.flatMap(v => v.issues || [])
const packageApproved = pkgVerdicts.length > 0 && pkgRejects <= pkgVerdicts.length / 2
log('PackageVerify: ' + (pkgVerdicts.length - pkgRejects) + '/' + pkgVerdicts.length + ' pass' + (pkgIssues.length ? ' (' + pkgIssues.length + ' issues)' : ''))

// ── Final result ─────────────────────────────────────────────────────────────
return {
  buildId: 'ebook-build-2026-06-04',
  topic: TOPIC,
  metadata: meta,
  epub: packageApproved ? { path: epub.epubPath, spineOrder: epub.spineOrder, structureChecks: epub.structureChecks } : null,
  packageApproved,
  packageIssues: pkgIssues,
  chapters: {
    planned: outline.chapters.length,
    approved: approvedChapters.map(c => ({ chapterId: c.chapterId, title: c.title })),
    rejected: rejectedChapters,
  },
  claims: {
    extracted: allClaims.length,
    verified: verifiedClaims.length,
    approved: approvedClaims.length,
    killed: killedClaims.length,
  },
  outlineIssues,
  stats: {
    chapters: outline.chapters.length,
    researchBundles: bundles.length,
    claimsExtracted: allClaims.length,
    claimsVerified: claimsToVerify.length,
    claimsApproved: approvedClaims.length,
    chaptersApproved: approvedChapters.length,
    agentCalls:
      1 + OUTLINE_PERSPECTIVES +
      researchChapters.length +
      claimsToVerify.length * FACT_VOTES +
      writeChapters.length * 2 +
      1 + PACKAGE_PERSPECTIVES,
  },
}
