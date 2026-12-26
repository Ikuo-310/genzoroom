# GenzoRoom Development Instructions

## Scope

These instructions apply repository-wide to all future GenzoRoom development tasks. Phase-specific implementation requirements belong in individual task instructions, not this file.

## Core Development Principles (Highest Priority)

GenzoRoom is under active development. Prioritize feature completeness, usability, and implementation simplicity. This section takes precedence over any conflicting instructions in this file.

### Prefer Working Functionality

- Breaking changes are acceptable. Backward compatibility and migration of existing Recipes, History, internal database data, or API formats are generally not required.
- Replace existing implementations and remove obsolete code when needed.
- Prioritize working functionality over complex mechanisms for hypothetical future problems. Keep phases to the necessary minimum, and allow temporary implementations.

### Responsibilities

- Immich manages photo originals.
- LightCraft owns RAW development algorithms and interpretation of Native settings.
- GenzoRoom owns the UI, user interactions, persistence, History, and integration with other systems.
- Do not duplicate verification or implementation of LightCraft's internal development processing or settings interpretation in GenzoRoom.

### Safeguards and Implementation Decisions

- Base safeguards on concrete failure modes and data-loss risks. Do not add state management, validation, recovery, or abstractions solely for hypothetical future problems.
- Simplify or remove existing safeguards when they no longer serve a concrete purpose.
- Preserve protection against unintended changes to or deletion of photo originals, and prevent clear data corruption.
- ChatGPT and Codex implementation instructions must follow these principles. Do not add unrequested compatibility work or safeguards, expand changes beyond the requested functionality, or delay needed usability for a hypothetical future end state. Keep testing to the minimum required for the scope of the change.

## Code comments

- Add concise English comments for non-obvious design decisions, invariants, compatibility requirements, defensive code, and complex event ordering.
- Explain why an implementation is necessary rather than merely describing what it does. Pay particular attention to interactions between keyboard focus, pointer events, asynchronous operations, History, and persistence.
- Update or remove comments when changing the behavior they describe.
- Avoid redundant comments, commented-out code, and unnecessary documentation. Do not perform unrelated comment-only rewrites during ordinary feature development.

## Source of truth

- Treat the local working tree as the authoritative source for the current task. Inspect relevant source files, tests, and documentation before modifying them.
- Preserve unrelated and uncommitted changes. Do not fetch, pull, reset, or overwrite the working tree unless explicitly requested.
- Follow the existing architecture and naming conventions.

## Implementation

- Reuse existing components, utilities, and state-management mechanisms where possible instead of duplicating functionality.
- Keep changes focused on the requested task; avoid speculative abstractions and unrelated refactoring.
- Preserve existing behavior unless the requested change explicitly modifies it.
- Identify relevant dependencies before editing a change that affects multiple subsystems.

### LightCraft Integration Principles

LightCraft is the source of truth for RAW development. LightCraft owns RAW decoding, development and image generation; interpretation and normalization of development parameters; curve interpolation, colour processing, lens correction and other image algorithms; and the meaning of its Native API settings changes.

GenzoRoom owns connecting UI actions to the Native API, communication/session/error handling, Recipe and History persistence and operation management (including Undo/Redo), and the Export Queue, generated-file lifecycle and Immich registration.

Use LightCraft's published Native API contract rather than reimplementing or independently proving its internal algorithms. Validate basic input types, ranges and sizes, communication outcomes, and the integrity of data GenzoRoom persists. Do not generally require a complete Native settings snapshot to match a hard-coded inventory of fields. Preserve unknown Native fields when doing so does not prevent storage or restoration. Do not add per-operation comparisons of every field assumed to be unchanged, or GenzoRoom-side guarantees for Preview/Export rendering and interpolation accuracy, without identifying a concrete GenzoRoom-owned failure that the check prevents. Prefer checks that tolerate normal LightCraft updates and newly added settings.

Existing checks may be simplified or removed when they no longer serve a concrete purpose. Preserve authentication, command authorization, protection of original photos, and data integrity at persistence boundaries. Native replies must still be checked for basic transport shape and operation success. If a Native API change breaks compatibility, update the GenzoRoom adapter. Base additional verification decisions on concrete failure boundaries and avoid duplicating mechanisms without a demonstrated need.

### Structured diagnostics / logging

