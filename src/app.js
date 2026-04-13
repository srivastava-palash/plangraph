import { parseAndNormalizePlan, parsePolicyConfig, parseProviderSchema } from "./parser.js";
import { SAMPLE_PLAN } from "./sample-plan.js";
import { SAMPLE_PROVIDER_SCHEMA } from "./sample-schema.js";
import { buildChangeAdvice } from "./change-advisor.js";
import { buildReconciliationAdvice } from "./reconciliation.js";
import {
  applyGroupDecision,
  buildGuidedReviewExport,
  buildGuidedReviewJson,
  buildReviewStorageKey,
  createReviewSnapshot,
  getEffectiveReviewedResourceIds,
  groupResources,
  reviewSnapshotMatchesPlan,
} from "./guided-review.js";

const COLUMN_CONFIG = [
  { key: "address", label: "Address", minWidth: 280, defaultVisible: true },
  { key: "action", label: "Action", minWidth: 105, defaultVisible: true },
  { key: "module", label: "Module", minWidth: 170, defaultVisible: false },
  { key: "provider", label: "Provider", minWidth: 130, defaultVisible: false },
  { key: "changes", label: "Changes", minWidth: 190, defaultVisible: true },
  { key: "risk", label: "Risk", minWidth: 150, defaultVisible: true },
  { key: "labels", label: "Labels", minWidth: 180, defaultVisible: false },
  { key: "deps", label: "Deps", minWidth: 170, defaultVisible: true },
];

const state = {
  plan: null,
  providerSchema: null,
  providerSchemaFilename: null,
  policyConfig: null,
  policyConfigFilename: null,
  sourceFiles: [],
  adviceByResourceId: {},
  reconcileSelectionsByResourceId: {},
  resolvedFieldsByResourceId: {},
  reviewedResourceAddresses: new Set(),
  groupDecisions: {},
  groupNotes: {},
  collapsedDiagramClusterIds: new Set(),
  collapsedGroupIds: new Set(),
  theme: readStoredTheme(),
  view: "table",
  reviewMode: false,
  restoredReviewState: false,
  selectedResourceId: null,
  selectedDiagramNodeId: null,
  columnWidths: Object.fromEntries(COLUMN_CONFIG.map((column) => [column.key, column.minWidth])),
  visibleColumns: Object.fromEntries(COLUMN_CONFIG.map((column) => [column.key, column.defaultVisible])),
  filters: {
    search: "",
    action: "all",
    reconcile: "candidate",
    module: "all",
    provider: "all",
    label: "all",
    decision: "all",
    groupBy: "none",
    sort: "risk",
    diagramFocus: "all",
  },
};

const elements = {
  fileInput: document.querySelector("#file-input"),
  schemaInput: document.querySelector("#schema-input"),
  policyInput: document.querySelector("#policy-input"),
  sourceInput: document.querySelector("#source-input"),
  jsonInput: document.querySelector("#json-input"),
  parseButton: document.querySelector("#parse-json"),
  loadSample: document.querySelector("#load-sample"),
  themeToggle: document.querySelector("#theme-toggle"),
  status: document.querySelector("#status"),
  schemaStatus: document.querySelector("#schema-status"),
  policyStatus: document.querySelector("#policy-status"),
  sourceStatus: document.querySelector("#source-status"),
  errorMessage: document.querySelector("#error-message"),
  reviewRestoreNote: document.querySelector("#review-restore-note"),
  exportStatus: document.querySelector("#export-status"),
  summaryCards: document.querySelector("#summary-cards"),
  summarySubtitle: document.querySelector("#summary-subtitle"),
  tableSubtitle: document.querySelector("#table-subtitle"),
  diagramSubtitle: document.querySelector("#diagram-subtitle"),
  table: document.querySelector("#resource-table"),
  colgroup: document.querySelector("#resource-colgroup"),
  columnToggleList: document.querySelector("#column-toggle-list"),
  rows: document.querySelector("#resource-rows"),
  tablePanel: document.querySelector(".table-panel"),
  diagramPanel: document.querySelector(".diagram-panel"),
  diagramCanvas: document.querySelector("#diagram-canvas"),
  diagramInspector: document.querySelector("#diagram-inspector"),
  diagramCollapseAll: document.querySelector("#diagram-collapse-all"),
  diagramExpandAll: document.querySelector("#diagram-expand-all"),
  filters: {
    view: document.querySelector("#view-select"),
    search: document.querySelector("#search-input"),
    action: document.querySelector("#action-filter"),
    reconcile: document.querySelector("#reconcile-filter"),
    module: document.querySelector("#module-filter"),
    provider: document.querySelector("#provider-filter"),
    label: document.querySelector("#label-filter"),
    decision: document.querySelector("#decision-filter"),
    groupBy: document.querySelector("#group-by-filter"),
    sort: document.querySelector("#sort-select"),
    diagramFocus: document.querySelector("#diagram-focus"),
  },
  reviewModeToggle: document.querySelector("#review-mode-toggle"),
  reviewProgress: document.querySelector("#review-progress"),
  reviewProgressText: document.querySelector("#review-progress-text"),
  reviewProgressBar: document.querySelector("#review-progress-bar"),
  nextUnreviewed: document.querySelector("#next-unreviewed"),
  exportSummary: document.querySelector("#export-summary"),
  exportMarkdown: document.querySelector("#export-markdown"),
  exportJson: document.querySelector("#export-json"),
  exportPreview: document.querySelector("#export-preview"),
};

bindEvents();
applyTheme();
renderColumnPicker();
bindColumnResizers();
applyColumnWidths();
render();

function bindEvents() {
  elements.fileInput.addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (!file) return;
    const text = await file.text();
    elements.jsonInput.value = text;
    loadPlan(text, file.name);
  });

  elements.schemaInput.addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (!file) return;
    const text = await file.text();
    loadSchema(text, file.name);
  });

  elements.policyInput.addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (!file) return;
    const text = await file.text();
    loadPolicyConfig(text, file.name);
  });

  elements.sourceInput.addEventListener("change", async (event) => {
    const files = Array.from(event.target.files || []).filter(isTerraformSourceFile);
    if (files.length === 0) return;
    state.sourceFiles = await Promise.all(files.map(async (file) => ({
      filename: file.webkitRelativePath || file.name,
      content: await file.text(),
    })));
    const rootFolder = inferRootFolder(files);
    elements.sourceStatus.textContent = `Loaded ${state.sourceFiles.length} Terraform source file${state.sourceFiles.length === 1 ? "" : "s"} from ${rootFolder}.`;
    if (state.plan) {
      state.adviceByResourceId = buildChangeAdvice(state.plan, state.sourceFiles);
      render();
    }
  });

  elements.parseButton.addEventListener("click", () => {
    loadPlan(elements.jsonInput.value, "pasted-plan.json");
  });

  elements.themeToggle.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    storeTheme(state.theme);
    applyTheme();
  });

  elements.reviewModeToggle.addEventListener("click", () => {
    state.reviewMode = !state.reviewMode;
    if (state.reviewMode && state.filters.groupBy === "none") {
      state.filters.groupBy = "module";
    }
    render();
  });

  elements.nextUnreviewed.addEventListener("click", () => {
    focusNextUnreviewedGroup();
  });

  elements.exportSummary.addEventListener("click", async () => {
    if (!state.plan) {
      setError("Load a plan before exporting a review summary.");
      return;
    }
    const groups = getVisibleGroups();
    const content = buildGuidedReviewExport(state.plan, groups, state.groupDecisions, state.groupNotes);
    const copied = await copyText(content);
    clearError();
    elements.exportStatus.textContent = copied
      ? "Copied guided review summary to the clipboard."
      : "Prepared guided review summary for manual copy.";
  });

  elements.exportMarkdown.addEventListener("click", () => {
    if (!state.plan) {
      setError("Load a plan before exporting review artifacts.");
      return;
    }
    downloadFile(`${baseExportFilename()}.md`, buildMarkdownExport(state.plan));
    clearError();
    elements.exportStatus.textContent = "Exported Markdown summary for the current plan.";
  });

  elements.exportJson.addEventListener("click", () => {
    if (!state.plan) {
      setError("Load a plan before exporting review artifacts.");
      return;
    }
    downloadFile(`${baseExportFilename()}.json`, JSON.stringify(buildJsonExport(state.plan), null, 2));
    clearError();
    elements.exportStatus.textContent = "Exported machine-readable review JSON for the current plan.";
  });

  elements.loadSample.addEventListener("click", () => {
    const sample = JSON.stringify(SAMPLE_PLAN, null, 2);
    elements.jsonInput.value = sample;
    state.providerSchema = SAMPLE_PROVIDER_SCHEMA;
    state.providerSchemaFilename = "sample-provider-schema.json";
    state.policyConfig = null;
    state.policyConfigFilename = null;
    state.reconcileSelectionsByResourceId = {};
    state.resolvedFieldsByResourceId = {};
    elements.policyStatus.textContent = "No policy config loaded. Built-in policy heuristics stay active.";
    state.sourceFiles = [
      {
        filename: "network.tf",
        content: `resource "aws_security_group" "app" {\n  name = "app-sg"\n}\n\nresource "aws_vpc" "main" {\n  cidr_block = "10.0.0.0/16"\n}\n\nresource "aws_db_subnet_group" "db" {\n  name = "db-subnets"\n}`,
      },
      {
        filename: "compute.tf",
        content: `resource "aws_autoscaling_group" "api" {\n  desired_capacity = 5\n}\n\nresource "aws_launch_template" "api" {\n  name = "api-template-v4"\n}`,
      },
      {
        filename: "data.tf",
        content: `resource "aws_db_instance" "app" {\n  identifier = "app-db"\n}`,
      },
    ];
    elements.sourceStatus.textContent = `Loaded ${state.sourceFiles.length} Terraform source files from sample data.`;
    loadPlan(sample, "sample-plan.json");
  });

  elements.diagramCollapseAll.addEventListener("click", () => {
    if (!state.plan) return;
    collapseAllDiagramClusters();
    renderDiagram();
  });

  elements.diagramExpandAll.addEventListener("click", () => {
    if (!state.plan) return;
    state.collapsedDiagramClusterIds.clear();
    renderDiagram();
  });

  elements.filters.search.addEventListener("input", (event) => {
    state.filters.search = event.target.value.trim().toLowerCase();
    render();
  });

  for (const [key, element] of Object.entries(elements.filters)) {
    if (key === "search") continue;
    element.addEventListener("change", (event) => {
      if (key === "view") {
        state.view = event.target.value;
      } else {
        if (key === "groupBy" && state.filters.groupBy !== event.target.value) {
          state.collapsedGroupIds = new Set();
        }
        state.filters[key] = event.target.value;
      }
      render();
    });
  }
}

