# viewtfplan

Local Terraform plan review UI for large `terraform show -json` outputs.

## Run

```bash
npm start
```

Open `http://127.0.0.1:4173`.

Local development uses [server.mjs](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/server.mjs). Static hosts such as Cloudflare Pages should use the included [`_headers`](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/_headers) file to mirror the same browser-side security headers.

## Privacy / Hosting Notes

- Uploaded plan files, provider schema files, and Terraform folders are processed locally in the browser session.
- The current app does not send uploaded content to any backend API and does not persist those uploads across refreshes.
- When served with the included `server.mjs`, the app sends a restrictive Content Security Policy and disables outbound network fetches from app code with `connect-src 'none'`.
- For Cloudflare Pages, the repository includes a matching [`_headers`](/Users/sudopalash/fromPalashWithLove/love/viewtfplan/_headers) file so the static deployment keeps the same browser-side restrictions.
- If you host this publicly, the privacy guarantee depends on serving the unmodified app bundle and keeping it free of extra analytics, CDNs, or upload endpoints.
- This is suitable for public access as a static/local-processing tool, but users should still treat Terraform code as sensitive infrastructure data and review the deployed source they trust.

## Input

Generate a plan file and export JSON:

```bash
terraform plan -out=plan.out
terraform show -json plan.out > plan.json
```

Optional schema enrichment:

```bash
terraform providers schema -json > provider-schema.json
```

Optional local policy rules:

```yaml
includeDefaults: true
rules:
  - type: required-tags
    tags: [owner, env, service]
    severity: medium
  - type: required-true
    resourceTypes: [aws_db_instance]
    field: storage_encrypted
    severity: high
  - type: disallow-action
    actions: [delete]
    workspaces: [prod]
    severity: high
  - type: annotate
    resourceTypes: [aws_db_instance]
    team: database-platform
    runbook: https://internal.example/runbooks/db
    rollbackNotes: Restore from latest snapshot before retry.
    serviceImpactTags: [stateful, customer-data]
```

Load `plan.json` with the file picker or paste the JSON into the app.
Upload `provider-schema.json` to enrich field descriptions, replacement hints, and docs metadata.
Upload a JSON or YAML policy config to enforce local review rules such as required tags, encryption, forbidden values, naming patterns, public ingress, or workspace-specific delete bans.
Upload a Terraform folder to enable source-backed explanation, collateral preview, draft patch suggestions, and drift-reconciliation patch previews.

## Tests

```bash
npm test
```

## Current v1 behavior

- Summary cards for total resources, action counts, replacements, modules, and providers.
- Approval-oriented review buckets for `blocked`, `manual review`, and `auto apply`.
- Sortable/filterable table for resource changes with inline expandable details.
- Dedicated diagram mode for plan-derived dependency and impact visualization.
- Deterministic labels such as `networking`, `iam`, `compute`, `database`, `replacement`, and `scale-like change`.
- Risk scoring with blast-radius hints and explicit reasons for high-risk rows.
- Exportable Markdown and JSON review artifacts for pull requests and CI archives.
- Configurable policy checks from local JSON or YAML files, with optional built-in defaults.
- Rule-driven operational metadata such as owner/team, runbook links, rollback notes, and service impact tags.
- Optional provider schema ingestion from `terraform providers schema -json`.
- Field-level enrichment for sensitive/computed/force-replacement hints when schema data is available.
- Drift reconciliation controls that let reviewers select changed fields, generate copy-paste Terraform attribute snippets, and preview conservative code edits for simple root attributes.
- Resource and provider documentation links for supported providers.
- Grouped graph clusters by module and resource type to keep large plans readable.
- Per-resource details with changed fields, before/after excerpts, raw JSON, and upstream/downstream dependency context.
- Explicit incomplete-dependency messaging when references are missing from the loaded plan.
- Conservative graph semantics: explicit dependencies only, with missing context called out instead of inferred attachments.
