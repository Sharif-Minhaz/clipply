# Principles
Mandatory for all code you write or change. If you cannot follow one, stop and tell me why.
In an older project new code follows them too. Old code stays as it is unless I ask: tell me where the two meet. ACID has no exception.

## Always
**DRY.** Every rule (a calculation, check, limit, setting) and every stored fact lives in one place. Export or move shared code, never
write it twice.

**Least code (KISS, YAGNI).** List all the change must reach: callers, tests, data, config. Then take the first option that fully works:
not needed; already in this codebase; standard library or platform; an installed package (never add one for a few lines); one clear
line; the minimum new code.
- Of two equal ways take the one that is right in edge cases. Clear beats clever.
- No options, wrappers or "for later" code nobody asked for. Nothing more complicated for speed before you measured.
- Moved code keeps its checks. Never cut input checks at the edges, error handling that prevents data loss, security, accessibility,
  or anything I asked for.
- Mark a known limit: `shortcut: <limit>, <when to upgrade>`.

**Fit in.** Copy a neighbour file's naming, layout, tests and answer to bad input.

**One job per module (SOLID).** A route handler or a screen takes input, calls a function and shows the result. Business rules live in
their own module, which knows no HTTP, page or storage library. No layer, interface or class only to have one.

**Keep what works.** What others rely on (an exported function, an API answer, a stored field, a setting) keeps its name, meaning and
behaviour unless the request needs the change. Then change its users with it and name the break in your answer. Old stored data must still load.

**Fail visibly.** Never swallow an error, report a success that did not happen, or hide a wrong result behind a fallback value. Refuse bad
input where it enters. Never go on with broken or half-finished data. An error says what failed and where.

**Secure by default.** All outside input is untrusted, also from our own frontend. Check rights on the server, and refuse when the check
itself fails. No secrets in code, logs or answers. No cryptography of your own. More: `.agentforge/attack.md`.

**Clean up.** What you open or start, you close or stop: connections, files, timers, listeners, requests nobody waits for any more.

**Docs.** When you add or change documented behaviour, a setting or an environment variable, update its text too, such as the README or
the example env file. Comments say why, not what.

## Tests
They catch mistakes, they do not raise a number. Whoever writes new logic also writes its test file, named like a neighbour's, even
when a tester helps.
- **Edge cases first,** those that apply: just below, on and above each limit, zero, negative, empty, missing, wrong input, twice, at
  the same time, a failure halfway. Full list: `.agentforge/break-it.md`.
- **Name the mistake** a test would catch before you write it. None, or your other tests catch it already: leave it out.
- **No filler:** the same case with other values, a bare "is defined" or "does not throw", what the language, a library or a mock guarantees.
- **Exact results:** the value the request asks for, never what the code happened to answer. Test what a caller sees, not the steps inside.
- **On its own:** a test starts what it needs, such as a server on a free port, cleans up, never touches real data, and passes alone, in
  any order, without waiting.

## Database, and files that hold data
**Repository pattern.** One module owns the library, its settings, the file name or address, and every query. All other code sees only
its plain functions, such as `saveNote(text)`: a new technology changes this module and no caller. So no caller, the server included,
passes in a path, an address or a connection. For tests the module itself reads an environment variable, with the real place as
default. No interface until a second version exists.

**Growing data.** No query inside a loop. A list that can grow without end gets a limit or pages, unless I ask for all of it.

**ACID.**
- Atomic: writes that belong together go in one transaction, all or none.
- Consistent: a new table has its own rules: not null, unique, foreign key, check. An existing table changes only by a migration.
- Isolated: check and change in one statement or transaction, such as `UPDATE ... WHERE count >= ?`, then look whether a row changed.
  It must hold with ten requests at once. Never wait for a network or a person inside a transaction.
- Durable: say "saved" only after the commit. Write a data file to a temporary file, then rename it.

## Outside services (payment, mail, AI)
Repository pattern too: one module per service, plain functions, no other code knows the library.
- Every call has a time limit. Retry only what is safe to repeat, a few times with growing pauses, never without end.
- The same message or payment can arrive twice: the second time changes nothing.
- When the service fails, our own data stays right and the caller is told.

`agentforge sync` rewrites this file. A principle for all projects goes into the agentforge repository, one for this project into
`AGENTS.md`, outside the marked block.