function renderColumnPicker() {
  elements.columnToggleList.innerHTML = COLUMN_CONFIG.map((column) => `
    <label class="column-toggle">
      <input type="checkbox" data-column-toggle="${column.key}" ${state.visibleColumns[column.key] ? "checked" : ""} />
      <span>${column.label}</span>
    </label>
  `).join("");

  elements.columnToggleList.querySelectorAll("input[data-column-toggle]").forEach((input) => {
    input.addEventListener("change", (event) => {
      const key = event.target.dataset.columnToggle;
      const currentlyVisible = visibleColumnKeys();
      if (currentlyVisible.length === 1 && !event.target.checked) {
        event.target.checked = true;
        return;
      }

      state.visibleColumns[key] = event.target.checked;
      applyColumnWidths();
      if (state.view === "table") renderRows();
    });
  });
}

function bindColumnResizers() {
  const headers = elements.table.querySelectorAll("th[data-column-key]");

  headers.forEach((header) => {
    const key = header.dataset.columnKey;
    const handle = header.querySelector(".column-resizer");
    if (!handle || !key) return;

    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const startX = event.clientX;
      const startWidth = state.columnWidths[key];

      document.body.classList.add("is-resizing");
      handle.setPointerCapture(event.pointerId);

      const onMove = (moveEvent) => {
        const delta = moveEvent.clientX - startX;
        const nextWidth = Math.max(columnByKey(key).minWidth, startWidth + delta);
        state.columnWidths[key] = nextWidth;
        applyColumnWidths();
      };

      const stopResize = () => {
        document.body.classList.remove("is-resizing");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", stopResize);
        handle.removeEventListener("pointercancel", stopResize);
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", stopResize);
      handle.addEventListener("pointercancel", stopResize);
    });
  });
}

function applyColumnWidths() {
  const columns = Array.from(elements.colgroup.querySelectorAll("col"));
  const visibleKeys = visibleColumnKeys();
  const hiddenKeys = COLUMN_CONFIG.map((column) => column.key).filter((key) => !visibleKeys.includes(key));
  const wrapWidth = elements.table.parentElement.clientWidth || elements.table.clientWidth || 1;
  const minTotal = visibleKeys.reduce((total, key) => total + state.columnWidths[key], 0);
  const extraWidth = Math.max(0, wrapWidth - minTotal);
  const widthBoost = visibleKeys.length > 0 ? extraWidth / visibleKeys.length : 0;

  columns.forEach((column, index) => {
    const key = COLUMN_CONFIG[index].key;
    if (visibleKeys.includes(key)) {
      column.classList.remove("is-hidden");
      column.style.width = `${Math.max(columnByKey(key).minWidth, state.columnWidths[key] + widthBoost)}px`;
    } else {
      column.classList.add("is-hidden");
      column.style.width = "0px";
    }
  });

  const headerCells = Array.from(elements.table.querySelectorAll("thead th[data-column-key]"));
  headerCells.forEach((header) => {
    header.classList.toggle("is-hidden", hiddenKeys.includes(header.dataset.columnKey));
  });
}

function loadPlan(jsonText, filename) {
  if (!jsonText.trim()) {
    setError("Paste or upload plan JSON before parsing.");
    return;
  }

  try {
    const plan = parseAndNormalizePlan(jsonText, {
      filename,
      providerSchema: state.providerSchema,
      schemaFilename: state.providerSchemaFilename,
      policyConfig: state.policyConfig,
      policyFilename: state.policyConfigFilename,
    });
    clearError();
    state.plan = plan;
    state.reconcileSelectionsByResourceId = {};
    state.resolvedFieldsByResourceId = {};
    state.reviewedResourceAddresses = new Set();
    state.groupDecisions = {};
    state.groupNotes = {};
    state.collapsedGroupIds = new Set();
    state.restoredReviewState = false;
    state.selectedResourceId = null;
    state.selectedDiagramNodeId = plan.graph.nodes[0]?.id || null;
    state.adviceByResourceId = buildChangeAdvice(plan, state.sourceFiles);
    restoreReviewState(plan);
    elements.status.textContent = `Loaded ${plan.summary.totalResources} resource changes from ${filename}.`;
    elements.exportStatus.textContent = "Review export is ready for this plan.";
    render();
  } catch (error) {
    setError(error.message);
  }
}

function loadSchema(jsonText, filename) {
  if (!jsonText.trim()) {
    setError("Upload provider schema JSON before parsing.");
    return;
  }

  try {
    state.providerSchema = parseProviderSchema(jsonText);
    state.providerSchemaFilename = filename;
    clearError();
    elements.schemaStatus.textContent = `Loaded provider schema from ${filename}.`;
    if (elements.jsonInput.value.trim()) {
      loadPlan(elements.jsonInput.value, state.plan?.metadata.filename || "pasted-plan.json");
    } else {
      render();
    }
  } catch (error) {
    setError(error.message);
  }
}

function loadPolicyConfig(text, filename) {
  if (!text.trim()) {
    setError("Upload a policy config before parsing.");
    return;
  }

  try {
    state.policyConfig = parsePolicyConfig(text, filename);
    state.policyConfigFilename = filename;
    clearError();
    const ruleCount = state.policyConfig.rules.length;
    elements.policyStatus.textContent = `Loaded policy config from ${filename} with ${ruleCount} rule${ruleCount === 1 ? "" : "s"}.`;
    if (elements.jsonInput.value.trim()) {
      loadPlan(elements.jsonInput.value, state.plan?.metadata.filename || "pasted-plan.json");
    } else {
      render();
    }
  } catch (error) {
    setError(error.message);
  }
}

function render() {
  renderSummary();
  renderFilters();
  renderExportPreview();
  renderView();
}

function renderExportPreview() {
  if (!state.plan) {
    elements.exportPreview.className = "export-preview empty-state";
    elements.exportPreview.textContent = "Load a plan to preview what the export will include.";
    return;
  }

  const groups = getAllGroups();
  const approvedGroups = groups.filter((group) => state.groupDecisions[group.id] === "approved").length;
  const skippedGroups = groups.filter((group) => state.groupDecisions[group.id] === "skipped").length;
  const unreviewedGroups = groups.filter((group) => !state.groupDecisions[group.id]).length;
  const blocked = state.plan.summary.decisionCounts.blocked;
  const manual = state.plan.summary.decisionCounts["manual-review"];

  elements.exportPreview.className = "export-preview";
  elements.exportPreview.innerHTML = `
    <div class="export-preview-grid">
      <article class="export-preview-card">
        <strong>Markdown</strong>
        <p class="mini">Gate summary, top risks, blocked changes, manual-review changes, and module-input traces.</p>
      </article>
      <article class="export-preview-card">
        <strong>JSON</strong>
        <p class="mini">Normalized summary, per-resource review data, and guided-review group state.</p>
      </article>
    </div>
    <div class="badge-row export-badges">
      ${renderBadge("high", `${blocked} blocked`)}
      ${renderBadge("warn", `${manual} manual review`)}
      ${state.reviewMode ? renderBadge("neutral", `${approvedGroups} approved groups`) : ""}
      ${state.reviewMode ? renderBadge("warn", `${skippedGroups} skipped groups`) : ""}
      ${state.reviewMode ? renderBadge("neutral", `${unreviewedGroups} unreviewed groups`) : ""}
    </div>
  `;
}

