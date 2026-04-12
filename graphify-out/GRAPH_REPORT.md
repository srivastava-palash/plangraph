# Graph Report - .  (2026-04-12)

## Corpus Check
- Corpus is ~13,834 words - fits in a single context window. You may not need a graph.

## Summary
- 197 nodes · 350 edges · 18 communities detected
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 12 edges (avg confidence: 0.83)
- Token cost: 3,200 input · 1,850 output

## God Nodes (most connected - your core abstractions)
1. `normalizeResource()` - 19 edges
2. `viewtfplan AGENTS Guide` - 13 edges
3. `viewtfplan README` - 12 edges
4. `buildReconciliationAdvice()` - 9 edges
5. `adviseResource()` - 8 edges
6. `buildDirectPatch()` - 8 edges
7. `normalizePlan()` - 8 edges
8. `traceModuleInputs()` - 7 edges
9. `render()` - 7 edges
10. `renderDiagram()` - 7 edges

## Surprising Connections (you probably didn't know these)
- `Favicon: Eye with Magnifier Design` --conceptually_related_to--> `Terraform Plan Review`  [INFERRED]
  favicon.svg → ARTICLE.md
- `Drift Reconciliation` --semantically_similar_to--> `Terraform Plan Review`  [INFERRED] [semantically similar]
  README.md → ARTICLE.md
- `viewtfplan Article` --references--> `Sortable Filterable Resource Table`  [EXTRACTED]
  ARTICLE.md → README.md
- `viewtfplan Article` --conceptually_related_to--> `viewtfplan README`  [INFERRED]
  ARTICLE.md → README.md
- `viewtfplan AGENTS Guide` --references--> `viewtfplan README`  [EXTRACTED]
  AGENTS.md → README.md

## Hyperedges (group relationships)
- **Core Data Flow Pipeline: Parse -> Advise -> Reconcile -> Render** — func_parseAndNormalizePlan, func_buildChangeAdvice, func_buildReconciliationAdvice, file_app_js [EXTRACTED 1.00]
- **Local-First Privacy Triad: No Backend + CSP + Browser-Only Processing** — concept_local_first, concept_csp, concept_rationale_no_backend [EXTRACTED 0.95]
- **Review Decision Surface: Summary + Table + Diagram + Policy** — concept_summary_cards, concept_resource_table, concept_dependency_diagram, concept_policy_checks [INFERRED 0.82]

## Communities

### Community 0 - "Reconciliation Engine"
Cohesion: 0.13
Nodes (27): buildAttributeSnippet(), buildDirectPatch(), buildGuidance(), buildPatch(), buildReconciliationAdvice(), buildReviewPatch(), buildSourceIndex(), dedupe() (+19 more)

### Community 1 - "App UI & Export"
Cohesion: 0.08
Nodes (4): compareDecision(), compareResources(), isSelectableReconcileField(), renderReconcileFieldHint()

### Community 2 - "Change Advisor"
Cohesion: 0.17
Nodes (20): adviseResource(), buildChangeAdvice(), buildDraftPatch(), buildRemovalSuggestions(), buildSourceIndex(), dedupeTraceCandidates(), extractAttributeVariableRefs(), findSourceMatch() (+12 more)

### Community 3 - "Design Concepts & Docs"
Cohesion: 0.16
Nodes (19): viewtfplan Article, Content Security Policy Browser Restriction, Dependency Diagram, Drift Reconciliation, Local-First Processing, Policy Checks, Provider Schema Enrichment, Rationale: Conservative Reconciliation Over Certainty (+11 more)

### Community 4 - "Parser Core"
Cohesion: 0.18
Nodes (9): isAbsentLike(), isMeaningfulValue(), normalizePolicyConfig(), parsePolicyConfig(), parseSimpleYaml(), parseYamlScalar(), splitYamlKeyValue(), validatePolicyConfig() (+1 more)

