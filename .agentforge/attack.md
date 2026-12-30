# Attack it
For code that knows users, or puts outside input into a query, page, file path, command or address. Use the rows that apply:
before building as the list of what must hold, after building or in a review as the list of attacks.

**Start at the harm, not at the input.** Find every place that reads, changes, sends, shows or runs something. Walk back from
there to where the value comes from, on every way that leads there, and note the guard you pass. A guard counts only if it
- is in this code and on the server. A hidden button, a comment or "the framework does that" is no guard.
- runs before the effect, and on every way: errors, the second route, bulk, import, search.
- fits the place. Escaping for a page does nothing in a query, and text joined on after a check undoes the check.

Text from the database was typed by somebody once, so it is outside input too.

**Leave nothing out.** List every function and route that touches one of the places below, and give each its own verdict against the
whole "What holds" cell of its row: held or broken, with the line that decides it. One guard of two is broken.

| Place | What holds | Attacks |
|---|---|---|
| Somebody's data | the owner or role is part of the query itself, brackets around every OR | logged out; user B with A's id: read, list, search, page, export, change, delete, share; a reader who writes; a member on an admin action; extra fields `role`, `owner`, `id`; an id used again after a delete; a step skipped or done twice |
| Query | values bound, column names and sort order from a fixed list | `' OR '1'='1`, `title;`, `(select ...)`, `{"$ne":null}` |
| Page | escaped for the exact spot; links only `http:` and `https:`, because escaping does not stop `javascript:`; uploads sent as downloads | `<img src=x onerror=alert(1)>`, `" onfocus="x`, `javascript:alert(1)` |
| File | resolve the full path, then check that it is inside the folder | `../`, `....//`, `%2e%2e%2f`, `/etc/passwd`, a link |
| Command | a list of arguments without a shell, `--` before user text | `; id`, `$(id)`, `-rf` |
| Server fetches an address | `http(s)` only; look the name up and refuse private addresses; no redirects, or the same check on each; time and size limit | `localhost`, `127.1`, `2130706433`, `[::1]`, `[::ffff:127.0.0.1]`, `0.0.0.0`, `169.254.169.254`, `file:///etc/passwd` |
| Login | same answer for a wrong name and a wrong password; a limit on tries; slow password hash; a new random session at login, ended on the server at logout; cookie `HttpOnly`, `SameSite`, `Secure` when online; reset links random, short-lived, for one use | 40 wrong passwords; the old cookie after logout; registering a taken name, also 10 at once; a reset link twice and after its time |
| Tokens from outside | fixed algorithm, signature, audience and end date checked; accounts matched by the provider's user id, not by mail | algorithm `none`, an expired one, one made for another app |
| Money, stock, limits | check and change in one statement or transaction, nothing awaited in between | 10 at once, negative, twice |
| Whole objects | copy named fields only; never `eval`, pickle or a template from input | `__proto__`, `constructor`, broken JSON, `null`, a list instead of text |
| What leaves | no stack, hash, token or foreign data in answers, logs, addresses or a shared cache | force an error and read the answer |

**Proof** is a test that shows the harm: the row changed, the foreign text came back. A 400 does not prove that it is safe, a 500
is a finding. Test too that the rightful user still can. When a hole is real, search the project for the same pattern.

**Answer** with what you attacked and held, what broke (`file:line`), and what you could not test. When login, payments or
uploads go online for the first time, suggest a Shannon run against a local copy.
