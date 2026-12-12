# Contributing

## Commit messages

Write short, product-facing subjects and bodies. This repository’s public history is part of the package surface.

- Do **not** add `Co-Authored-By` / `Co-authored-by` trailers (including ones an agent or editor injects). Strip them before the commit lands.
- Do **not** use internal lab shorthand or funding-label jargon in subjects or bodies.
- When cleaning jargon out of the tree, describe the cleanup in plain product language — **do not name the jargon** in the commit message.

Enable the local guard:

```bash
git config core.hooksPath .githooks
```

`prepare-commit-msg` strips injected `Co-Authored-By` lines; `commit-msg` then rejects known trailer and shorthand patterns. The hooks are a safety net, not a substitute for reading the message.
