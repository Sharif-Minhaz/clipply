# Break it (one pass)
For a new module: put every case of point 2 that applies into your first tests, then build. Skip the rest.
If the code knows users, or puts outside input into a query, page, file path, command or address: read
`.agentforge/attack.md` as well, before you build.
For RISKY work after building, and when I ask for a review:
1. Read the request and the diff (in a review: the code and its callers). State in two lines what it must do.
2. Try to break it. Go through all of these that apply:
   - text: missing, empty, 300 letters, `../`, a null byte, words like `__proto__` and `constructor`
   - numbers: negative, zero, a fraction, not a number, endless, more than there is, just below and above each limit
   - lists and pairs: none, one, one that is empty, different fields per item, there and back again gives the same
   - the same thing 20 times at the same moment, twice in a row, and to itself
   - the wrong user, the wrong method, an empty or broken file, a failure halfway
   - a change to one part of something saved: make two, one after the other, then compare all of it. Nothing else may have changed
   - every way through the code, not only the main one: early returns, errors, the second caller
   Bad input must give a clear "no" (4xx), never a crash (500), and must change nothing.
   Write the attempts as tests and run them with `.agentforge/verify changed`. No live server is needed for that.
3. Report a finding only with a failing test, or the exact command and output that prove it.
   "No findings" is a valid result. Skip style, naming and possible future problems.
4. Do not change product code while reviewing.
5. The writer checks each finding against the code before fixing it, may reject it with a
   reason, and keeps the failing test. Then stop. End with the one to three places I should look at myself, and why.
