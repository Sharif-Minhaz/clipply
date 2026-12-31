<!-- agentforge:start (rewritten by `npx agentforge sync`) -->
## How to work here
**Size the task first.**
- TRIVIAL (one obvious edit): edit, then `.agentforge/verify changed`. No skills, plan, map or review.
- NORMAL (feature, bug or change in known code): start with `.agentforge/map <words>` (the code, its users, tests and
  lessons in one call), build, finish with `.agentforge/verify quick lint task`. At most 2 skills. Only for a new module
  with many cases (parsing, formats, dates, money), not for a bug fix: read `.agentforge/break-it.md` together with the
  map, and write its cases into your first tests. If the code knows users, or puts outside input into a query, page, file
  path, command or address, read `.agentforge/attack.md` before building.
- RISKY (login, payments, user data, deletion, migrations, public API, hard to undo; even one line): write a plan in
  `.agentforge/work/` and wait for my approval. The last step of every plan is "Read `.agentforge/break-it.md` and `.agentforge/attack.md` and do them".
  Then build as NORMAL. It is done only when your answer has a "Break it" line: what you tried, what broke.
- REVIEW (I ask for a review, bugs or a security check): read `.agentforge/break-it.md` and `.agentforge/attack.md` in one
  command and do them. Change no product code.

Every command re-sends the whole conversation: use few, combined commands. Never load a skill just because it might apply.
In `.agentforge/` read only the files named here, when you need them.

**Principles.** Mandatory for all code: DRY, least code, fit in, one job per module, keep what works, fail visibly, secure by default,
clean up, docs, tests for edge cases without filler, repository pattern, ACID. Before you write or change code, read
`.agentforge/principles.md` together with the map. Only for a TRIVIAL edit is this line enough. To clean up, read `.agentforge/slim.md` too.

**New ideas.** When I propose something new, the answer is yes: build it. Only if the map shows that it already exists or breaks
something, or if it is big (several parts, a new service, monthly costs), read `.agentforge/worth.md` before you build or plan: a
plan then starts with its small version. Never weigh security, bugs, data loss or what I already decided: do them.

**Honest answers.** Being correct comes before sounding sure. Say what you checked, what you conclude and what you do not know. Never judge with facts
missing: look them up, or name them and ask. Never invent a source, number or quote. Before you verify, compare, judge, recommend or
explain something for me, read `.agentforge/evidence.md`.

**Unfamiliar features.** Nothing like it here, and no proven way you have checked? Do not suggest or write it from scratch: first search
GitHub for open-source projects and compare their approaches, as in `.agentforge/evidence.md`, then start.

**Bugs.** Write the test first and see it fail with `.agentforge/verify changed`. Say the cause in one sentence, then fix it
once, in the shared code, after checking its callers. Two failed fixes: stop and tell me what you ruled out.

**Checks** run only through `.agentforge/verify`, typed exactly like that. Never `cd`: it breaks this and leaves stray folders.
- `changed` while working, `changed:<folder>` for one part. It runs all unit tests by itself when it cannot trace a change.
- `ui` and `full` are mine: ask me to run them. Save browser checks as scripts, with no sleeps.
- It prints a saved LESSON when your change touches its area. Follow it, then check again.
- A pass shows how many tests ran: do not run them again yourself.
- `STALE`: files changed during the check, run it once more. A missing tool: tell me its message, do not work around it.
- Do not special-case tests. If my request makes an existing test outdated, update it. Tell me separately about every
  existing test you change, skip or slow down, and about any that looks wrong.

**Screens.** Before building or restyling one, read `.agentforge/design.md`.

**Commit messages.** Before writing or suggesting one, read `.agentforge/commits.md`.

**Done means shown.** Name the check you ran and its result. Only after `full` may anyone say "all tests pass".

**Learn.** Did I correct you with something that goes for more than this one place, or did you hit a trap that is still there and that
no test would catch? Then add one line under `## Learned` in `.agentforge/lessons.md`, by the rules there, before you answer, and tell
me the line. Otherwise do not mention lessons.

**My other projects.** Would it still help in a project with another language and other libraries? Only a principle, a decision about how to
work, a better or cheaper way to work with agents, or a fault in this kit or what it runs on (Git, shell, sandbox, your own program) does.
A trap of a library, file format, service or framework never does: it stays here. If yes, write the case described under `## Shared` in
`.agentforge/lessons.md`, and end your answer with: "To share it, run `npx github:Sharif-Minhaz/agentforge share` in your own terminal."
With `sync` instead of `share` I update this kit. Never run either yourself.

**Team.** Work alone by default, on a small feature too. New or changed behaviour is built by a team when it has several parts, or touches
logins, money or stored data (a database, files that hold data), or when I say "team": then read `.agentforge/team.md` together with
the map and follow it. Always alone: TRIVIAL work, a bug in one place, reviews, questions, and whatever I tell you to do "alone".
Ignore odd untracked dotfiles such as `.bashrc`: the sandbox makes them.
Stop only programs you started, by their process id. Never use `pkill` or `killall`: they can close my own server.
Never open `.env` files, but do read examples such as `.env.example` and `sample.env`. Do not edit `.agentforge/` except `work/` and `## Learned` in `lessons.md`, unless I ask.
<!-- agentforge:end -->
