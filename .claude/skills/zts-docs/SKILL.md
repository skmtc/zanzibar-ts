---
name: zts-docs
description: >-
  Produce or refresh GREAT user-facing docs for @zanzibar-ts/core (this repo) by a reliable,
  repeatable method — not by vibes. Use when writing/updating the README, quickstart,
  tutorials, how-to guides, conceptual explanation, or API reference; when a new feature
  needs documenting; or when docs have drifted from the code. Encodes Diátaxis structure,
  executable (non-rotting) examples via `pnpm test:doc` (extracted to vitest), JSDoc-derived reference,
  documentation-driven API design, and an agent-run fresh-eyes friction gate. Distinct from
  the internal `docs/NN-*` design notebook (that records HOW the engine was built; this skill
  produces docs that teach a USER how to use it).
---

# zts-docs — a reliable method for great @zanzibar-ts/core docs

## The core principle

**Great docs are mostly a correctness + empathy problem, not a writing problem.** Docs fail two ways: they
*drift* from reality (rot), and they *assume* knowledge the reader lacks (the curse of knowledge). A reliable
method automates both — every example is executed in CI, and a no-context reader empirically validates the
path — leaving prose as the small residual. Do not start by writing prose. Start by deciding the mode,
designing against a real example, and wiring the verification.

## Decide the mode first (Diátaxis)

Most bad docs mush four distinct jobs together. Each page is exactly ONE of:

| Mode | Serves | Quality bar | In this repo |
| --- | --- | --- | --- |
| **Tutorial** (learning) | a beginner's first success | they finish with a working result, no dead ends | the README "Quickstart" (≤10 min to a passing `check`) |
| **How-to** (a task) | someone who knows the basics, has a goal | solves the stated task, nothing extra | `docs/guide/recipes/*` — model GitHub roles, time-bound access, multi-tenant, write-on-create |
| **Reference** (information) | someone who needs exact facts | exhaustive, dry, accurate, no opinions | derived from JSDoc (editor hover / future typedoc) — never hand-written |
| **Explanation** (understanding) | someone building a mental model | honest, contextual, links the "why" | `docs/guide/concepts/*` — ReBAC & tuples, the consistency model, caveats/ABAC, **the trust story** |

If you can't say which single mode a page is, split it. A tutorial that editorializes and a reference that
teaches are both broken.

Keep the existing `docs/NN-*` files as the **internal design notebook** (the builder's record). User docs are
a separate tree (`README.md` + `docs/guide/...`). Don't conflate them.

## Method (run these in order)

### 1. Documentation-driven design (for anything new)
Before building or documenting a feature, **write the usage you wish existed** — the smallest realistic
snippet, as if the API were perfect (see `docs/14-quickstart.md` for the worked example). If it's awkward to
write, the API is wrong: fix the API, not the prose. This is the cheapest API feedback available and it makes
the docs fall out naturally.

### 2. Make every example executable (the anti-rot mechanism)
- Write examples in ` ```ts ` fenced blocks in markdown and in JSDoc `@example` tags.
- `pnpm test:doc` (scripts/extract-doc-tests.ts → vitest) type-checks AND runs those blocks. Wire it into
  the gate so a doc example that stops compiling or returning the asserted value **fails CI**. (Part of `pnpm verify`; mirror the project's
  existing test discipline.)
- Prefer examples that assert (`assertEquals(decision.value, true)`) over examples that just `console.log` —
  an asserting example is a test that also teaches.
- For snippets that genuinely can't run standalone (need a live D1, a server), mark them clearly and back the
  claim with a real test elsewhere (e.g. the worker smoke) — never ship an unverified runnable-looking block.

### 3. Derive the reference; never hand-write it
- Put a JSDoc doc-comment on **every public symbol** (the curated `mod.ts` surface). One sentence of intent +
  `@param`/`@returns` + an `@example`.
- (There is no automated doc-lint gate; JSDoc completeness is reviewed on PR. Packaging correctness
  is gated by publint + attw.)
- npm consumers see this JSDoc on hover in their editor, and typedoc can produce local
  reference. The reference is then exhaustive-by-construction and can't desync. Hand-maintained API tables are
  forbidden — they rot.

### 4. The fresh-eyes gate (empathy, automated — the most important review)
Curse-of-knowledge is the dominant failure; the only cure is watching a no-context reader try and fail.
- Spawn a subagent (Task tool, `general-purpose` or `Explore`) given ONLY the published surface + the doc under
  test and a concrete goal (e.g. *"using only README.md, get a check returning true for a nested-group grant"*).
  Instruct it to follow literally, attempt nothing from prior knowledge, and **log every point of friction**
  (missing import, undefined term, step that errors, assumed setup).
- Each logged friction is a doc bug. Fix it. Re-run until a cold reader reaches the goal with zero blockers.
- For broad coverage, fan out personas: greenfield TS dev · OpenFGA migrant · a security reviewer judging
  whether to trust the library. (A Workflow can parallelize this — only with explicit user opt-in.)

### 5. The trust page (this is a security library — load-bearing)
Adoption of an authz library hinges on "can I rely on it." The five-way differential, property tests, and fuzz
record (today buried in `docs/08`) are a phenomenal, true trust artifact. Surface it as `TRUST.md` /
explanation-mode: what's proven, against which oracles, how every release is gated. Cheap, high-conversion.

## Definition of done (the gate)

- [ ] Each page is a single Diátaxis mode; the front door (README) reaches a working `check` in ≤10 min.
- [ ] Every ` ```ts ` block and every `@example` passes `pnpm test:doc` in CI.
- [ ] Every public symbol on the curated surface is documented (review on PR; no automated doc-lint).
- [ ] A fresh-eyes agent completed the quickstart with **zero** unrecorded-and-unfixed friction.
- [ ] No hand-written API reference tables; reference is JSDoc-derived.
- [ ] Terms are defined before use; every snippet is copy-paste runnable (imports included) or explicitly flagged otherwise.
- [ ] Examples align with real engine semantics: `Result`/`Outcome` (not throws) for decisions; `condition_error`
      for a missing CEL param; the CEL subset (no member access/macros — don't show `request.time`).

## Anti-patterns (reject on sight)

- A "quickstart" that explains architecture before the reader has run anything.
- Snippets that look runnable but were never executed (the #1 source of broken docs).
- Hand-maintained API tables / signatures duplicated from source (they drift; derive instead).
- Mode-mixing (tutorial doing reference duty; reference editorializing).
- Curse-of-knowledge: undefined jargon, assumed `migrate`/install/setup steps, "obviously" .
- Showing out-of-subset CEL (`a.matches(...)`, `x in [...]`, `request.time`) — the subset fences these.
- Documenting aspirational API as if shipped without a clear status banner (see `docs/14-quickstart.md`).

## Repo specifics

- Toolchain Node/pnpm; user docs are markdown + JSDoc. `oxfmt` does not format `docs/`, so prose
  line-wrapping is manual there; code that runs under `pnpm test:doc` still must satisfy `tsc`.
- The honest-oracle boundary (`conformance ⇏ @zanzibar-ts/core`) is a *code* invariant — it does NOT constrain docs;
  docs may import and show the real `@zanzibar-ts/core` public API freely.
- Canonical demo model (exercises C2–C6 + C9): users → groups (nested) → folders → documents with
  `viewer = direct ∪ editor ∪ parent→viewer`. Reuse it across tutorial/how-to so readers build one mental model.
- Commit docs with the feature they document; keep `RESUME.md`/`CHECKLIST.md` (in `zanzibar-root/`, uncommitted)
  current but they are the internal tracker, not user docs.
