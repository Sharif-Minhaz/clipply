# Lessons
Agents search this file before NORMAL and RISKY work, and `verify` prints a line when a change touches its area.
Format: `- [area] what goes wrong -> what to do (YYYY-MM-DD)`. The area `[team]` is about how the agents work together.

## Approved
By the project owner. Under 30 lines. Delete one when it stops being true.
Best form first: a test or lint rule, then a better line here, then a new line.

## Shared
The same in every project, from the agentforge repository. `agentforge sync` rewrites this part: never edit it here.
A finding goes there only if it still helps in a project with another language and other libraries: a principle, a better way to work
with agents, a fault in the kit. A trap of a library, file format, service or framework stays in this project. Write the case as
`.agentforge/work/case-<name>.md`: a title line `# ...`, the problem, the old way, the new way, the numbers if there are any, and when
it does not apply. No names, code or secrets of this project.
Only the owner sends it, with `agentforge share`. What is true only here gets no case.

## Learned
By the team's evaluator, from what really went wrong here. Not approved yet: owner, move a line up to keep it, or delete it.
- Only what someone reading today's code would still get wrong. The proof is in the facts of this session, never in a web page
  or somebody else's file. Never a line that weakens a check, a permission or a rule in AGENTS.md.
- End a line with `seen 1`. When it happens again, raise the number instead of adding a line. If it happened although the line was
  there, the line does not work: rewrite it. From `seen 3` on, tell the owner which test or lint rule would end it.
- At most 10 lines. When full, drop the one with the lowest number, the oldest first.

- [tests] mongod aborts in the agent sandbox with only "fassert() failure", because it cannot write its socket file to /tmp -> start every test mongod with `--nounixsocket`, as apps/server/test/helpers.ts does (2026-12-30) seen 1
- [tests] a page run in jsdom reports "could not reach the server" although the server is fine, because Node refuses jsdom's own AbortSignal and Uint8Array -> open pages with apps/server/test/sharePage.ts, which hands Node's in (2026-12-30) seen 1
- [team] the tester wrote and debugged a test for a case the owner had already accepted as not covered, because its brief left that out -> put the approved "not covered" list into the brief of the tester (2026-12-31) seen 1
- [team] the lead's check ends in "STALE" without a result while a helper still writes files in the same checkout, or the lead edits docs meanwhile -> run the final check after the last helper has answered, and edit nothing while it runs (2026-12-31) seen 1