### Community 5 - "Agent Pipeline & Files"
Cohesion: 0.26
Nodes (14): viewtfplan AGENTS Guide, Normalized Plan Model, src/app.js, src/change-advisor.js, index.html, src/model.js, src/parser.js, src/reconciliation.js (+6 more)

### Community 6 - "Field Metadata & Docs"
Cohesion: 0.17
Nodes (12): buildCapacityInsights(), buildDocs(), buildFieldMetadata(), buildOperationalContext(), buildReviewDecision(), dedupe(), deriveLabels(), excerptValue() (+4 more)

### Community 7 - "Risk & Policy Checks"
Cohesion: 0.22
Nodes (10): applyOperationalAnnotations(), buildCostInsights(), buildPolicyCheck(), buildPolicyChecks(), buildRiskProfile(), getValueAtPath(), isPublicIngressChange(), numericDirection() (+2 more)

### Community 8 - "Diagram Rendering"
Cohesion: 0.24
Nodes (10): applyColumnWidths(), buildVisibleDiagram(), collapseAllDiagramClusters(), collectImpactNodeIds(), getVisibleResources(), renderDiagram(), renderDiagramCallouts(), renderRows() (+2 more)

### Community 9 - "HTML Rendering Helpers"
Cohesion: 0.36
Nodes (9): escapeHtml(), getResolvedFields(), getSelectedReconcileFields(), renderBadge(), renderCluster(), renderDecisionBadge(), renderDiagramInspector(), renderInlineDetail() (+1 more)

### Community 10 - "Plan Graph & Schema"
Cohesion: 0.25
Nodes (8): buildGraph(), buildSchemaIndex(), buildSummary(), extractVariableValues(), normalizePlan(), parseAndNormalizePlan(), simplifyProvider(), validatePlan()

### Community 11 - "App Lifecycle & Render"
Cohesion: 0.57
Nodes (7): clearError(), loadPlan(), loadPolicyConfig(), loadSchema(), render(), renderSummary(), setError()

### Community 12 - "Diff & Array Utilities"
Cohesion: 0.5
Nodes (4): arraysEqual(), collectChangedFields(), isPrimitive(), walkDiff()

### Community 13 - "Filter & Select UI"
Cohesion: 1.0
Nodes (3): renderFilters(), setSelectOptions(), unique()

### Community 14 - "Data Model"
Cohesion: 1.0
Nodes (0): 

### Community 15 - "Action Classification"
Cohesion: 1.0
Nodes (2): classifyAction(), isActionableChange()

### Community 16 - "Sample Plan Data"
Cohesion: 1.0
Nodes (0): 

### Community 17 - "Sample Schema Data"
Cohesion: 1.0
Nodes (0): 

## Knowledge Gaps
- **8 isolated node(s):** `viewtfplan Favicon SVG`, `Summary Cards`, `server.mjs`, `tests/run-tests.mjs`, `Rationale: Conservative Reconciliation Over Certainty` (+3 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **Thin community `Data Model`** (2 nodes): `model.js`, `emptyNormalizedPlan()`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Action Classification`** (2 nodes): `classifyAction()`, `isActionableChange()`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Sample Plan Data`** (1 nodes): `sample-plan.js`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Sample Schema Data`** (1 nodes): `sample-schema.js`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `viewtfplan README` connect `Design Concepts & Docs` to `Agent Pipeline & Files`?**
  _High betweenness centrality (0.018) - this node is a cross-community bridge._
- **Why does `viewtfplan AGENTS Guide` connect `Agent Pipeline & Files` to `Design Concepts & Docs`?**
  _High betweenness centrality (0.016) - this node is a cross-community bridge._
- **What connects `viewtfplan Favicon SVG`, `Summary Cards`, `server.mjs` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Reconciliation Engine` be split into smaller, more focused modules?**
  _Cohesion score 0.13 - nodes in this community are weakly interconnected._
- **Should `App UI & Export` be split into smaller, more focused modules?**
  _Cohesion score 0.08 - nodes in this community are weakly interconnected._