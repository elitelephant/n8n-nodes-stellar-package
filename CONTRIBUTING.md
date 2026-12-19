# Contributing

## Commit messages

Write short, product-facing subjects and bodies. This repository’s public history is part of the package surface.

- Do **not** add agent or editor attribution trailers (`Co-Authored-By`, Made-with, Generated-By, and similar). Strip them before the commit lands.
- State product facts only (what changed for users, CI, or the package). Do not put internal grant shorthand, funding-label names, process slang, or meta notes about cleanup into subjects or bodies.

**Local hooks are required** (not optional theater):

```bash
git config core.hooksPath .githooks
```

- `prepare-commit-msg` strips common injected attribution trailers.
- `commit-msg` runs `scripts/check-commit-msg.mjs` and rejects forbidden patterns with a generic error.

CI also runs the same checker against the pushed commit message (`GITHUB_SHA`), so a bypass of local hooks still fails the gate. Use the rule of thumb above; the checker's rejection message is deliberately generic and is not a list of banned words.
