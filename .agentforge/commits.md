# Commit messages
For every commit, and for every message you suggest to me. Does this project have a convention of its own (a commitlint setting, a
contributing guide, a clear pattern in `git log`)? Then follow that one. This file does not allow you to commit: that is decided elsewhere.

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<optional scope>): <description>

<optional body>

<optional footers>
```

- **Type:** `feat` for a new feature, `fix` for a bug fix. Otherwise `docs`, `refactor`, `perf`, `test`, `style`, `build`, `ci`, `chore`
  or `revert`. The purpose decides: a bug fix with its test and docs is a `fix`.
- **Scope:** a noun for the part of the code, such as `fix(cart)`. Leave it out if no single part fits.
- **Description:** a command ("add", not "added"), first letter small, no full stop, the whole first line at most 72 characters. Say what
  changes, not which files: `fix(cart): keep the discount when the quantity changes`, not `fix: update cart.ts`.
- **Body:** only when the reason is not obvious: why, and what was wrong before. Lines of at most 72 characters.
- **Breaking change:** `!` before the colon, and a footer `BREAKING CHANGE: <what breaks and what to do about it>`.
- **Issues:** a footer such as `Closes #123` or `Refs: #123`, only for an issue that really exists.
- **One commit, one purpose.** If the description needs an "and", or two types fit, make two commits, or tell me how to split it.
- No `Co-Authored-By` line or other advertising for an AI. Never secrets or personal data: history keeps them.