- For features and fixes, consider diagnostic boundaries: network request/response/failure, asynchronous start/completion, generation changes, stale results, abort/cancellation, retry/attempt, save/load, validation mismatch, fallback, partial outcomes, batch/chunk processing, and important frontend/backend state transitions. Select useful boundaries; do not log every click.
- Reuse the existing structured loggers, schemas, and privacy boundaries. Preserve useful technical metadata such as asset/Stack/member/primary IDs, operation/request/correlation/generation/save IDs, revision, counts, sizes/bytes, timing, method, logical endpoint, HTTP status, phase/state/result, errorCode, exceptionType, versions, cursors, retries, and safe expected/actual validation data.
- Never record API keys, authorization/session credentials, cookies, passwords, access/refresh tokens, raw headers/bodies, full URLs, photo binaries/pixel buffers, Recipe/History bodies, Clipboard content, casually collected absolute filesystem paths, or unlimited user text. Safe derived metadata such as recipeVersion, historyCursor/historyLength, payloadBytes, and pixelCount remains allowed.
- Logging failure must not fail the underlying operation or change its semantics. Restrict expensive diagnostic verification or extra network requests to explicit levels such as debug. Do not automatically capture stdlib/Uvicorn/httpx/browser-console output. Check both frontend and backend impacts when changing logging rules.
- Choose severity by the effect on the GenzoRoom operation, not upstream HTTP status alone: error means required work cannot complete normally; warn means a recoverable abnormal condition (validation/verification mismatch, fallback, partial failure, stale state, unexpected shape, or exhausted retry while higher-level work continues); info means significant operation lifecycle/outcome or a material state transition; debug means detailed reproduction evidence, requests/responses, per-operation metadata, generations, chunks, timing, and internal transitions.
- Levels are cumulative (error; error+warn; error+warn+info; all at debug; none at off). Choose the lowest severity that preserves the event where it is useful. Do not inflate routine success to warn/error or hide important abnormal conditions at debug.
- When lower-level warnings ultimately cause a required GenzoRoom operation to fail, emit an operation-level error for the terminal failure rather than only retaining lower-level warnings. For batch work, distinguish recoverable partial failure from failure of the required overall operation.

### Keyboard shortcuts: centralized definitions and display

- Add or change application shortcuts only in the shared `shortcutBindings` registry in `frontend/src/editShortcuts.ts`. Keep command IDs separate from declarative bindings; components and Native Desktop code must not define independent key assignments or modifier matching.
- Use logical modifiers for ordinary application commands: Primary means Ctrl on Windows/Linux and Command on macOS; Alternate means Alt on Windows/Linux and Option on macOS. Shift matching uses the same `shiftKey` semantics on every platform. Use shared modifier helpers for modified pointer actions too. Keep physical Ctrl, Meta, or Alt bindings only when a feature genuinely requires that physical key.
- Use `matchesShortcut()` or, when matching a key release independent of modifiers, `matchesShortcutKey()`. Keep action execution and state ownership in the component or hook that owns the feature; do not move all keyboard handling into a global dispatcher.
- Display menu, tooltip, shortcut-list, and Native menu labels with `formatShortcut()` from `frontend/src/shortcutDisplay.ts`. Do not hard-code shortcut display strings. This keeps Ctrl / Alt / Shift on Windows/Linux and ⌘ / ⌥ / ⇧ on macOS aligned with the registry's platform behavior.
- The registry is for application commands, not every keyboard interaction. Native or local UI behavior such as Tab / Shift+Tab, Escape, Enter / Space, slider arrows, component focus navigation, and native form editing can remain with their controls. Check for conflicts with registered commands.
- Callers remain responsible for applicable event and availability guards, including `defaultPrevented`, IME composition, repeats, native editing targets, dialogs/menus, and feature states such as disabled, switching, or saving. If compatibility requires direct key matching, establish the existing-behavior or platform/browser reason and record it in a concise code comment or the architecture document when needed.
- When adding a shortcut, check conflicts with existing assignments, platform-specific input matching and display, and whether the shortcut list reflects the registry. If the shared system cannot express a required operation, extend the shared system instead of adding a one-off implementation.

## Compatibility and data integrity

- The supported Backend Python baseline is 3.14 for development, tests, and production Docker. Check Backend compatibility against Python 3.14. The Windows development/test environment uses the repository `.venv` on Python 3.14; do not pin a patch version here.
- Treat Recipe, History, Undo/Redo, persistent edit state, and frontend/backend validation as interconnected systems. When modifying any of them, check the impact on the others.
- Do not change persistent-data versions or database schemas unnecessarily.
- Maintain existing save-failure, retry, and conflict-handling guarantees.
- For backend tests on Windows, use the repository virtual environment:
  `I:\code\genzoroom\.venv\Scripts\python.exe`
- Run backend pytest with `I:\code\genzoroom\backend` as the working directory.
  Example:
  `I:\code\genzoroom\.venv\Scripts\python.exe -m pytest`