function renderSummary() {
  if (!state.plan) {
    elements.summarySubtitle.textContent = "Load a plan to populate review metrics.";
    elements.summaryCards.className = "summary-grid empty-state";
    elements.summaryCards.textContent = "Summary metrics appear here after import.";
    return;
  }

  const { summary, metadata } = state.plan;
  elements.summarySubtitle.textContent = [
    metadata.filename || "Loaded plan",
    metadata.terraformVersion ? `Terraform ${metadata.terraformVersion}` : null,
    metadata.workspace ? `Workspace ${metadata.workspace}` : null,
    metadata.schemaFilename ? `Schema ${metadata.schemaFilename}` : null,
    metadata.policyFilename ? `Policy ${metadata.policyFilename}` : null,
  ]
    .filter(Boolean)
    .join(" • ");

  const cards = [
    ["Resources", summary.totalResources],
    ["Blocked", summary.decisionCounts.blocked],
    ["Manual Review", summary.decisionCounts["manual-review"]],
    ["Auto Apply", summary.decisionCounts["auto-apply"]],
    ["Creates", summary.actionCounts.create],
    ["Updates", summary.actionCounts.update],
    ["Deletes", summary.actionCounts.delete],
    ["Replacements", summary.replacements],
    ["High Risk", summary.highRisk],
    ["Cost Signals", summary.estimatedCostChanges],
    ["Policy Issues", summary.policyIssues],
    ["Keep UI Changes", summary.reconcileCandidates],
    ["Drift Likely", summary.driftLikely],
    ["Foundational", summary.foundationalResources],
    ["Modules", summary.modulesAffected],
  ];

  elements.summaryCards.className = "summary-grid";
  elements.summaryCards.innerHTML = cards
    .map(
      ([label, value]) => `
        <article class="summary-card">
          <strong>${value}</strong>
          <span>${label}</span>
        </article>
      `
    )
    .join("");
}

function renderFilters() {
  const resources = state.plan?.resources || [];
  setSelectOptions(elements.filters.action, ["all", "create", "update", "delete", "replace"], state.filters.action);
  setSelectOptions(elements.filters.reconcile, ["candidate", "all", "drift-likely", "review-needed", "config-driven", "unknown"], state.filters.reconcile);
  setSelectOptions(elements.filters.module, ["all", ...unique(resources.map((resource) => resource.module))], state.filters.module);
  setSelectOptions(elements.filters.provider, ["all", ...unique(resources.map((resource) => resource.provider))], state.filters.provider);
  setSelectOptions(elements.filters.label, ["all", ...unique(resources.flatMap((resource) => resource.labels))], state.filters.label);
  setSelectOptions(elements.filters.decision, ["all", "blocked", "manual-review", "auto-apply", "skipped"], state.filters.decision);
  setSelectOptions(elements.filters.groupBy, ["none", "module", "resourceType", "provider"], state.filters.groupBy);
  elements.filters.view.value = state.view;
  elements.filters.diagramFocus.value = state.filters.diagramFocus;
}

function renderView() {
  renderReviewMode();
  renderRestoreNotice();
  const isDiagram = state.view === "diagram";
  elements.tablePanel.hidden = isDiagram;
  elements.diagramPanel.hidden = !isDiagram;

  if (isDiagram) {
    renderDiagram();
  } else {
    renderRows();
  }
}

function renderRestoreNotice() {
  elements.reviewRestoreNote.hidden = !state.restoredReviewState;
  elements.reviewRestoreNote.textContent = state.restoredReviewState
    ? "Restored saved review state for this plan."
    : "";
}

function renderReviewMode() {
  const groups = getVisibleGroups();
  const decidedGroups = groups.filter((group) => state.groupDecisions[group.id]).length;
  const progress = groups.length > 0 ? Math.round((decidedGroups / groups.length) * 100) : 0;

  elements.reviewModeToggle.setAttribute("aria-pressed", String(state.reviewMode));
  elements.reviewModeToggle.textContent = state.reviewMode ? "Exit Review Mode" : "Review Mode";
  elements.reviewProgress.hidden = !state.reviewMode || state.view !== "table";
  elements.exportSummary.hidden = !state.reviewMode;

  if (!state.reviewMode || state.view !== "table") return;

  elements.reviewProgressText.textContent = `${decidedGroups} / ${groups.length} groups reviewed`;
  elements.reviewProgressBar.style.width = `${progress}%`;
  elements.nextUnreviewed.disabled = groups.every((group) => state.groupDecisions[group.id]);
}

function renderRows() {
  const resources = getVisibleResources();
  const visibleKeys = visibleColumnKeys();
  const reviewedCount = resources.filter((resource) => isReviewed(resource.id)).length;

  if (!state.plan) {
    elements.tableSubtitle.textContent = "No resources loaded.";
    elements.rows.innerHTML = `<tr><td colspan="${visibleKeys.length}" class="table-empty">Load a plan to inspect resource changes.</td></tr>`;
    return;
  }

  elements.tableSubtitle.textContent = `${resources.length} of ${state.plan.resources.length} resources shown • ${reviewedCount} reviewed.`;

  if (resources.length === 0) {
    elements.rows.innerHTML = `<tr><td colspan="${visibleKeys.length}" class="table-empty">No resources match the current filters.</td></tr>`;
    return;
  }

  const groups = getVisibleGroups(resources);
  elements.rows.innerHTML = state.filters.groupBy === "none"
    ? renderResourceRows(resources, visibleKeys)
    : groups.map((group) => renderGroupSection(group, visibleKeys)).join("");

  elements.rows.querySelectorAll("tr[data-resource-id]").forEach((row) => {
    row.addEventListener("click", () => {
      if (isReviewed(row.dataset.resourceId)) return;
      state.selectedResourceId = state.selectedResourceId === row.dataset.resourceId ? null : row.dataset.resourceId;
      renderRows();
    });
  });

  elements.rows.querySelectorAll("input[data-review-toggle]").forEach((input) => {
    input.addEventListener("click", (event) => {
      event.stopPropagation();
    });

    input.addEventListener("change", (event) => {
      const resourceId = event.target.dataset.reviewToggle;
      if (!resourceId) return;
      setReviewed(resourceId, event.target.checked);
      renderRows();
    });
  });

  elements.rows.querySelectorAll("button[data-group-toggle]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleGroupCollapse(button.dataset.groupToggle);
      renderRows();
    });
  });

  elements.rows.querySelectorAll("button[data-group-decision]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const { groupDecision, groupId } = button.dataset;
      if (!groupId || !groupDecision) return;
      state.groupDecisions = applyGroupDecision(state.groupDecisions, groupId, groupDecision);
      saveReviewState();
      render();
    });
  });

  elements.rows.querySelectorAll("textarea[data-group-note]").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("input", (event) => {
      const { groupId } = event.target.dataset;
      if (!groupId) return;
      const nextValue = event.target.value.trim();
      if (nextValue) {
        state.groupNotes[groupId] = nextValue;
      } else {
        delete state.groupNotes[groupId];
      }
      saveReviewState();
    });
  });

  elements.rows.querySelectorAll("input[data-reconcile-field]").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("change", (event) => {
      const { resourceId, reconcileField } = event.target.dataset;
      if (!resourceId || !reconcileField) return;
      const currentSelection = new Set(state.reconcileSelectionsByResourceId[resourceId] || []);
      const currentResolved = new Set(state.resolvedFieldsByResourceId[resourceId] || []);

      if (event.target.checked) {
        currentSelection.add(reconcileField);
      } else {
        currentSelection.delete(reconcileField);
        currentResolved.delete(reconcileField);
      }

      state.reconcileSelectionsByResourceId[resourceId] = Array.from(currentSelection).sort();
      state.resolvedFieldsByResourceId[resourceId] = Array.from(currentResolved).sort();
      renderRows();
    });
  });

  elements.rows.querySelectorAll("input[data-resolved-field]").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("change", (event) => {
      const { resourceId, resolvedField } = event.target.dataset;
      if (!resourceId || !resolvedField) return;
      const currentSelection = new Set(state.reconcileSelectionsByResourceId[resourceId] || []);
      const currentResolved = new Set(state.resolvedFieldsByResourceId[resourceId] || []);

      if (event.target.checked) {
        currentSelection.add(resolvedField);
        currentResolved.add(resolvedField);
      } else {
        currentResolved.delete(resolvedField);
      }

      state.reconcileSelectionsByResourceId[resourceId] = Array.from(currentSelection).sort();
      state.resolvedFieldsByResourceId[resourceId] = Array.from(currentResolved).sort();
      renderRows();
    });
  });

  elements.rows.querySelectorAll("button[data-copy-reconciliation]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      const { resourceId, copyKind } = event.currentTarget.dataset;
      if (!resourceId || !copyKind) return;
      const copied = await copyReconciliationText(resourceId, copyKind);
      if (copied) {
        elements.exportStatus.textContent = copyKind === "preview"
          ? "Copied reconciliation preview to the clipboard."
          : "Copied Terraform suggestion to the clipboard.";
      }
    });
  });
}

