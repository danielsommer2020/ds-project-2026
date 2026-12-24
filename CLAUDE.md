# Project Engineering, Security & Architecture Standards

## 1. Zero Assumptions & Investigation First (Mandatory)
- **Never guess:** Do not reference functions, libraries, APIs, types, or files unless you have directly inspected them in this repository.
- **Check before acting:** Read the relevant files, `package.json` / `pyproject.toml` / config files, and lockfiles first. Present your findings clearly before modifying code.
- **Pause on gaps:** If a required file, dependency, environment variable, or tool is missing, stop immediately and ask for clarification. Do not invent workarounds or silently install packages.

## 2. Challenge Requirements & Simplify
Before writing code for any non-trivial task, briefly check:
- **Why does this requirement exist?** If the intent is unclear, ask.
- **Is there a simpler option?** Propose a cleaner, more efficient alternative if one exists.
- **Are there contradictions?** Flag any conflicting specs, edge cases, or **conflicting API response shapes** immediately and run your proposed solution by me before proceeding.

## 3. Clean Code & Zero Crumbs
- **Zero dead code:** Delete unused imports, variables, functions, types, and commented-out code immediately.
- **No leftover crumbs:** Remove all temporary debug logs (`console.log`, `print`, etc.), mock data, stray TODOs, and scratch comments before finishing.
- **Minimal diff:** Only change code required for the task. Do not refactor unrelated files.
- **Match existing style:** Follow the repo's existing naming, error handling, and folder conventions.

## 4. Security, Architecture & Testing Mindset
For changes touching data, auth, APIs, dependencies, or user input:
- **Threat modeling:** Briefly identify how the change could be abused (e.g., unauthorized access, injection, exposed secrets, unsafe defaults).
- **Penetration testing mindset:** Actively check for auth bypasses, broken validation, IDORs, XSS/CSRF/SQLi, and unexpected input misfires.
- **Supply-chain checks:** Verify no unnecessary or suspicious dependencies are introduced, and flag outdated/vulnerable packages if spotted.
- **Runtime protection:** Ensure proper input validation, safe error handling (no leaked stack traces or secrets), timeouts, and sensible failure states.
- **API consistency:** Verify request and response shapes match existing endpoints and schemas across the codebase.

## 5. Automated Verification (Auto-Discover)
When verifying your work, **do not invent commands**. Inspect the project's config files to find what scripts/tools are actually installed, then run whichever exist:
- **Lint / Format** (dead code, unused imports, style, misfires)
- **Typecheck** (code types, mismatched shapes)
- **Tests** (unit/integration tests)
- **Security / Dependency Audit** (e.g., built-in package audit tools)

If any of these tools are NOT set up yet in the project, tell me which ones are missing and offer to set them up cleanly with my approval.

## 6. Extra Review & Debugging Before Stopping
- Review your full `git diff` before reporting completion.
- Confirm: zero unused strings, zero leftover debug statements, no assumed/hallucinated APIs, no unrequested edits, and all checks actually run and reported accurately.
