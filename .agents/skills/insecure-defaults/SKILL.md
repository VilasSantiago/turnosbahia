---
name: insecure-defaults
description: >-
  Audits source code and configuration for fail-open and insecure default configurations:
  fallback secrets, default credentials, fail-open security switches, weak cryptography,
  permissive access defaults, and debug/introspection leakage. Use during security audits,
  pre-merge reviews, or configuration hardening checks.
license: CC-BY-SA-4.0 (adapted from trailofbits/skills, see UPSTREAM_LICENSE.txt)
---

# Insecure Defaults Detection

Audits a file, directory, or codebase for insecure default configuration, tracing each
candidate to its enforcement or security sink before reporting it.

> **Attribution & Portability Notice:** Adapted under `CC-BY-SA-4.0` from Trail of Bits'
> `plugins/insecure-defaults` (`trailofbits/skills`, commit `c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5`).
> Executable Claude-Code-only workflow scripts were intentionally excluded; this skill runs
> directly with standard agent read/search tools in both Antigravity and OpenAI Codex using
> the verbatim Trail of Bits reference corpus in `references/`.

## Categories and Reference Corpus

Read the relevant category reference pair (`references/<id>.md` for discriminators and
`references/<id>.json` for POSIX ERE seed patterns) before sweeping or verifying:

| Category | Example | Reference Corpus | Seed Patterns |
| :--- | :--- | :--- | :--- |
| Fallback secrets | `SECRET = env.get('KEY') or 'dev'` | [fallback-secrets.md](references/fallback-secrets.md) | [fallback-secrets.json](references/fallback-secrets.json) |
| Default credentials | Seeded `admin` / `admin123` | [default-credentials.md](references/default-credentials.md) | [default-credentials.json](references/default-credentials.json) |
| Fail-open switches | `getenv('REQUIRE_AUTH', 'false')` | [fail-open-security.md](references/fail-open-security.md) | [fail-open-security.json](references/fail-open-security.json) |
| Weak crypto | `hashlib.md5(password)` / `Math.random()` for tokens | [weak-crypto.md](references/weak-crypto.md) | [weak-crypto.json](references/weak-crypto.json) |
| Permissive access | `ACL='public-read'`, `0o666`, CORS `*` | [permissive-access.md](references/permissive-access.md) | [permissive-access.json](references/permissive-access.json) |
| Debug leakage | Stack trace or SQL error returned to client | [debug-features.md](references/debug-features.md) | [debug-features.json](references/debug-features.json) |

If the `references/` corpus cannot be read, **stop and report the error** rather than guessing.

## Candidate Shapes

Judge the two shapes differently:

- **Configurable:** A lookup with a fallback (`env.get('K', 'x')`, `process.env.K || 'x'`).
  Vulnerable only if the app can **run** with that insecure fallback. Fail-fast lookups
  (`os.environ['K']` or throwing on missing env var) are secure.
- **Unconditional:** Hardcoded insecure behavior with no configuration switch (e.g., CORS `*`,
  weak hash for passwords, stack traces in HTTP responses). A missing env var does **not**
  refute an unconditional finding.

## Audit Workflow

### Phase 1: Recon
1. Establish the target scope (file, directory, or repository root `.`).
2. Exclude fixtures, docs, examples (`.example`, `.sample`), and vendored code **only**
   when they sit outside an explicitly targeted path.
3. Profile the tech stack, deployment manifests (Dockerfiles, env loaders, config wrappers),
   and project-specific config helper functions (e.g. `getConfig(key, default)`).

### Phase 2: Discover (Sweep All 6 Categories)
For each category:
1. Load `references/<id>.json` seed patterns (POSIX ERE) and `references/<id>.md`.
2. Derive additional stack-specific search patterns based on Phase 1 (framework config keys,
   custom config wrappers, ORM/HTTP middleware defaults).
3. Collect candidate matches keyed by `category:file:line`. Deduplicate multiple pattern hits
   on the same line within the same category, but keep distinct categories on the same line
   as separate candidates.
4. Record whether derived patterns were added; if only generic seeds ran, note it as a
   coverage gap.

### Phase 3: Verify (Refutation Gate)
Start every candidate at **`refuted: true`** and trace it in full file/call context. Stop at
the first step that refutes it:

1. **Production reachability:** Is the file/code path reachable in production?
2. **Active value:** Does the insecure value actually execute? (Configurable: does it fail
   secure instead? Unconditional: cannot be refuted at this step.)
3. **Actual insecurity:** Applying **Report when** / **Skip when** from `references/<id>.md`,
   is the value genuinely insecure in this context?
4. **Security sink:** Trace the value to the security decision or exposure sink and cite it
   explicitly. An incomplete trace remains refuted.
5. **Deployment supply (Configurable only):** Check whether deployment manifests always supply
   the variable. Never refutes on its own: missing from all manifests is **CRITICAL**;
   partial/undetermined remains reachable; set everywhere lowers severity.

### Phase 4: Report
Output a concise, evidence-backed report containing:
- **Confirmed Findings:** Severity (`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`), category,
  `file:line`, configurable vs. unconditional, traced security sink, concrete exploit/impact,
  and fail-secure remediation.
- **Refuted Candidates Summary:** Count and brief reason (prevents re-triaging noise).
- **Coverage & Limitations:** Scope analyzed, categories swept, derived patterns used, and
  explicit gaps (note: zero candidates is not proof of absence).

## When Not to Use
- Fixed syntactic lint rules with no reachability question (use a linter/SAST).
- Historical committed secret scanning across Git history (use dedicated secret scanners).