- If running this executable in the normal sandbox fails with `Permission denied` (including a `uv` trampoline error), rerun the same executable and arguments with privileged execution. Do not switch to `Activate.ps1`, `activate.bat`, or another Python environment.
- If a Windows Backend test appears to stop during `asyncio` event-loop initialization, first check the minimal `asyncio.run()` program with the specified executable and `backend` working directory. If it stops in the sandbox, rerun that program with privileged execution. Resume Backend tests with the same executable and working directory only if the minimal program succeeds.

## Stack / Album invariants

- Stack-related Immich Album membership is normalized onto the final COVER. Final non-COVER members leave those Albums except for explicit cases such as reserved Trash assets.
- Stack Trash eligibility follows the current COVER: a former COVER can be reserved when it is now a non-COVER original Stack member; current COVERs and added non-members remain protected. RAW and other formats require the same explicit reservation and confirmation. Trash-reserved Assets are excluded from Album cleanup and keep their Album membership when sent to normal Trash.
- Dissolving a Stack expands its Album memberships to every released Asset. Export that creates or changes a Stack COVER follows the same normalization.
- Do not persist Album membership history in GenzoRoom; use Immich's current state when each operation runs.
- Do not validate Album behavior from GenzoRoom Gallery alone. Gallery hides Stack non-COVER assets, so tests for Album membership writes must inspect raw Immich Album membership too.

## Testing

- Add or update regression tests for new behavior and bug fixes. Test interactions between related features, not only isolated functions.
- Use risk-based, change-scoped testing throughout implementation, completion audits, and follow-up fixes. Select tests based on the changed code, affected dependencies, integration boundaries, and potential regressions. Do not treat a completion audit as an automatic requirement to run the entire test suite.
- For small, isolated Frontend changes, run relevant Frontend unit and integration tests only. Do not run Backend tests unless the change affects Backend behavior, API contracts, shared data structures, persistence, or another relevant cross-layer dependency.
- For Backend-only changes, run relevant Backend unit and integration tests. Do not run Frontend tests unless the change affects Frontend-facing contracts or behavior.
- For changes spanning Frontend and Backend, test the affected components on both sides and their integration boundaries.
- Expand test coverage for broad changes, shared infrastructure, persistent data, migrations, Queue processing, Undo/Redo, concurrency, failure recovery, security-sensitive behavior, or other high-risk changes. Run the complete Frontend and/or Backend test suite when the impact or regression risk justifies it, not simply because a feature or bug fix is complete.
- At the first completion audit, review the implementation diff, relevant dependencies, test coverage, failure boundaries, and regression risks. Run any additional focused or broader tests needed to close identified verification gaps. A completion audit does not require full Frontend and Backend test suites by default.
- Before running a complete Frontend or Backend test suite, identify and report why focused testing is insufficient. Do not automatically run both full suites when only one subsystem is affected. Respect explicit user instructions limiting test scope.
- Reuse successful test results from the same unchanged code state when applicable. After an audit finding is fixed, rerun tests affected by the fix and its dependent integration points rather than repeating unrelated test suites. Expand verification if the correction changes the original risk assessment.
- If a test fails or times out during a broad run, reproduce it with a focused run before attributing the failure to the current change. Investigate genuine failures, but do not automatically repeat the entire suite for an isolated timeout. Report unresolved failures and verification gaps.
- Run applicable TypeScript checks, production builds, and `git diff --check`. For Frontend-only changes, do not run unrelated Backend checks or builds. For Backend-only changes, do not run unrelated Frontend checks or builds. Broaden these checks when dependencies or generated artifacts cross subsystem boundaries.
- When preparing a release, review existing test and audit results alongside the scope of changes made since. Run additional checks only when needed; do not repeat all tests solely because a release is being prepared.
- Keep test output concise. Report test counts, failures, skips, relevant warnings, and the scope of executed tests without unnecessarily displaying verbose output from successful tests.
- Do not omit necessary tests merely to save time or tokens. Report any verification gap and never claim an unrun test or manual check passed.
- When changing database schemas, migrations, container startup behavior, runtime dependencies, ports, storage paths, or other properties verified by the release Smoke Test, review `release/smoke-test.sh` and update its expectations when necessary.
- Validate modified Smoke Test assertions with focused executable checks where practical. Shell syntax checks alone are insufficient for embedded Python or SQL.
- Do not run the full Docker release Smoke Test for routine development changes. GitHub Actions performs it during distribution-image builds. Report any remaining verification gap.

## Development workflow