function renderResourceRows(resources, visibleKeys) {
  return resources.map((resource) => {
    if (isReviewed(resource.id)) {
      return `
        <tr data-resource-id="${resource.id}" class="reviewed-row">
          <td colspan="${visibleKeys.length}" class="reviewed-cell">
            <label class="review-toggle" aria-label="Mark ${escapeHtml(resource.address)} as not reviewed">
              <input type="checkbox" data-review-toggle="${resource.id}" checked />
              <span class="review-toggle-mark"></span>
            </label>
            <div class="reviewed-summary">
              <code>${escapeHtml(resource.address)}</code>
              <div class="badge-row">
                ${renderBadge(resource.action, resource.action)}
                ${renderDecisionBadge(resource.reviewDecision.decision)}
                ${renderReviewStateBadge(resource)}
              </div>
              <span class="mini review-summary">${escapeHtml(renderReviewSummary(resource))}</span>
            </div>
          </td>
        </tr>
      `;
    }

    const summaryRow = `
      <tr data-resource-id="${resource.id}" class="${resource.id === state.selectedResourceId ? "selected" : ""} risk-${resource.risk.level}">
        <td class="address-cell ${cellHidden("address")}">
          <label class="review-toggle" aria-label="Mark ${escapeHtml(resource.address)} as reviewed">
            <input type="checkbox" data-review-toggle="${resource.id}" ${isReviewed(resource.id) ? "checked" : ""} />
            <span class="review-toggle-mark"></span>
          </label>
          <code>${escapeHtml(resource.address)}</code>
          <span class="mini">${escapeHtml(resource.resourceType)}</span>
        </td>
        <td class="${cellHidden("action")}">${renderBadge(resource.action, resource.action)}</td>
        <td class="${cellHidden("module")}">${escapeHtml(resource.module)}</td>
        <td class="${cellHidden("provider")}">${escapeHtml(resource.provider)}</td>
        <td class="${cellHidden("changes")}">
          <div>${resource.changedFieldCount} field${resource.changedFieldCount === 1 ? "" : "s"}</div>
          <span class="mini">${escapeHtml(resource.changedFields.slice(0, 2).join(", ") || "Structural change")}</span>
          <span class="mini review-summary">${escapeHtml(renderReviewSummary(resource))}</span>
        </td>
        <td class="${cellHidden("risk")}">
          ${renderBadge(resource.risk.level, `${resource.risk.level} risk`)}
          ${renderDecisionBadge(resource.reviewDecision.decision)}
          ${renderReviewStateBadge(resource)}
          <div class="mini">Score ${resource.risk.score} • Blast radius ${resource.risk.blastRadius}</div>
          <div class="mini">${escapeHtml(resource.changeDriver.classification)} • cost ${escapeHtml(resource.costInsights.estimatedChange)}</div>
        </td>
        <td class="${cellHidden("labels")}"><div class="badge-row">${resource.labels.map((label) => renderBadge("neutral", label)).join("") || renderBadge("neutral", "none")}</div></td>
        <td class="${cellHidden("deps")}">
          <div>${resource.dependencies.upstream.length} upstream / ${resource.dependencies.downstream.length} downstream</div>
          <span class="mini">${resource.dependencies.incomplete ? "Incomplete dependency data" : "Derived from plan metadata"}</span>
        </td>
      </tr>
    `;

    if (resource.id !== state.selectedResourceId) return summaryRow;

    return `${summaryRow}
      <tr class="inline-detail-row">
        <td colspan="${visibleKeys.length}" class="inline-detail-cell">
          ${renderInlineDetail(resource)}
        </td>
      </tr>
    `;
  }).join("");
}

function renderGroupSection(group, visibleKeys) {
  const decision = state.groupDecisions[group.id];
  const collapsed = state.collapsedGroupIds.has(group.id);
  const riskSummary = [
    `${group.summary.risk.high} high`,
    `${group.summary.risk.medium} medium`,
    `${group.summary.risk.low} low`,
  ].join(" \u00b7 ");
  const actionSummary = Object.entries(group.summary.actions)
    .filter(([, count]) => count > 0)
    .map(([action, count]) => `${count} ${action}`)
    .join(" \u00b7 ");

  return `
    <tr class="group-row ${decision ? `group-${decision}` : ""}" data-group-row="${escapeHtml(group.id)}">
      <td colspan="${visibleKeys.length}" class="group-cell">
        <div class="group-head">
          <div class="group-meta">
            <button type="button" class="group-toggle" data-group-toggle="${escapeHtml(group.id)}" aria-expanded="${collapsed ? "false" : "true"}">
              ${collapsed ? "\u25b8" : "\u25be"}
            </button>
            <div>
              <strong>${escapeHtml(group.label)}</strong>
              <div class="mini">${group.summary.resourceCount} resource${group.summary.resourceCount === 1 ? "" : "s"} \u00b7 ${escapeHtml(riskSummary)} \u00b7 ${escapeHtml(actionSummary || "0 changes")}</div>
            </div>
          </div>
          <div class="badge-row">
            ${decision === "approved" ? renderBadge("low", "approved") : ""}
            ${decision === "skipped" ? renderBadge("warn", "skipped") : ""}
            ${state.reviewMode ? `
              <button type="button" class="secondary group-action ${decision === "approved" ? "is-active" : ""}" data-group-decision="approved" data-group-id="${escapeHtml(group.id)}">${decision === "approved" ? "Clear Approve" : "Approve"}</button>
              <button type="button" class="secondary group-action ${decision === "skipped" ? "is-active" : ""}" data-group-decision="skipped" data-group-id="${escapeHtml(group.id)}">${decision === "skipped" ? "Clear Skip" : "Skip"}</button>
            ` : ""}
          </div>
        </div>
        ${state.reviewMode && decision === "skipped" ? `
          <div class="group-note-wrap">
            <label class="textarea-wrap group-note-field">
              <span>Skip Note</span>
              <textarea rows="2" data-group-note="true" data-group-id="${escapeHtml(group.id)}" placeholder="Why is this group skipped?">${escapeHtml(state.groupNotes[group.id] || "")}</textarea>
            </label>
          </div>
        ` : ""}
      </td>
    </tr>
    ${collapsed ? "" : renderResourceRows(group.resources, visibleKeys)}
  `;
}

function renderDiagram() {
  if (!state.plan) {
    elements.diagramSubtitle.textContent = "Load a plan to visualize dependencies and blast radius.";
    elements.diagramCanvas.className = "diagram-canvas empty-state";
    elements.diagramCanvas.textContent = "Load a plan to generate the diagram.";
    elements.diagramInspector.className = "diagram-inspector detail-empty";
    elements.diagramInspector.textContent = "Select a cluster or resource node to inspect impact paths.";
    return;
  }

  const filteredResources = getVisibleResources();
  const filteredResourceIds = new Set(filteredResources.map((resource) => resource.id));
  const diagramData = buildVisibleDiagram(state.plan.graph, filteredResourceIds, state.filters.diagramFocus);

  elements.diagramSubtitle.textContent = `${diagramData.nodes.length} nodes across ${diagramData.clusters.length} clusters. Explicit dependencies only.`;
  elements.diagramCanvas.className = "diagram-canvas";

  if (diagramData.nodes.length === 0) {
    elements.diagramCanvas.innerHTML = "No nodes match the current filters.";
    elements.diagramInspector.className = "diagram-inspector detail-empty";
    elements.diagramInspector.textContent = "Relax the filters to inspect graph details.";
    return;
  }

  const selectedNode = diagramData.nodes.find((node) => node.id === state.selectedDiagramNodeId) || diagramData.nodes[0];
  state.selectedDiagramNodeId = selectedNode.id;
  const impactSet = collectImpactNodeIds(diagramData.edges, selectedNode.id);

  elements.diagramCanvas.innerHTML = `
    <div class="callout-list">
      ${renderDiagramCallouts(diagramData)}
    </div>
    <div class="diagram-grid">
      ${diagramData.clusters.map((cluster) => renderCluster(cluster, diagramData.nodes, impactSet, selectedNode.id)).join("")}
    </div>
  `;

  elements.diagramCanvas.querySelectorAll("[data-diagram-node-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedDiagramNodeId = button.dataset.diagramNodeId;
      renderDiagram();
    });
  });

  elements.diagramCanvas.querySelectorAll("[data-diagram-cluster-toggle]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleDiagramCluster(button.dataset.diagramClusterToggle);
      renderDiagram();
    });
  });

  renderDiagramInspector(selectedNode, diagramData.edges);
}

function renderDiagramCallouts(diagramData) {
  const highRisk = diagramData.nodes.filter((node) => node.risk === "high").length;
  const foundational = diagramData.nodes.filter((node) => node.downstreamCount > 0).length;
  const replacements = diagramData.nodes.filter((node) => node.replacement).length;
  const topCluster = diagramData.clusters.slice().sort((left, right) => right.size - left.size)[0];

  const cards = [
    ["High Risk Nodes", highRisk, "Use the high-risk focus to isolate likely blast-radius hotspots."],
    ["Foundational Nodes", foundational, "These resources have dependents and can ripple through the plan."],
    ["Replacements", replacements, "Replacement nodes are emphasized because they often carry delete/create risk."],
    ["Largest Cluster", topCluster ? topCluster.label : "n/a", "Clusters group resources by module and type to keep the graph readable."],
  ];

  return cards.map(([title, value, body]) => `
    <article class="callout-card">
      <strong>${escapeHtml(String(value))}</strong>
      <div>${escapeHtml(title)}</div>
      <p class="mini">${escapeHtml(body)}</p>
    </article>
  `).join("");
}

