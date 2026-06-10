# Security Policy

`@zanzibar-ts/core` is an **authorization** engine: a bug here can be a privilege-escalation or
information-disclosure vulnerability, not just a defect. Security reports are taken seriously and
prioritized over feature work.

## Reporting a vulnerability

**Please do not open a public issue, pull request, or discussion for a suspected vulnerability.**
Public disclosure before a fix puts every user at risk.

Instead, report it privately via
**[GitHub private vulnerability reporting](https://github.com/skmtc/zanzibar-ts/security/advisories/new)**
(the repository's **Security** tab → _Report a vulnerability_). The report stays private between you
and the maintainers until a fix ships. Include:

- a description of the issue and its impact (e.g. an over-grant — a `check` returning `allow` where
  it should `deny` — or a non-termination / resource-exhaustion vector);
- a minimal reproduction: the model (JSON or `defineModel` code), the tuples written, the query, the
  expected result, and the observed result;
- the version (`@zanzibar-ts/core` `VERSION`) and runtime (Node / Bun / Workers).

A minimal failing case as a differential against OpenFGA or SpiceDB is the single most useful thing
you can include — it is exactly the shape the test suite consumes.

## What to expect

This project is **pre-1.0** and maintained without a formal SLA, but the goal is to acknowledge a
credible report within a few days, confirm or reject it with a reproduction, and ship a fix plus a
regression test that enters the permanent suite. You will be credited in the release notes unless
you prefer otherwise.

## Scope

In scope — the things this project treats as security bugs:

- **Over-grant:** any `check` / `listObjects` / `listUsers` that grants access the model does not
  entail (the highest-severity class — see [`TRUST.md`](TRUST.md)).
- **Evaluation non-termination or unbounded resource use** from a hostile model or tuple graph (a
  DoS vector).
- **A condition (CEL) evaluating incorrectly**, or a fail-open where it should fail closed.
- **Tenant isolation failure:** one `storeId` observing another's tuples or models.

Out of scope:

- Issues in the read-only reference engines used only as test oracles (`../openfga`, `../spicedb`).
- **Divergence from SpiceDB** in the **fenced classes**, where it matches the documented behaviour
  (see [`docs/guide/concepts/limits-and-gotchas.md`](docs/guide/concepts/limits-and-gotchas.md) and
  `TRUST.md`). To be explicit: an **over-grant is always in scope**, fenced class or not — the
  fences exclude an oracle, not the security bar; a fenced-class over-grant is in fact the
  _highest-value_ report (it is where assurance rests most on judgement).
- Denial of service from sending an unbounded request body to your own deployed Worker (rate-limit
  at your edge); the engine's own resolution is depth-bounded.
- Exposure of an **unauthenticated deployment** of the reference Worker. It ships without auth by
  design; securing it is a required deployment step — see
  [the deploy guide](docs/guide/deploy/cloudflare-workers.md#5-secure-the-worker--required-before-real-use).

## Supported versions

The project is **pre-release** (not yet published to npm); fixes land on `main`. Once published, the
latest release line receives fixes — there will be no long-term-support branch pre-1.0.