- When updating LightCraft, follow [the update guide](docs/research/lightcraft/UPDATE_GUIDE.md): verify the pinned upstream commit and every GenzoRoom patch, fail on partial/duplicate application, then build and test native Before/After capability and affected GenzoRoom behavior. Verify the actual binary's schema, response kind and SHA-256 receipt; version alone is insufficient. Check compatibility against the actual Native API contract and affected GenzoRoom flows; do not turn this into a requirement to match LightCraft's internal implementation or guarantee pixel-level output equivalence beyond its published contract. Retire a patch only after upstream equivalents pass the same compatibility checks.
- When adding, modifying, or removing a managed LightCraft patch, update the affected responsibility index in `docs/research/lightcraft/UPDATE_GUIDE.md` and the relevant integration documentation as part of feature completion.
- Document the purpose of each patch change, affected Native files and functions, required GenzoRoom-facing contracts, upstream replacement criteria, and relevant focused tests or artifact probes.
- Keep the patch responsibility index consistent with the actual managed patch. Treat `native/lightcraft/manifest.json` as the authoritative source for upstream identity, patch targets, digests, and contract versions.
- Clearly distinguish current contracts and procedures from historical implementation records. Preserve historical verification results without presenting them as current requirements.
- Limit documentation verification to the changed patch responsibilities and affected contracts. Do not require a full patch audit, unrelated tests, or performance benchmarks for every patch change.

### Development-environment cleanup

- Keep research results, design rationale, implementation history, and audit or verification records in version-controlled project documentation. A completed Phase's physical checkout or build environment does not need permanent retention solely for possible future reuse; creating an archive of retired environments is not a routine requirement.
- After a Phase's implementation, audit, required runtime verification, documentation updates, and commit/push are complete, inventory its dedicated Cargo targets, research or verification checkouts, patch-application environments, obsolete Native binaries, diagnostic outputs, and distribution artifacts as cleanup candidates. Confirm that required research is recorded and no current environment depends on each candidate before proposing removal.
- Keep the current LightCraft build checkout independent, with its Git objects and common directory inside the retained checkout. Git worktrees are allowed when their owning repository and lifecycle are explicit. Before deleting any checkout, inspect `.git` directories and pointer files, `--git-dir`, `--git-common-dir`, `git worktree list`, alternates, `core.worktree` and other path settings, plus junctions, symbolic links, relevant hard links, scripts, environment variables, and resolver references. Checking alternates alone does not establish independence.
- Before destructive cleanup, present the exact paths, dependencies checked, effects, and recovery implications and obtain user approval under the data-deletion safeguard above. Archives may be used when useful, but are not required by default. After approved cleanup, verify Git operations and the existing source-state check for retained checkouts, along with hashes or presence of protected runtime artifacts and caches.
- Treat 20–30 GiB as a reference range for the development directory and 50 GiB as a point to review accumulated build outputs and temporary environments. These are inventory prompts, not hard limits; do not remove a needed environment based on size alone.

- For implementation and bug-fix tasks, commit and push completed changes after the required tests and checks pass, unless explicitly instructed otherwise.
- For read-only investigations, reviews, and audits, do not commit or push unless explicitly requested.
- Preserve unrelated and pre-existing uncommitted changes. Never include them in a commit without explicit authorization.
- Do not amend, rebase, reset, force-push, or otherwise rewrite existing Git history unless explicitly requested.
- Use Conventional Commits with an English type prefix and a Japanese change summary after the colon, for example `fix: RAWスライダーのフォーカスを維持`.
- The user performs deployment, NAS verification, and manual Windows Desktop/browser testing. Do not perform these operations or claim they have been completed.
- Do not update README, CHANGELOG, or other project documentation unless the task requests it or the implementation makes an update necessary.
- Keep README content for general users: describe features, operation, and limitations, not internal implementation or development history. Normally leave README unchanged during implementation, audit, and fix work. Once a feature is confirmed complete, update README for changes that affect users. Before completion, update it only when explicitly requested or when correcting a serious error or misleading instruction.
- Keep `README.md` and `README.ja.md` aligned and update both in the same change, using natural wording in each language rather than a literal translation. Keep feature descriptions concise; put technical specifications in `docs/architecture.md` and deployment information in the English and Japanese deployment guides.
- Maintain CHANGELOG as a user-facing change history. Finalize entries for a release only when explicitly instructed to prepare or publish that release.
- If it is unclear whether a completed feature warrants a README update, do not add content speculatively; report whether an update appears necessary in the task summary.
- At the end of each task, report changed files, key design decisions, test results, commit SHA and push status when applicable, and any remaining risks or manual verification requirements.