function renderCluster(cluster, nodes, impactSet, selectedNodeId) {
  const clusterNodes = nodes.filter((node) => cluster.nodeIds.includes(node.id));
  const clusterHighlighted = clusterNodes.some((node) => impactSet.has(node.id));
  const collapsed = state.collapsedDiagramClusterIds.has(cluster.id);

  return `
    <section class="diagram-cluster ${clusterHighlighted ? "is-highlighted" : ""} ${collapsed ? "is-collapsed" : ""}">
      <div class="diagram-cluster-head">
        <div class="diagram-cluster-title">
          <strong>${escapeHtml(cluster.label)}</strong>
          <span class="provider-badge ${escapeHtml(cluster.provider)}">${escapeHtml(cluster.provider)}</span>
          <span class="diagram-cluster-meta">${cluster.size} resource${cluster.size === 1 ? "" : "s"} • ${cluster.highRiskCount} high risk • ${cluster.replacementCount} replacements</span>
        </div>
        <button type="button" class="diagram-cluster-toggle" data-diagram-cluster-toggle="${escapeHtml(cluster.id)}" aria-expanded="${collapsed ? "false" : "true"}">
          ${collapsed ? "Expand" : "Collapse"}
        </button>
      </div>
      <div class="diagram-node-list">
        ${clusterNodes.map((node) => `
          <button type="button" class="diagram-node ${impactSet.has(node.id) ? "is-highlighted" : ""}" data-diagram-node-id="${escapeHtml(node.id)}">
            <div class="diagram-node-top">
              <div class="diagram-node-address">
                <code>${escapeHtml(node.fullLabel)}</code>
                <span class="mini">${escapeHtml(node.resourceType)}</span>
              </div>
              <div class="badge-row">
                ${renderBadge(node.action, node.action)}
                ${renderBadge(node.risk, `${node.risk} risk`)}
                ${node.id === selectedNodeId ? renderBadge("neutral", "selected") : ""}
              </div>
            </div>
            <div class="diagram-node-paths">
              <span class="diagram-path">↑ ${node.upstreamCount} upstream</span>
              <span class="diagram-path">↓ ${node.downstreamCount} downstream</span>
              ${node.incomplete ? `<span class="diagram-path">missing context</span>` : ""}
            </div>
          </button>
        `).join("")}
      </div>
    </section>
  `;
}

function renderDiagramInspector(selectedNode, edges) {
  const resource = state.plan.resources.find((item) => item.id === selectedNode.resourceId);
  const impacted = edges.filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id);
  const connectedIds = new Set(impacted.flatMap((edge) => [edge.source, edge.target]));
  connectedIds.delete(selectedNode.id);
  const connectedResources = state.plan.resources.filter((item) => connectedIds.has(item.id));

  elements.diagramInspector.className = "diagram-inspector";
  elements.diagramInspector.innerHTML = `
    <div class="detail-card">
      <h4>Selected Node</h4>
      <p><code>${escapeHtml(selectedNode.fullLabel)}</code></p>
      <div class="badge-row">
        ${renderBadge(selectedNode.action, selectedNode.action)}
        ${renderBadge(selectedNode.risk, `${selectedNode.risk} risk`)}
        ${renderBadge("neutral", selectedNode.provider)}
      </div>
      <p class="mini">Impact slice: ${selectedNode.upstreamCount} upstream, ${selectedNode.downstreamCount} downstream.</p>
    </div>
    ${resource ? renderInlineDetail(resource) : ""}
    <section class="detail-card">
      <h4>Impact Paths</h4>
      <ul class="field-list">
        ${impacted.map((edge) => `<li><code>${escapeHtml(edge.source)}</code> → <code>${escapeHtml(edge.target)}</code> <span class="mini">${escapeHtml(edge.type)}</span></li>`).join("") || "<li>No explicit dependency edges in current filter scope.</li>"}
      </ul>
    </section>
    <section class="detail-card">
      <h4>Connected Resources</h4>
      <ul class="field-list">
        ${connectedResources.map((item) => `<li><code>${escapeHtml(item.address)}</code> <span class="mini">${escapeHtml(item.action)} • ${escapeHtml(item.risk.level)} risk</span></li>`).join("") || "<li>No connected resources in the current scope.</li>"}
      </ul>
    </section>
  `;
}

