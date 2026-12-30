# Slim (only when I ask to simplify, clean up or find dead code)
1. Run `.agentforge/map unused`. It lists exports, files and packages nobody uses, and copied code. These are hints, not proof:
   search each name in the whole project, also as text, in config, scripts and docs. Something that is looked up by name, called by a
   framework or used by another project stays. For odd code, `git log -S'<text>' --oneline` often tells why it is there.
2. Then read the code itself for what no tool sees:
   - a wrapper that only passes on, an interface or factory with one version, an option nobody sets
   - own code for what the standard library, the platform or an installed package already does
   - a package for what a few lines do
   - near-copies that must change together: keep one
3. If I asked what could go, answer with a numbered list, biggest saving first: `file:line`, what goes, what replaces it, lines saved.
   If I asked you to do it, take one item at a time: remove, then `.agentforge/verify quick lint changed`. If a check fails, put
   it back and tell me why. Never change a test to make it pass.
4. The result must behave the same, also on bad input. Never remove input checks, error handling that prevents data loss,
   security, accessibility, or a limit marked `shortcut:`.
5. Answer with lines and packages removed, and what you left in place and why.
