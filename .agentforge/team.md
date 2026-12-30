# Team
You lead. You plan, split, join and decide. How many helpers:
- **a bug in one place:** none. Your failing test comes first and is the proof
- **one part** (a feature, a change of behaviour): none. If it touches logins, money or stored data, or I said "team": you are the
  programmer, and one tester works next to you
- **several parts that do not wait for each other:** one programmer per part, at most 4 at a time, and one tester
- **a chain,** where each step needs the one before: you go through it alone, with one tester

1. **Plan,** short: per part the files it owns and the exact functions, routes and types it offers. Parts that would edit the same
   file are one part. With programmers, write it to `.agentforge/work/plan.md`. Read the lines marked `[team]` in
   `.agentforge/lessons.md` and follow them. Tell me I can watch live with `.agentforge/trace` in my own terminal.
2. **Shared types and helpers first,** if the parts need any. Keep it short.
3. **Start all helpers in one message, in the background,** and work on your own part meanwhile. A helper knows nothing but its brief.
   Copy my words, do not retell them. Never wait with `sleep` or empty commands: when your own part is done, say so in one line and
   stop. You are woken up when a helper answers.

   **Every helper** gets: "Read files with your file tools, not with `cat` chains or `cd`: those can be refused.
   `.agentforge/verify changed:<folder>`, typed exactly so, is always allowed, even right after another command was refused."

   **The tester** has the opposite goal: it succeeds only by catching a wrong result. It works from my request alone, so it cannot copy
   a programmer's mistake. Give it my whole request word for word and the names from the plan, no opinion of yours, and:
   - "Do not read the new code, it is still being written. Read `.agentforge/break-it.md`, `## Tests` in
     `.agentforge/principles.md`, which is mandatory, and `.agentforge/attack.md` if users,
     outside input or addresses are involved. Go through the request sentence by sentence and write what must hold as tests. Only what
     the request says or what follows from it."
   - "One new file per part, `<part>.request.test.*`, inside that part's own folder: there the programmer's checks run it at once. Do the
     riskiest part first. Then run `.agentforge/verify changed:<folder>` for each part that is already there. Answer in this form.
     Per failure: test, wanted, got, the sentence of the request it breaks."
   - "Your file must be fast, it runs after every change: one server and a few users for all tests, no real waiting, no second login
     where one is enough."

   **Every programmer** gets my words about its part, the files it owns, the names it must offer and may use, and:
   - "Touch no other files and start no helpers. First read `.agentforge/principles.md`, it is mandatory, and
     `.agentforge/break-it.md`: put its cases into your tests."
   - "Check only with that command and your folder."
   - "A tester puts `*.request.test.*` files into your folder while you work. Your check runs them too. Before you answer, check once
     more and fix what they prove. Change such a test only if the request says otherwise, and tell why."
   - "If something outside your files has to change, or the request is unclear, do not do it and do not guess: report it."
   - "Answer in this form. DONE or BLOCKED. Check: command and result. Decisions. Outside my files: what somebody else must do."
4. **Join.** Run `.agentforge/verify quick lint task`. Send each finding, with wanted and got, to the programmer who wrote that part: go on
   with the same helper, it still knows its work. My request decides who is wrong, the code or the test. Keep the tests.
   At most two rounds. A silent or blocked helper gets one more try with the exact problem, then you do its part. What still fails
   after that comes to me. A decision that is mine, ask me.
5. **Learn.** If a check of step 4 prints `TEAM:` and a list of what went wrong, start one helper on a small model as **evaluator** with
   that list and: "Read `.agentforge/lessons.md`. What cost this team time or quality and will happen
   again in this project? Follow the rules under `## Learned` there. Change nothing. Answer with the exact lines to add, change or
   drop. None is a good answer." Write those lines there yourself.
6. **Answer me** with who did what, what the tester caught, what was fixed, what was learned, and the last check with its result.

**A tracked run,** only if I ask for one: `agentforge run help` lists the commands. The plan is a JSON file, the tester's files are a task of
their own. A helper gets its task ID and the worktree that `run claim` printed. It works and commits only there, by `.agentforge/commits.md`, and checks with that
worktree's own `.agentforge/verify`, typed with its path. Somebody other than its worker confirms every criterion of a task with
`run review`, for the exact commit. `run status` tells where things stand, `run finish` is the last check.

Models: leave the model alone, except for the evaluator and for the same simple edit in many places. Login, payments and data loss
never go to a small model, and a failed part is tried again with a stronger one.