function renderInlineDetail(resource) {
  const before = JSON.stringify(resource.beforeExcerpt, null, 2);
  const after = JSON.stringify(resource.afterExcerpt, null, 2);
  const raw = JSON.stringify(resource.raw, null, 2);
  const advice = state.adviceByResourceId[resource.id];
  const selectedFields = getSelectedReconcileFields(resource);
  const resolvedFields = getResolvedFields(resource);
  const reconciliation = buildReconciliationAdvice(resource, state.sourceFiles, selectedFields);
  const resolvedCount = selectedFields.filter((field) => resolvedFields.includes(field)).length;
  const copyBadgeKind = reconciliation.copy.status === "ready"
    ? "create"
    : reconciliation.copy.status === "pending"
      ? "neutral"
      : "warn";

  return `
    <div class="inline-detail-shell">
      <div class="detail-grid">
      <div class="detail-stack">
        <section class="detail-card">
          <h4>Overview</h4>
          <dl class="kv">
            <dt>Address</dt>
            <dd><code>${escapeHtml(resource.address)}</code></dd>
            <dt>Action</dt>
            <dd>${renderBadge(resource.action, resource.action)} ${resource.replacement ? renderBadge("warn", "replacement risk") : ""}</dd>
            <dt>Module</dt>
            <dd>${escapeHtml(resource.module)}</dd>
            <dt>Provider</dt>
            <dd>${escapeHtml(resource.provider)}</dd>
            <dt>Labels</dt>
            <dd><div class="badge-row">${resource.labels.map((label) => renderBadge("neutral", label)).join("") || renderBadge("neutral", "none")}</div></dd>
            <dt>Risk</dt>
            <dd>${renderBadge(resource.risk.level, `${resource.risk.level} risk`)} ${renderDecisionBadge(resource.reviewDecision.decision)} <span class="mini">score ${resource.risk.score}, blast radius ${resource.risk.blastRadius}</span></dd>
          </dl>
        </section>

        <section class="detail-card">
          <h4>Review Decision</h4>
          <ul class="field-list">
            <li>${renderDecisionBadge(resource.reviewDecision.decision)}</li>
            <li>${escapeHtml(resource.reviewDecision.reason)}</li>
          </ul>
        </section>

        <section class="detail-card">
          <h4>Operational Context</h4>
          <dl class="kv">
            <dt>Owner</dt>
            <dd>${escapeHtml(resource.operationalContext.owner || "Unknown")}</dd>
            <dt>Team</dt>
            <dd>${escapeHtml(resource.operationalContext.team || "Unknown")}</dd>
            <dt>Runbook</dt>
            <dd>${resource.operationalContext.runbook ? `<a class="doc-link" href="${escapeHtml(resource.operationalContext.runbook)}" target="_blank" rel="noreferrer">Open Runbook</a>` : "Not provided"}</dd>
            <dt>Rollback</dt>
            <dd>${escapeHtml(resource.operationalContext.rollbackNotes || "Not provided")}</dd>
            <dt>Impact Tags</dt>
            <dd><div class="badge-row">${resource.operationalContext.serviceImpactTags.map((tag) => renderBadge("neutral", tag)).join("") || renderBadge("neutral", "none")}</div></dd>
          </dl>
        </section>

        <section class="detail-card">
          <h4>Risk Analysis</h4>
          <ul class="field-list">
            ${resource.risk.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("") || "<li>No elevated risk signals detected.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Cost and Capacity</h4>
          <ul class="field-list">
            <li>Estimated cost impact: <strong>${escapeHtml(resource.costInsights.estimatedChange)}</strong></li>
            ${resource.costInsights.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("") || "<li>No obvious cost signals detected.</li>"}
            ${resource.capacityInsights.changes.map((change) => `<li><code>${escapeHtml(change.field)}</code> ${escapeHtml(change.direction)} ${escapeHtml(String(change.beforeValue))} → ${escapeHtml(String(change.afterValue))}</li>`).join("")}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Policy Checks</h4>
          <ul class="field-list">
            ${resource.policyChecks.map((check) => `<li>${renderBadge(check.severity === "info" ? "neutral" : check.severity === "high" ? "high" : "warn", check.severity)} ${check.source ? renderBadge("neutral", check.source) : ""} ${escapeHtml(check.message)}</li>`).join("")}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Change Driver</h4>
          <ul class="field-list">
            <li>${renderBadge("neutral", resource.changeDriver.classification)}</li>
            <li>${escapeHtml(resource.changeDriver.reason)}</li>
          </ul>
        </section>

        <section class="detail-card">
          <h4>Changed Fields</h4>
          <ul class="field-list">
            ${resource.fieldMetadata.map((field) => `<li><code>${escapeHtml(field.field)}</code> ${field.forcesReplacement ? renderBadge("warn", "forces replacement") : ""} ${field.sensitive ? renderBadge("warn", "sensitive") : ""} ${field.computed ? renderBadge("neutral", "computed") : ""}<div class="mini">${escapeHtml(field.description)}</div></li>`).join("") || "<li>No field diff available.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Drift Reconciliation</h4>
          <p class="mini">Select fields that should be accepted into Terraform code after an out-of-band UI change.</p>
          ${resource.reconciliation?.reasons?.length ? `<ul class="field-list">${resource.reconciliation.reasons.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}
          <div class="badge-row">
            ${renderBadge("neutral", reconciliation.mode)}
            ${renderBadge("neutral", `${reconciliation.strategy.target} target`)}
            ${reconciliation.safeToApply ? renderBadge("create", "safe v1 patch") : renderBadge("warn", "review patch")}
            ${renderBadge(copyBadgeKind, reconciliation.copy.label)}
            ${resolvedCount > 0 ? renderBadge("create", `${resolvedCount} resolved`) : renderBadge("neutral", "0 resolved")}
          </div>
          <ul class="field-list">
            ${reconciliation.guidance.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
          </ul>
          <p class="mini">Checked fields are included in reconciliation. Use the resolved toggle when you have reviewed or handled that field.</p>
          <div class="reconcile-field-list">
            ${resource.fieldMetadata.map((field) => `
              <div class="reconcile-field ${resolvedFields.includes(field.field) ? "is-resolved" : ""}">
                <label class="reconcile-toggle">
                  <input
                    type="checkbox"
                    data-resource-id="${escapeHtml(resource.id)}"
                    data-reconcile-field="${escapeHtml(field.field)}"
                    ${selectedFields.includes(field.field) ? "checked" : ""}
                    ${!isSelectableReconcileField(field.field) ? "disabled" : ""}
                  />
                  <span>Select</span>
                </label>
                <div class="reconcile-field-copy">
                  <span><code>${escapeHtml(field.field)}</code></span>
                  <span class="mini">${escapeHtml(renderReconcileFieldHint(field.field))}</span>
                </div>
                <label class="reconcile-toggle resolve">
                  <input
                    type="checkbox"
                    data-resource-id="${escapeHtml(resource.id)}"
                    data-resolved-field="${escapeHtml(field.field)}"
                    ${resolvedFields.includes(field.field) ? "checked" : ""}
                    ${!selectedFields.includes(field.field) ? "disabled" : ""}
                  />
                  <span>Resolved</span>
                </label>
              </div>
            `).join("") || `<p class="mini">No field diff available.</p>`}
          </div>
        </section>

        <section class="detail-card">
          <h4>Nested Drift Details</h4>
          <ul class="field-list">
            ${reconciliation.nestedChanges.map((change) => `<li><code>${escapeHtml(change.path)}</code><div class="mini">${escapeHtml(renderValuePreview(change.before))} → ${escapeHtml(renderValuePreview(change.after))}</div></li>`).join("") || "<li>No expanded nested drift details for the current selection.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Dependency Context</h4>
          <p class="mini">${resource.dependencies.incomplete ? "Some dependencies are referenced in the plan but missing from resource_changes." : "Dependency links are derived from addresses present in the plan."}</p>
          <div class="detail-grid">
            <div>
              <h4>Upstream</h4>
              <ul class="dep-list">
                ${resource.dependencies.upstream.map((value) => `<li><code>${escapeHtml(value)}</code></li>`).join("") || "<li>None</li>"}
              </ul>
            </div>
            <div>
              <h4>Downstream</h4>
              <ul class="dep-list">
                ${resource.dependencies.downstream.map((value) => `<li><code>${escapeHtml(value)}</code></li>`).join("") || "<li>None</li>"}
              </ul>
            </div>
          </div>
          ${resource.dependencies.missing.length ? `<p class="mini">Missing references: ${resource.dependencies.missing.map((value) => `<code>${escapeHtml(value)}</code>`).join(", ")}</p>` : ""}
        </section>

        <section class="detail-card">
          <h4>Why It Exists</h4>
          <ul class="field-list">
            ${advice?.whyItExists?.map((item) => `<li>${escapeHtml(item)}</li>`).join("") || "<li>No explanation available.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Module Input Trace</h4>
          <p class="mini">${escapeHtml(advice?.moduleInputTrace?.summary || "Load Terraform source files to trace module input drivers.")}</p>
          <ul class="field-list">
            ${advice?.moduleInputTrace?.traces?.map((trace) => `
              <li>
                <code>${escapeHtml(trace.inputName)}</code> drove <code>${escapeHtml(trace.resourceField)}</code>
                ${trace.resolvedValue !== null ? `<span class="mini">current value ${escapeHtml(formatValue(trace.resolvedValue))}</span>` : ""}
                ${trace.expression ? `<div class="mini">module call: ${escapeHtml(trace.expression)}</div>` : ""}
                ${trace.moduleCallFile ? `<div class="mini">call site ${escapeHtml(trace.moduleCallFile)}:${trace.moduleCallLine}</div>` : ""}
                <div class="mini">resource site ${escapeHtml(trace.resourceFile)}:${trace.resourceLine} • ${escapeHtml(trace.confidence)} confidence</div>
              </li>
            `).join("") || "<li>No module-input trace available for this resource.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Collateral Preview</h4>
          <ul class="field-list">
            ${advice?.collateral?.map((item) => `<li><code>${escapeHtml(item.address)}</code> <span class="mini">${escapeHtml(item.reason)} • ${escapeHtml(item.severity)} risk</span></li>`).join("") || "<li>No direct collateral detected from explicit dependencies.</li>"}
          </ul>
        </section>
      </div>

      <div class="detail-stack">
        <section class="detail-card">
          <h4>Documentation</h4>
          <div class="link-list">
            ${resource.docs.resourceDocsUrl ? `<a class="doc-link" href="${escapeHtml(resource.docs.resourceDocsUrl)}" target="_blank" rel="noreferrer">Resource Docs</a>` : ""}
            ${resource.docs.providerDocsUrl ? `<a class="doc-link" href="${escapeHtml(resource.docs.providerDocsUrl)}" target="_blank" rel="noreferrer">Provider Docs</a>` : ""}
            ${!resource.docs.resourceDocsUrl && !resource.docs.providerDocsUrl ? `<span class="mini">No built-in docs link for this provider.</span>` : ""}
          </div>
        </section>

        <section class="detail-card">
          <h4>Before Excerpt</h4>
          <pre class="json-block">${escapeHtml(before)}</pre>
        </section>
        <section class="detail-card">
          <h4>After Excerpt</h4>
          <pre class="json-block">${escapeHtml(after)}</pre>
        </section>
        <section class="detail-card">
          <h4>Raw Resource Change</h4>
          <pre class="json-block">${escapeHtml(raw)}</pre>
        </section>

        <section class="detail-card">
          <h4>Removal Suggestions</h4>
          <ul class="field-list">
            ${advice?.suggestions?.map((item) => `<li>${escapeHtml(item)}</li>`).join("") || "<li>Load Terraform source files to get source-backed removal guidance.</li>"}
          </ul>
        </section>

        <section class="detail-card">
          <h4>Draft Patch</h4>
          ${advice?.draftPatch ? `<p class="mini">Suggested file: <code>${escapeHtml(advice.draftPatch.filename)}</code></p><pre class="json-block draft-patch">${escapeHtml(advice.draftPatch.patch)}</pre>` : `<p class="mini">No draft patch yet. Upload Terraform source files to enable source-backed patch suggestions.</p>`}
        </section>

        <section class="detail-card">
          <h4>Copy-Ready Suggestion</h4>
          <p class="mini">Use this when Terraform is trying to reverse an out-of-band UI change and you want that live change reflected in code.</p>
          <div class="badge-row">
            ${renderBadge(copyBadgeKind, reconciliation.copy.label)}
            ${renderBadge("neutral", reconciliation.copy.format)}
            ${renderBadge("neutral", `${reconciliation.destination.confidence} confidence`)}
          </div>
          <dl class="kv reconcile-kv">
            <dt>Target file</dt>
            <dd>${reconciliation.destination.filename ? `<code>${escapeHtml(reconciliation.destination.filename)}</code>` : "Not located"}</dd>
            <dt>Target block</dt>
            <dd>${reconciliation.destination.blockLabel ? `<code>${escapeHtml(reconciliation.destination.blockLabel)}</code>` : "Unknown"}</dd>
            <dt>Line</dt>
            <dd>${reconciliation.destination.line || "Unknown"}</dd>
            <dt>Why this target</dt>
            <dd>${escapeHtml(reconciliation.copy.reason)}</dd>
          </dl>
          ${reconciliation.copy.blockers.length ? `
            <div class="reconcile-blockers">
              <strong>Why this is not fully automatic</strong>
              <ul class="field-list">
                ${reconciliation.copy.blockers.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
              </ul>
            </div>
          ` : ""}
          <div class="copy-actions">
            <button
              type="button"
              class="secondary"
              data-copy-reconciliation="true"
              data-resource-id="${escapeHtml(resource.id)}"
              data-copy-kind="suggestion"
              ${!reconciliation.copy.text ? "disabled" : ""}
            >Copy Suggestion</button>
            <button
              type="button"
              class="secondary"
              data-copy-reconciliation="true"
              data-resource-id="${escapeHtml(resource.id)}"
              data-copy-kind="preview"
              ${!reconciliation.patch.preview ? "disabled" : ""}
            >Copy Preview</button>
          </div>
          <pre class="json-block draft-patch">${escapeHtml(reconciliation.copy.text || reconciliation.patch.snippet || reconciliation.patch.preview)}</pre>
        </section>

        <section class="detail-card">
          <h4>Reconciliation Patch Preview</h4>
          <p class="mini">Context view showing how the selected Terraform block would look after applying the generated attributes.</p>
          <pre class="json-block draft-patch">${escapeHtml(reconciliation.patch.preview)}</pre>
        </section>

        <section class="detail-card">
          <h4>Likely Module Inputs</h4>
          <ul class="field-list">
            ${reconciliation.candidateInputs.map((item) => `<li><code>${escapeHtml(item.name)}</code><div class="mini">${escapeHtml(item.reason)}</div></li>`).join("") || "<li>No likely module inputs detected from the uploaded module call.</li>"}
          </ul>
        </section>
      </div>
    </div>
    </div>
  `;
}

function buildVisibleDiagram(graph, filteredResourceIds, focus) {
  let nodes = graph.nodes.filter((node) => filteredResourceIds.has(node.resourceId));

  if (focus === "high-risk") {
    nodes = nodes.filter((node) => node.risk === "high");
  } else if (focus === "replacements") {
    nodes = nodes.filter((node) => node.replacement);
  } else if (focus === "foundational") {
    nodes = nodes.filter((node) => node.downstreamCount > 0);
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const clusters = graph.clusters
    .map((cluster) => ({
      ...cluster,
      nodeIds: cluster.nodeIds.filter((nodeId) => nodeIds.has(nodeId)),
    }))
    .filter((cluster) => cluster.nodeIds.length > 0)
    .sort((left, right) => right.size - left.size || left.label.localeCompare(right.label));
  const edges = graph.edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  return { nodes, edges, clusters };
}

function collapseAllDiagramClusters() {
  const resources = getVisibleResources();
  const filteredResourceIds = new Set(resources.map((resource) => resource.id));
  const diagramData = buildVisibleDiagram(state.plan.graph, filteredResourceIds, state.filters.diagramFocus);
  state.collapsedDiagramClusterIds = new Set(diagramData.clusters.map((cluster) => cluster.id));
}

function collectImpactNodeIds(edges, selectedNodeId) {
  const impact = new Set([selectedNodeId]);
  for (const edge of edges) {
    if (edge.source === selectedNodeId || edge.target === selectedNodeId) {
      impact.add(edge.source);
      impact.add(edge.target);
    }
  }
  return impact;
}

function getVisibleResources() {
  const resources = state.plan?.resources || [];
  const filtered = resources.filter((resource) => {
    if (state.filters.action !== "all" && resource.action !== state.filters.action) return false;
    if (state.filters.reconcile === "candidate") {
      if (!resource.reconciliation?.candidate) return false;
    } else if (state.filters.reconcile !== "all" && resource.changeDriver.classification !== state.filters.reconcile) {
      return false;
    }
    if (state.filters.module !== "all" && resource.module !== state.filters.module) return false;
    if (state.filters.provider !== "all" && resource.provider !== state.filters.provider) return false;
    if (state.filters.label !== "all" && !resource.labels.includes(state.filters.label)) return false;
    if (state.filters.decision === "skipped") {
      if (!isSkipped(resource)) return false;
    } else if (state.filters.decision !== "all" && resource.reviewDecision.decision !== state.filters.decision) {
      return false;
    }
    if (state.filters.search) {
      const haystack = [
        resource.address,
        resource.module,
        resource.provider,
        resource.resourceType,
        ...resource.labels,
        ...resource.changedFields,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(state.filters.search)) return false;
    }
    return true;
  });

  return filtered.sort((left, right) => compareResources(left, right, state.filters.sort));
}

function compareResources(left, right, sortMode) {
  if (sortMode === "decision") {
    return compareDecision(left.reviewDecision.decision, right.reviewDecision.decision)
      || right.risk.score - left.risk.score
      || left.address.localeCompare(right.address);
  }
  if (sortMode === "address") return left.address.localeCompare(right.address);
  if (sortMode === "module") return left.module.localeCompare(right.module);
  if (sortMode === "provider") return left.provider.localeCompare(right.provider);
  if (sortMode === "action") return left.action.localeCompare(right.action);
  if (sortMode === "changes") return right.changedFieldCount - left.changedFieldCount;
  return right.risk.score - left.risk.score || left.address.localeCompare(right.address);
}

function visibleColumnKeys() {
  return COLUMN_CONFIG.filter((column) => state.visibleColumns[column.key]).map((column) => column.key);
}

function toggleDiagramCluster(clusterId) {
  if (!clusterId) return;
  if (state.collapsedDiagramClusterIds.has(clusterId)) {
    state.collapsedDiagramClusterIds.delete(clusterId);
    return;
  }
  state.collapsedDiagramClusterIds.add(clusterId);
}

function isReviewed(resourceId) {
  const resource = state.plan?.resources?.find((item) => item.id === resourceId);
  if (!resource) return false;
  const effectiveReviewed = getEffectiveReviewedResourceIds(
    Array.from(state.reviewedResourceAddresses),
    getAllGroups(),
    state.groupDecisions
  );
  return effectiveReviewed.has(resource.address);
}

function setReviewed(resourceId, reviewed) {
  const resource = state.plan?.resources?.find((item) => item.id === resourceId);
  if (!resource) return;
  if (reviewed) {
    state.reviewedResourceAddresses.add(resource.address);
    if (state.selectedResourceId === resourceId) state.selectedResourceId = null;
    saveReviewState();
    return;
  }

  state.reviewedResourceAddresses.delete(resource.address);
  saveReviewState();
}

function columnByKey(key) {
  return COLUMN_CONFIG.find((column) => column.key === key);
}

function cellHidden(key) {
  return state.visibleColumns[key] ? "" : "is-hidden";
}

function setSelectOptions(select, values, currentValue) {
  const uniqueValues = unique(values);
  select.innerHTML = uniqueValues
    .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(labelForSelectValue(value))}</option>`)
    .join("");
  select.value = uniqueValues.includes(currentValue) ? currentValue : "all";
}

function labelForSelectValue(value) {
  if (value === "all") return "All";
  if (value === "candidate") return "Keep UI changes only";
  if (value === "none") return "None";
  if (value === "resourceType") return "Resource Type";
  if (value === "groupBy") return "Group by";
  return value;
}

function unique(values) {
  return Array.from(new Set(values.filter(Boolean))).sort((left, right) => left.localeCompare(right));
}

function isTerraformSourceFile(file) {
  return /\.(tf|tfvars|hcl)$/i.test(file.name);
}

function inferRootFolder(files) {
  const firstPath = files[0]?.webkitRelativePath;
  if (!firstPath || !firstPath.includes("/")) return "selected folder";
  return firstPath.split("/")[0];
}

function renderBadge(kind, label) {
  return `<span class="badge ${kind}">${escapeHtml(label)}</span>`;
}

function renderReviewStateBadge(resource) {
  if (isSkipped(resource)) return renderBadge("warn", "skipped");
  if (isReviewed(resource.id)) return renderBadge("low", "reviewed");
  return renderBadge("neutral", "pending");
}

function renderReviewSummary(resource) {
  const selected = getSelectedReconcileFields(resource).length;
  const resolved = getResolvedFields(resource).length;
  const reconciliation = buildReconciliationAdvice(resource, state.sourceFiles, getSelectedReconcileFields(resource));
  return `${selected} selected • ${resolved} resolved • ${reconciliation.copy.label}`;
}

function getSelectedReconcileFields(resource) {
  if (!state.reconcileSelectionsByResourceId[resource.id]) {
    state.reconcileSelectionsByResourceId[resource.id] = resource.fieldMetadata
      .map((field) => field.field)
      .filter((field) => isSelectableReconcileField(field))
      .slice(0, 3);
  }

  return state.reconcileSelectionsByResourceId[resource.id];
}

function getResolvedFields(resource) {
  if (!state.resolvedFieldsByResourceId[resource.id]) {
    state.resolvedFieldsByResourceId[resource.id] = [];
  }

  return state.resolvedFieldsByResourceId[resource.id];
}

function isSelectableReconcileField(field) {
  return /^[A-Za-z0-9_]+$/.test(field);
}

function renderReconcileFieldHint(field) {
  return isSelectableReconcileField(field)
    ? "Supported by the v1 root-attribute patcher."
    : "Nested or collection field. Manual review required.";
}

function renderValuePreview(value) {
  if (value === undefined) return "(unset)";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return JSON.stringify(value);
}

async function copyReconciliationText(resourceId, copyKind) {
  const resource = state.plan?.resources?.find((item) => item.id === resourceId);
  if (!resource) return false;
  const selectedFields = getSelectedReconcileFields(resource);
  const reconciliation = buildReconciliationAdvice(resource, state.sourceFiles, selectedFields);
  const text = copyKind === "preview"
    ? reconciliation.patch.preview
    : reconciliation.copy.text || reconciliation.patch.snippet || "";

  if (!text) return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) {
    // Fallback below when clipboard access is denied.
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "absolute";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  document.body.removeChild(textarea);
  return copied;
}

function getVisibleGroups(resources = getVisibleResources()) {
  if (state.filters.groupBy === "none") return [];
  return groupResources(resources, state.filters.groupBy);
}

function isSkipped(resource) {
  const groups = getAllGroups();
  const group = groups.find((item) => item.resources.some((candidate) => candidate.id === resource.id));
  if (!group) return false;
  return state.groupDecisions[group.id] === "skipped" && !state.reviewedResourceAddresses.has(resource.address);
}

function toggleGroupCollapse(groupId) {
  if (!groupId) return;
  if (state.collapsedGroupIds.has(groupId)) {
    state.collapsedGroupIds.delete(groupId);
    return;
  }
  state.collapsedGroupIds.add(groupId);
}

function focusNextUnreviewedGroup() {
  const groups = getVisibleGroups();
  const next = groups.find((group) => !state.groupDecisions[group.id]);
  if (!next) return;
  state.collapsedGroupIds.delete(next.id);
  renderRows();
  const node = elements.rows.querySelector(`[data-group-row="${CSS.escape(next.id)}"]`);
  node?.scrollIntoView({ block: "start", behavior: "smooth" });
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  elements.themeToggle.textContent = state.theme === "dark" ? "Light Mode" : "Dark Mode";
  elements.themeToggle.setAttribute("aria-pressed", String(state.theme === "dark"));
}

function readStoredTheme() {
  try {
    return localStorage.getItem("viewtfplan-theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function storeTheme(theme) {
  try {
    localStorage.setItem("viewtfplan-theme", theme);
  } catch {
    // Theme persistence is optional; ignore storage failures.
  }
}

function renderDecisionBadge(decision) {
  const kind = decision === "blocked" ? "high" : decision === "manual-review" ? "warn" : "low";
  const label = decision === "manual-review" ? "manual review" : decision.replace("-", " ");
  return renderBadge(kind, label);
}

function compareDecision(left, right) {
  const order = { blocked: 0, "manual-review": 1, "auto-apply": 2 };
  return (order[left] ?? 99) - (order[right] ?? 99);
}

function buildJsonExport(plan) {
  const blocked = plan.resources.filter((resource) => resource.reviewDecision.decision === "blocked").map(exportResourceReview);
  const manualReview = plan.resources.filter((resource) => resource.reviewDecision.decision === "manual-review").map(exportResourceReview);
  const autoApply = plan.resources.filter((resource) => resource.reviewDecision.decision === "auto-apply").map(exportResourceReview);
  const topRisks = plan.resources
    .slice()
    .sort((left, right) => right.risk.score - left.risk.score || left.address.localeCompare(right.address))
    .slice(0, 10)
    .map(exportResourceReview);
  const groupedReview = buildGuidedReviewJson(
    plan,
    getAllGroups(),
    state.groupDecisions,
    state.groupNotes,
    state.filters.groupBy
  );

  return {
    metadata: plan.metadata,
    summary: plan.summary,
    review: {
      blocked,
      manualReview,
      autoApply,
      topRisks,
    },
    guidedReview: {
      reviewMode: state.reviewMode,
      restoredFromStorage: state.restoredReviewState,
      ...groupedReview,
    },
  };
}

function exportResourceReview(resource) {
  const advice = state.adviceByResourceId[resource.id] || {};
  return {
    address: resource.address,
    action: resource.action,
    decision: resource.reviewDecision.decision,
    decisionReason: resource.reviewDecision.reason,
    riskLevel: resource.risk.level,
    riskScore: resource.risk.score,
    blastRadius: resource.risk.blastRadius,
    labels: resource.labels,
    changedFields: resource.changedFields,
    estimatedCostChange: resource.costInsights.estimatedChange,
    changeDriver: resource.changeDriver.classification,
    moduleInputTrace: advice.moduleInputTrace || null,
    policyChecks: resource.policyChecks,
    operationalContext: resource.operationalContext,
  };
}

function buildMarkdownExport(plan) {
  const blocked = plan.resources.filter((resource) => resource.reviewDecision.decision === "blocked");
  const manual = plan.resources.filter((resource) => resource.reviewDecision.decision === "manual-review");
  const topRisks = plan.resources
    .slice()
    .sort((left, right) => right.risk.score - left.risk.score || left.address.localeCompare(right.address))
    .slice(0, 10);
  const traced = plan.resources
    .map((resource) => ({
      resource,
      trace: state.adviceByResourceId[resource.id]?.moduleInputTrace,
    }))
    .filter(({ trace }) => trace?.traces?.length > 0);

  return [
    "# Terraform plan review summary",
    "",
    `- Plan: ${plan.metadata.filename || "unknown"}`,
    `- Terraform: ${plan.metadata.terraformVersion || "unknown"}`,
    `- Workspace: ${plan.metadata.workspace || "unknown"}`,
    `- Resources: ${plan.summary.totalResources}`,
    `- Blocked: ${plan.summary.decisionCounts.blocked}`,
    `- Manual review: ${plan.summary.decisionCounts["manual-review"]}`,
    `- Auto apply: ${plan.summary.decisionCounts["auto-apply"]}`,
    `- Replacements: ${plan.summary.replacements}`,
    `- High risk: ${plan.summary.highRisk}`,
    `- Policy issues: ${plan.summary.policyIssues}`,
    "",
    "## Gate recommendation",
    "",
    blocked.length > 0
      ? `Do not auto-apply. ${blocked.length} resource change${blocked.length === 1 ? "" : "s"} are classified as blocked.`
      : manual.length > 0
        ? `Manual approval required. ${manual.length} resource change${manual.length === 1 ? "" : "s"} need reviewer sign-off.`
        : "Eligible for auto-apply based on current heuristics.",
    "",
    "## Top risks",
    "",
    ...topRisks.map((resource) => `- ${resource.address}: ${resource.action}, ${resource.risk.level} risk, ${resource.reviewDecision.decision}, blast radius ${resource.risk.blastRadius}`),
    "",
    "## Blocked changes",
    "",
    ...(blocked.length > 0 ? blocked.map((resource) => `- ${resource.address}: ${resource.reviewDecision.reason}`) : ["- None"]),
    "",
    "## Manual review changes",
    "",
    ...(manual.length > 0 ? manual.map((resource) => `- ${resource.address}: ${resource.reviewDecision.reason}`) : ["- None"]),
    "",
    "## Module input traces",
    "",
    ...(traced.length > 0
      ? traced.map(({ resource, trace }) =>
        `- ${resource.address}: ${trace.traces.map((item) => `${item.inputName} -> ${item.resourceField}`).join(", ")}`
      )
      : ["- None"]),
    "",
  ].join("\n");
}

function restoreReviewState(plan) {
  const key = buildReviewStorageKey(plan);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const snapshot = JSON.parse(raw);
    if (!reviewSnapshotMatchesPlan(snapshot, plan)) return;
    state.reviewedResourceAddresses = new Set(snapshot.reviewedResourceAddresses || []);
    state.groupDecisions = snapshot.groupDecisions || {};
    state.groupNotes = snapshot.groupNotes || {};
    state.restoredReviewState = true;
  } catch {
    state.reviewedResourceAddresses = new Set();
    state.groupDecisions = {};
    state.groupNotes = {};
    state.restoredReviewState = false;
  }
}

function saveReviewState() {
  if (!state.plan) return;
  const key = buildReviewStorageKey(state.plan);
  const snapshot = createReviewSnapshot(
    state.plan,
    Array.from(state.reviewedResourceAddresses),
    state.groupDecisions,
    state.groupNotes
  );
  try {
    localStorage.setItem(key, JSON.stringify(snapshot));
  } catch {
    // Review persistence is optional; ignore storage failures.
  }
}

function getAllGroups() {
  if (!state.plan || state.filters.groupBy === "none") return [];
  return groupResources(state.plan.resources, state.filters.groupBy);
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to manual copy fallback.
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.inset = "20px";
  textarea.style.width = "min(720px, calc(100vw - 40px))";
  textarea.style.height = "320px";
  textarea.style.zIndex = "999";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  return false;
}

function baseExportFilename() {
  const source = state.plan?.metadata.filename || "plan-review";
  return source.replace(/\.json$/i, "").replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "plan-review";
}

function downloadFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function setError(message) {
  elements.errorMessage.hidden = false;
  elements.errorMessage.textContent = message;
  elements.status.textContent = "Unable to load plan.";
}

function clearError() {
  elements.errorMessage.hidden = true;
  elements.errorMessage.textContent = "";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatValue(value) {
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}
