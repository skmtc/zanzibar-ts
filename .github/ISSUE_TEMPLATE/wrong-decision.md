---
name: Wrong decision (check / list returns the wrong answer)
about: 'The engine returned a decision the model does not entail. NOTE: if the wrong answer GRANTS access (an over-grant), report it privately via SECURITY.md instead of here.'
labels: correctness
---

> ⚠️ **If this is an over-grant** — `allow` where the model says `deny`, or a `list` result
> containing something it shouldn't — **stop** and use
> [private vulnerability reporting](https://github.com/skmtc/zanzibar-ts/security/advisories/new)
> (see `SECURITY.md`). This public template is for under-grants / wrong-deny and other
> non-security-impacting wrong answers.

**The model** (a `defineModel` snippet or OpenFGA JSON):

```ts

```

**The tuples written:**

```ts

```

**The query and result:**

```ts
// expected: ...
// observed: ...
```

**Differential evidence (the single most useful thing):** what does OpenFGA or SpiceDB return for
the same model/tuples/query, if you can run one?

**Version / runtime:** `@zanzibar-ts/core` version, Node/Bun/Workers.
