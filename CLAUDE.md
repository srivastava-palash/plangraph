# AGENTS.md

## Approach

- Think before acting. Read existing files before writing code.
- Be concise in output but thorough in reasoning.
- Prefer editing over rewriting whole files.
- Do not re-read files you have already read unless the file may have changed.
- Test your code before declaring done.
- No sycophantic openers or closing fluff.
- Keep solutions simple and direct.
- User instructions always override this file.

## Context Navigation

When you need to understand the codebase, docs, or any files in this project:

1. ALWAYS query the knowledge graph first: `/graphify query "your question"`
2. Only read raw files if I expeclictly say "read the file" or "look at the raw file" or "look into the directory"
3. use `graphify-out/`as your navigation entrypoint for browsing structure

## Snapshot

```text
viewtfplan
├── Input: terraform show -json plan.out
├── Optional: terraform providers schema -json
├── Optional: uploaded Terraform source folder
├── Core flow:
│   raw plan JSON
│     -> parser normalize
│     -> model summary/graph/resources
│     -> advisor + reconciliation hints
│     -> browser-only UI
└── Output:
    review table
    dependency diagram
    source-backed advice
    draft patch previews
    drift reconciliation previews
```

## What This App Is

- Local/browser-side Terraform plan review UI.
- No backend API for uploaded content.
- Main job: make `terraform show -json` easier to review.
- New job: preview conservative code edits when users want to accept UI-made drift into Terraform.

## What This App Is Not

- Not a full Terraform runner.
- Not a full HCL refactoring engine.
- Not safe for arbitrary reverse-generation from live cloud state.
- Not allowed to silently mutate user files from the browser.

## Fast File Map

| Area           | Purpose                                                | Files                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| UI shell       | DOM structure, panels, controls                        | [index.html](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/index.html), [styles.css](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/styles.css)                                     |
| Main app       | State, rendering, event binding                        | [src/app.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/app.js)                                                                                                                    |
| Plan parsing   | Normalize Terraform JSON into app model                | [src/parser.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/parser.js)                                                                                                              |
| Model shape    | Empty/default normalized model                         | [src/model.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/model.js)                                                                                                                |
| Advice engine  | Why-it-exists, collateral, removal hints               | [src/change-advisor.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/change-advisor.js)                                                                                              |
| Reconciliation | Source matching and conservative reverse patch preview | [src/reconciliation.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/reconciliation.js)                                                                                              |
| Sample data    | Local demo fixtures                                    | [src/sample-plan.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/sample-plan.js), [src/sample-schema.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/sample-schema.js) |
| Local server   | Static serving + security headers                      | [server.mjs](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/server.mjs), [\_headers](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/_headers)                                        |
| Tests          | Lightweight Node test runner                           | [tests/run-tests.mjs](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/tests/run-tests.mjs)                                                                                                  |

## Data Flow

```text
plan.json
  -> parseAndNormalizePlan()
  -> normalized plan
      - metadata
      - summary
      - graph
      - resources[]
  -> buildChangeAdvice()
  -> buildReconciliationAdvice()
  -> renderSummary/renderRows/renderDiagram
```

## Resource Detail Stack

```text
resource
├── overview
├── risk / cost / policy / change-driver
├── field metadata
├── dependencies
├── source-backed advice
├── docs links
├── raw before/after/json
├── draft patch
├── reconciliation selection state
├── resolved review state
└── reconciliation patch
```

## Current Reconciliation Rules

### Safe in v1

- Matched root `resource` block exists in uploaded source.
- Selected field is a simple top-level attribute like `desired_capacity`.
- Replacement is line-based and unambiguous.

### Review state semantics

- `Select` means the field is included in reconciliation analysis and patch preview.
- `Resolved` means the reviewer has handled or accepted that field during review.
- Resolved state is UI/session state only. It does not mutate Terraform files by itself.
- If a field is unselected, it must not stay resolved.
- The collapsed table row should still expose review progress as counts, so users can see selection/resolution state without expanding every row.

### Not safe in v1

- Nested fields like `tags.env`.
- Arrays or object reshaping.
- `dynamic` blocks.
- `for_each` / `count` driven structures.
- Module-generated resources where only the module call is visible.
- Expression-preserving edits where the current value is not a literal.

## When Changing Code

### Parser changes

- Keep normalized shape stable unless there is a real model change.
- Add tests for new summary/resource fields.
- Avoid making parser output depend on DOM concerns.

### UI changes

- Keep browser-only behavior intact.
- Preserve large-plan usability.
- Prefer extending existing detail cards and filters instead of adding scattered controls.
- Preserve the distinction between reconciliation selection and resolution state unless explicitly redesigning that workflow.

### Reconciliation changes

- Stay conservative.
- Prefer “cannot safely edit” over fake confidence.
- Separate preview generation from actual file mutation.
- Never claim full reverse Terraform support unless a real HCL-aware writer exists.

## Preferred Workflow For Agents

1. Read [README.md](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/README.md) and the file map above.
2. Inspect [src/app.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/app.js) for UI/state impact.
3. Inspect [src/parser.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/parser.js) if model behavior is affected.
4. Inspect [src/change-advisor.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/change-advisor.js) or [src/reconciliation.js](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/src/reconciliation.js) for source-backed logic.
5. Add or update tests in [tests/run-tests.mjs](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/tests/run-tests.mjs).
6. Run `npm test`.

## Guardrails

- Treat uploaded Terraform code and plans as sensitive.
- Do not introduce backend upload behavior unless explicitly requested.
- Do not weaken CSP/privacy posture casually.
- Do not replace conservative wording with certainty when the source match is partial.
- Do not auto-write Terraform files without explicit product support and review UX.

## Good Change Patterns

```text
Need new plan heuristic?
  -> parser.js + tests

Need new per-resource explanation?
  -> change-advisor.js + app.js render

Need new drift-to-code suggestion?
  -> reconciliation.js + app.js render + tests

Need new control/filter?
  -> index.html + app.js state/render + styles.css
```

## Bad Change Patterns

```text
DOM-specific logic inside parser/model
Regex-heavy "edit anything" HCL mutation claims
Network calls from frontend bundle
UI-only changes with no tests for changed plan semantics
Silent expansion of scope from preview patch -> real file write
```

## Test Command

```bash
npm test
```

## Definition Of Done

- Behavior matches the requested UX.
- Conservative failure paths are explicit.
- Tests cover the new logic.
- README or visible UI text is updated if the feature changes user expectations.
