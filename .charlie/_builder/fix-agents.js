export const meta = {
  name: 'fix-ebook-agents',
  description: 'Align each ebook agent .md output protocol to the canonical ebook.js runtime schema (camelCase SSOT), strip invented/snake_case fields and hardcoded dates, then adversarially verify the alignment.',
  phases: [
    { title: 'Align', detail: 'Per role: rewrite agent .md output protocol to match ebook.js inline schema exactly; write to disk.' },
    { title: 'Verify', detail: 'Per role: adversarially check the rewritten .md documents the canonical fields and no stale field names remain.' },
  ],
}

const root = '/Users/tobylee/workspace/sandbox/cha'

// Canonical runtime contract (mirrors .claude/workflows/ebook.js inline *_SCHEMA — the SSOT).
const ROLES = [
  {
    name: 'plan-architect',
    returns: 'BookOutline',
    contract:
      'Return object = { metadata: { title:string, author:string, language:string(BCP-47), subtitle?:string, description?:string, identifier?:string }, ' +
      'chapters: [ { id:string(e.g. "ch1"), title:string, learningObjectives:string[](>=1), coreArguments:string[](>=1), researchQueries:string[](>=1, <=5) } ](1..16), arc?:string }. ' +
      'Exact key names, camelCase. NO meta/coreArgument(singular)/index/chapter_number/keyTopics/estimatedWordCount/book_id/schema_version.',
  },
  {
    name: 'research-collector',
    returns: 'RawSourceBundle',
    contract:
      'Return object = { chapterId:string, sources: [ { url:string, title?:string, publishDate?:string, sourceType?:enum(primary|secondary|reference|blog|forum|unknown), ' +
      'claims: [ { claim:string, quote:string } ](<=6) } ](<=12) }. camelCase. ' +
      'Sources MUST include claims[] with claim+quote (downstream fact-verifier depends on it). NO snake_case (chapter_id/source_id), NO bundle_id/outline_ref/raw_content.',
  },
  {
    name: 'fact-verifier',
    returns: 'FactVerdict (one adversarial vote per claim)',
    contract:
      'Return object = { refuted:boolean, reason:string, confidence:enum(high|medium|low), flag?:enum(hallucination|contradiction|weak-source|quote-mismatch|none) }. ' +
      'One verdict per claim per vote (3-vote gate, >=2 refutes kills a claim). NO citation/access_date object schema. ' +
      'CRITICAL: remove any hardcoded calendar date (e.g. "2026-06-04") anywhere in the file — use a placeholder token like {date} instead. Resolve the internal 404-disposition contradiction consistently.',
  },
  {
    name: 'chapter-writer',
    returns: 'ChapterDraft',
    contract:
      'Return object = { chapterId:string, title:string, body:string(prefer EPUB3 XHTML; markdown ok), format:enum(xhtml|markdown), citationsUsed:string[] }. ' +
      'camelCase. NO chapter_index/chapter_title/content/output_format/word_count/claim_coverage/citation_map/kind.',
  },
  {
    name: 'manuscript-reviewer',
    returns: 'ReviewVerdict (gates ApprovedChapter)',
    contract:
      'Return object = { reject:boolean, issues: [ { kind:enum(fact-drift|uncited-claim|structure-deviation|tone-mismatch|other), detail:string } ], confidence:enum(high|medium|low) }. ' +
      'reject=true on any material defect; default reject=true if uncertain. The approved chapter that flows on equals the ChapterDraft shape (chapterId,title,body,format,citationsUsed). NO status/reviewer_notes/edits_applied object.',
  },
  {
    name: 'epub-packager',
    returns: 'EpubPackage',
    contract:
      'Return object = { epubPath:string, manifestItems:string[], spineOrder:string[], structureChecks: { mimetypeOk:boolean, opfValid:boolean, navValid:boolean, epubcheckLevel?:string, warnings?:string[] } }. ' +
      'camelCase. Actually WRITE the .epub at epubPath (mimetype, content.opf, nav.xhtml, chapter XHTML). NO content object/epub_hints/snake_case.',
  },
]

phase('Align')
const aligned = await pipeline(
  ROLES,
  (_p, role) =>
    agent(
      'Rewrite the agent persona file at ' + root + '/.claude/agents/' + role.name + '.md.\n' +
      'This agent is dispatched by .claude/workflows/ebook.js via agentType=\'' + role.name + '\', and its return value is validated against the workflow inline schema. ' +
      'The CURRENT file documents an output shape that DOES NOT MATCH the runtime schema, which would fail validation.\n\n' +
      'CANONICAL OUTPUT CONTRACT (runtime SSOT — the file must document EXACTLY this, no more, no fewer required fields):\n' +
      'Produces: ' + role.returns + '\n' + role.contract + '\n\n' +
      'Instructions:\n' +
      '1. Read the current file.\n' +
      '2. Keep the YAML frontmatter (name/description/model) and the persona prose, but rewrite the Output/Protocol section so the documented output object matches the canonical contract field-for-field (exact camelCase key names and types).\n' +
      '3. Remove every stale/invented/snake_case field name and any hardcoded calendar date (use a placeholder token).\n' +
      '4. State that output is returned as a single structured object (StructuredOutput) — the agent does not wrap it in extra keys.\n' +
      '5. Write the corrected file back to the SAME path with the Write tool.\n' +
      'Return a one-line summary string of what you changed.',
      { label: 'align:' + role.name, phase: 'Align', model: 'sonnet' }
    ).then(s => ({ role: role.name, summary: s })),
  // Verify stage runs per-role right after its align (pipeline, no barrier).
  async (alignResult, role) => {
    const verdict = await agent(
      'Adversarially verify the rewrite of ' + root + '/.claude/agents/' + role.name + '.md.\n' +
      'Read the file. The canonical runtime output contract it MUST document is:\n' + role.contract + '\n\n' +
      'Check: (a) every canonical field name appears with correct camelCase; (b) NO stale snake_case or invented field names remain in the output section; ' +
      '(c) NO hardcoded calendar date remains; (d) YAML frontmatter (name/description) is intact.\n' +
      'Return JSON: { ok:boolean, problems:string[] }. ok=false if ANY check fails. List concrete problems.',
      {
        label: 'verify:' + role.name,
        phase: 'Verify',
        model: 'opus',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'problems'],
          properties: { ok: { type: 'boolean' }, problems: { type: 'array', items: { type: 'string' } } },
        },
      }
    )
    if (!verdict.ok) {
      log('[Verify] ' + role.name + ' STILL DRIFTED: ' + verdict.problems.join(' | '))
    } else {
      log('[Verify] ' + role.name + ' aligned OK')
    }
    return { role: role.name, summary: alignResult.summary, ok: verdict.ok, problems: verdict.problems }
  }
)

const failed = aligned.filter(Boolean).filter(r => !r.ok)
log('Align done: ' + aligned.filter(Boolean).filter(r => r.ok).length + '/' + aligned.filter(Boolean).length + ' roles aligned clean.')
return {
  aligned: aligned.filter(Boolean).map(r => ({ role: r.role, ok: r.ok, summary: r.summary })),
  stillDrifted: failed.map(r => ({ role: r.role, problems: r.problems })),
}
