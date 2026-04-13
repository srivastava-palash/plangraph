function inferModuleChain(address) {
  const parts = address.split(".");
  const modules = [];
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index] === "module" && parts[index + 1]) {
      modules.push(parts[index + 1]);
      index += 1;
    }
  }
  return modules;
}

function extractBlocks(content) {
  const lines = content.split("\n");
  const blocks = [];
  const stack = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const resourceMatch = trimmed.match(/^resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/);
    const moduleMatch = trimmed.match(/^module\s+"([^"]+)"\s*\{/);

    if (resourceMatch) {
      stack.push({
        kind: "resource",
        resourceType: resourceMatch[1],
        name: resourceMatch[2],
        startLine: index + 1,
        braceDepth: 1,
      });
      continue;
    }

    if (moduleMatch) {
      stack.push({
        kind: "module",
        name: moduleMatch[1],
        startLine: index + 1,
        braceDepth: 1,
      });
      continue;
    }

    if (stack.length === 0) continue;

    const openBraces = (line.match(/\{/g) || []).length;
    const closeBraces = (line.match(/\}/g) || []).length;
    stack[stack.length - 1].braceDepth += openBraces - closeBraces;

    if (stack[stack.length - 1].braceDepth <= 0) {
      const completed = stack.pop();
      blocks.push({
        ...completed,
        endLine: index + 1,
        snippet: lines.slice(completed.startLine - 1, index + 1).join("\n"),
      });
    }
  }

  return blocks;
}

function parseTerraformSources(sources) {
  return sources.map((source) => ({
    filename: source.filename,
    content: source.content,
    blocks: extractBlocks(source.content),
  }));
}

export function buildSourceIndex(sourceFiles = []) {
  return parseTerraformSources(sourceFiles);
}

export function findSourceMatch(resource, parsedSources) {
  const moduleChain = inferModuleChain(resource.address);
  const resourceName = resource.address.split(".").pop();

  for (const source of parsedSources) {
    const resourceBlock = source.blocks.find((block) =>
      block.kind === "resource" &&
      block.resourceType === resource.resourceType &&
      block.name === resourceName
    );

    if (resourceBlock) {
      return { filename: source.filename, resourceBlock, moduleBlock: null };
    }
  }

  if (moduleChain.length > 0) {
    const targetModule = moduleChain[0];
    for (const source of parsedSources) {
      const moduleBlock = source.blocks.find((block) => block.kind === "module" && block.name === targetModule);
      if (moduleBlock) {
        return { filename: source.filename, resourceBlock: null, moduleBlock };
      }
    }
  }

  return null;
}

export function buildReconciliationAdvice(resource, sourceFiles = [], selectedFields = []) {
  const parsedSources = Array.isArray(sourceFiles) && sourceFiles[0]?.blocks ? sourceFiles : buildSourceIndex(sourceFiles);
  const selection = dedupe(selectedFields.filter((field) => fieldMatchesChange(field, resource.changedFields)));
  const sourceMatch = findSourceMatch(resource, parsedSources);
  const nestedChanges = expandNestedChanges(resource, selection);
  const candidateInputs = inferCandidateInputs(resource, sourceMatch, nestedChanges);
  const strategy = inferStrategy(resource, sourceMatch, nestedChanges, candidateInputs);
  const guidance = buildGuidance(resource, sourceMatch, selection, strategy, candidateInputs);
  const patch = buildPatch(resource, sourceMatch, selection, parsedSources, nestedChanges, candidateInputs, strategy);

  return {
    mode: resource.changeDriver.classification === "drift-likely" ? "drift-likely" : "review-needed",
    selectedFields: selection,
    safeToApply: patch.safe,
    guidance,
    patch,
    strategy,
    nestedChanges,
    candidateInputs,
    destination: buildDestination(sourceMatch, strategy),
    copy: buildCopyRecommendation(resource, sourceMatch, selection, patch, strategy, nestedChanges, candidateInputs),
  };
}

function buildDestination(sourceMatch, strategy) {
  if (sourceMatch?.resourceBlock) {
    return {
      filename: sourceMatch.filename,
      line: sourceMatch.resourceBlock.startLine,
      blockLabel: `${sourceMatch.resourceBlock.resourceType}.${sourceMatch.resourceBlock.name}`,
      target: "resource-block",
      confidence: "high",
    };
  }

  if (sourceMatch?.moduleBlock) {
    return {
      filename: sourceMatch.filename,
      line: sourceMatch.moduleBlock.startLine,
      blockLabel: `module.${sourceMatch.moduleBlock.name}`,
      target: strategy.target,
      confidence: strategy.confidence,
    };
  }

  return {
    filename: null,
    line: null,
    blockLabel: null,
    target: strategy.target,
    confidence: strategy.confidence,
  };
}

function inferStrategy(resource, sourceMatch, nestedChanges, candidateInputs) {
  const nestedOnly = nestedChanges.length > 0 && nestedChanges.every((item) => !isSimpleRootField(item.path));

  if (sourceMatch?.resourceBlock && nestedChanges.every((item) => isSimpleRootField(item.rootField))) {
    return {
      target: "resource-block",
      confidence: "high",
      summary: "Direct resource block edit is likely possible.",
    };
  }

  if (sourceMatch?.moduleBlock) {
    return {
      target: "module-call",
      confidence: candidateInputs.length > 0 ? "medium" : "low",
      summary: nestedOnly
        ? "Resource is module-managed and the drift is block-shaped. Edit module inputs or the module internals."
        : "Resource is module-managed. Start by checking module inputs before editing internals.",
    };
  }

  return {
    target: "unknown",
    confidence: "low",
    summary: "The app cannot confidently locate the declaring code path from uploaded sources.",
  };
}

function buildGuidance(resource, sourceMatch, selection, strategy, candidateInputs) {
  const guidance = [];

  if (resource.changeDriver.classification === "drift-likely") {
    guidance.push("Plan shape looks drift-like, so accepting UI changes into code is a reasonable reconciliation path.");
  } else {
    guidance.push("Plan shape is ambiguous or config-driven, so treat generated edits as review-only suggestions.");
  }

  if (selection.length === 0) {
    guidance.push("Select one or more changed fields to generate a reconciliation preview.");
  } else {
    guidance.push(`Selected ${selection.length} field${selection.length === 1 ? "" : "s"} for reconciliation.`);
  }

  guidance.push(strategy.summary);

  if (sourceMatch?.resourceBlock) {
    guidance.push(`Matching resource block found in ${sourceMatch.filename}:${sourceMatch.resourceBlock.startLine}.`);
  } else if (sourceMatch?.moduleBlock) {
    guidance.push(`Nearest module call found in ${sourceMatch.filename}:${sourceMatch.moduleBlock.startLine}.`);
  } else {
    guidance.push("No matching Terraform block found in uploaded sources.");
  }

  if (candidateInputs.length > 0) {
    guidance.push(`Found ${candidateInputs.length} likely module input${candidateInputs.length === 1 ? "" : "s"} to inspect first.`);
  }

  return guidance;
}

function buildPatch(resource, sourceMatch, selectedFields, parsedSources, nestedChanges, candidateInputs, strategy) {
  if (selectedFields.length === 0) {
    return {
      safe: false,
      filename: null,
      line: null,
      reason: "No fields selected.",
      snippet: "# Select fields to generate Terraform code.",
      preview: "# Select fields to reconcile before generating a patch.",
      blockers: ["Select at least one changed field."],
      appliedFields: [],
      skippedFields: [],
    };
  }

  if (sourceMatch?.resourceBlock) {
    return buildDirectPatch(resource, sourceMatch, selectedFields, parsedSources);
  }

  return buildReviewPatch(resource, sourceMatch, nestedChanges, candidateInputs, strategy);
}

function buildDirectPatch(resource, sourceMatch, selectedFields, parsedSources) {
  const source = parsedSources.find((item) => item.filename === sourceMatch.filename);
  if (!source) {
    return {
      safe: false,
      filename: sourceMatch.filename,
      line: sourceMatch.resourceBlock.startLine,
      reason: "Matched file content is unavailable.",
      snippet: "# Unable to generate Terraform code because the source file was not loaded.",
      preview: "# Unable to generate a direct patch because the source file was not loaded.",
      blockers: ["Matched file content is unavailable."],
      appliedFields: [],
      skippedFields: selectedFields,
    };
  }

  const block = sourceMatch.resourceBlock;
  const lines = source.content.split("\n");
  const blockLines = lines.slice(block.startLine - 1, block.endLine);
  const blockIndent = inferBlockIndent(blockLines[0] || "");
  const replacements = [];
  const appliedFields = [];

  for (const field of selectedFields) {
    if (!isSimpleRootField(field)) {
      replacements.push({
        field,
        status: "skipped",
        reason: "Only simple top-level attributes are supported in v1.",
      });
      continue;
    }

    const afterValue = getValueAtPath(resource.raw.change?.after, field);
    const rendered = `${field} = ${formatHclValue(afterValue, 1)}`;
    const fieldResult = replaceOrInsertField(blockLines, field, rendered, `${blockIndent}  `);
    replacements.push(fieldResult);
    if (fieldResult.status === "updated" || fieldResult.status === "inserted") {
      appliedFields.push(field);
    }
  }

  const preview = [
    `# Reconciliation patch for ${resource.address}`,
    `# File: ${source.filename}`,
    ...replacements.map((item) => `# ${item.field}: ${item.status}${item.reason ? ` (${item.reason})` : ""}`),
    blockLines.join("\n"),
  ].join("\n");
  const snippet = buildAttributeSnippet(resource, appliedFields);

  return {
    safe: appliedFields.length > 0 && replacements.every((item) => item.status !== "skipped"),
    filename: source.filename,
    line: block.startLine,
    reason: replacements.every((item) => item.status !== "skipped") ? null : "Some selected fields need manual review.",
    selectedFields,
    appliedFields,
    skippedFields: replacements.filter((item) => item.status === "skipped").map((item) => item.field),
    blockers: replacements.filter((item) => item.status === "skipped").map((item) => `${item.field}: ${item.reason}`),
    snippet,
    preview,
  };
}

function buildReviewPatch(resource, sourceMatch, nestedChanges, candidateInputs, strategy) {
  const location = sourceMatch?.filename
    ? `# Suggested review file: ${sourceMatch.filename}${sourceMatch.moduleBlock ? `:${sourceMatch.moduleBlock.startLine}` : ""}`
    : "# Suggested review file: not found in uploaded sources";

  const preview = [
    `# Reconciliation review for ${resource.address}`,
    location,
    `# Strategy: ${strategy.target} (${strategy.confidence} confidence)`,
    sourceMatch?.moduleBlock ? `# Module call: ${sourceMatch.moduleBlock.name}` : "# Module call: not identified",
    candidateInputs.length > 0 ? "# Likely module inputs to inspect:" : "# Likely module inputs to inspect: none detected",
    ...candidateInputs.map((item) => `# - ${item.name} (${item.reason})`),
    "# Nested changes Terraform detected:",
    ...(nestedChanges.length > 0
      ? nestedChanges.map((change) => `# - ${change.path}: ${formatPreviewValue(change.before)} -> ${formatPreviewValue(change.after)}`)
      : ["# - No expanded nested diff available from current selection."]),
    "# Next step: update the module input or module-internal resource so Terraform matches the UI-made state.",
  ].join("\n");

  return {
    safe: false,
    filename: sourceMatch?.filename || null,
    line: sourceMatch?.moduleBlock?.startLine || null,
    reason: sourceMatch?.moduleBlock
      ? "Resource is module-managed or nested-block drift needs manual reconciliation."
      : "Matching root resource block was not found.",
    blockers: buildReviewBlockers(sourceMatch, nestedChanges, strategy),
    appliedFields: [],
    skippedFields: nestedChanges.map((change) => change.rootField),
    snippet: [
      `# Copy-ready Terraform could not be generated for ${resource.address}.`,
      "# This change is nested or module-managed.",
      "# Use the review notes below to update the module input or module internals.",
    ].join("\n"),
    preview,
  };
}

function buildAttributeSnippet(resource, fields) {
  if (fields.length === 0) {
    return "# No simple Terraform attributes could be generated from the current selection.";
  }

  return [
    `# Paste these attributes into ${resource.address}`,
    ...fields.map((field) => `${field} = ${formatHclValue(getValueAtPath(resource.raw.change?.after, field), 0)}`),
  ].join("\n");
}

function buildCopyRecommendation(resource, sourceMatch, selection, patch, strategy, nestedChanges, candidateInputs) {
  if (selection.length === 0) {
    return {
      status: "pending",
      label: "select fields",
      text: "",
      format: "none",
      reason: "Select one or more fields to generate copy-ready Terraform.",
      blockers: ["No fields selected."],
    };
  }

  if (patch.safe && patch.snippet) {
    return {
      status: "ready",
      label: "copy ready",
      text: patch.snippet,
      format: "attributes",
      reason: `Paste into ${sourceMatch.filename}:${sourceMatch.resourceBlock.startLine} under ${sourceMatch.resourceBlock.resourceType}.${sourceMatch.resourceBlock.name}.`,
      blockers: patch.blockers || [],
    };
  }

  if (sourceMatch?.moduleBlock || strategy.target === "module-call") {
    return {
      status: "review",
      label: "review module input",
      text: patch.preview,
      format: "review-notes",
      reason: candidateInputs.length > 0
        ? `Likely update a module input in ${sourceMatch.filename}:${sourceMatch.moduleBlock.startLine}.`
        : "This resource is module-managed and needs manual review.",
      blockers: patch.blockers?.length ? patch.blockers : buildReviewBlockers(sourceMatch, nestedChanges, strategy),
    };
  }

  return {
    status: "manual",
    label: "manual only",
    text: patch.preview || patch.snippet,
    format: "review-notes",
    reason: patch.reason || "The app could not safely generate copy-ready Terraform for this selection.",
    blockers: patch.blockers?.length ? patch.blockers : buildReviewBlockers(sourceMatch, nestedChanges, strategy),
  };
}

function buildReviewBlockers(sourceMatch, nestedChanges, strategy) {
  const blockers = [];

  if (!sourceMatch?.resourceBlock && !sourceMatch?.moduleBlock) {
    blockers.push("No matching Terraform block was found in uploaded sources.");
  }

  if (sourceMatch?.moduleBlock || strategy.target === "module-call") {
    blockers.push("Resource is module-managed, so the correct edit may belong in a module input instead of a resource block.");
  }

  if (nestedChanges.some((item) => !isSimpleRootField(item.path))) {
    blockers.push("Selected changes include nested or collection fields, which the v1 patcher does not rewrite safely.");
  }

  return dedupe(blockers);
}

function expandNestedChanges(resource, selectedFields) {
  const changes = [];
  const before = resource.raw.change?.before;
  const after = resource.raw.change?.after;

  for (const field of selectedFields) {
    walkDetailedDiff(getValueAtPath(before, field), getValueAtPath(after, field), field, changes, field);
  }

  return changes.slice(0, 48);
}

function walkDetailedDiff(before, after, path, acc, rootField) {
  if (acc.length >= 48) return;

  if (isPrimitive(before) || isPrimitive(after)) {
    if ((before === undefined || before === null || after === undefined || after === null) && (isPlainObject(before) || isPlainObject(after))) {
      const left = isPlainObject(before) ? before : {};
      const right = isPlainObject(after) ? after : {};
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

      for (const key of keys) {
        walkDetailedDiff(left[key], right[key], path ? `${path}.${key}` : key, acc, rootField);
        if (acc.length >= 48) return;
      }
      return;
    }

    if (!Object.is(before, after)) {
      acc.push({ path, rootField, before, after });
    }
    return;
  }

  if (Array.isArray(before) || Array.isArray(after)) {
    const left = Array.isArray(before) ? before : [];
    const right = Array.isArray(after) ? after : [];
    const maxLength = Math.max(left.length, right.length);

    for (let index = 0; index < maxLength; index += 1) {
      const leftValue = left[index];
      const rightValue = right[index];
      const nextPath = `${path}[${index}]`;

      if ((leftValue === undefined || rightValue === undefined) && (isPlainObject(leftValue) || isPlainObject(rightValue))) {
        walkDetailedDiff(leftValue || {}, rightValue || {}, nextPath, acc, rootField);
      } else {
        walkDetailedDiff(leftValue, rightValue, nextPath, acc, rootField);
      }
      if (acc.length >= 48) return;
    }
    return;
  }

  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const key of keys) {
    walkDetailedDiff(before?.[key], after?.[key], path ? `${path}.${key}` : key, acc, rootField);
    if (acc.length >= 48) return;
  }
}

function inferCandidateInputs(resource, sourceMatch, nestedChanges) {
  if (!sourceMatch?.moduleBlock) return [];

  const snippet = sourceMatch.moduleBlock.snippet;
  const moduleName = sourceMatch.moduleBlock.name.toLowerCase();
  const attrNames = extractAssignedAttributeNames(snippet);
  const tokens = new Set([
    ...nestedChanges.flatMap((change) => tokenizePath(change.path)),
    ...tokenizePath(resource.resourceType),
    ...tokenizePath(resource.address),
    moduleName,
  ]);

  return attrNames
    .map((name) => ({
      name,
      score: scoreCandidateInput(name, tokens),
      reason: explainCandidateInput(name, tokens),
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, 6);
}

function extractAssignedAttributeNames(snippet) {
  return dedupe(
    snippet
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[A-Za-z0-9_]+\s*=/.test(line))
      .map((line) => line.split("=")[0].trim())
      .filter((name) => name !== "source" && name !== "providers")
  );
}

function scoreCandidateInput(name, tokens) {
  const parts = tokenizePath(name);
  let score = 0;

  for (const part of parts) {
    if (tokens.has(part)) score += 3;
    if (part.includes("lb") && (tokens.has("load") || tokens.has("balancer"))) score += 3;
    if (part.includes("target") && tokens.has("target")) score += 2;
    if (part.includes("listener") && tokens.has("listener")) score += 2;
    if (part.includes("blue") && tokens.has("blue")) score += 2;
    if (part.includes("green") && tokens.has("green")) score += 2;
  }

  return score;
}

function explainCandidateInput(name, tokens) {
  const matched = tokenizePath(name).filter((part) => tokens.has(part));
  if (matched.length > 0) {
    return `name overlaps changed path tokens: ${matched.join(", ")}`;
  }
  if (name.includes("lb")) return "name suggests load balancer wiring";
  return "name is a weak heuristic match";
}

function replaceOrInsertField(blockLines, field, renderedLine, indent) {
  const matcher = new RegExp(`^\\s*${escapeRegex(field)}\\s*=`);
  for (let index = 1; index < blockLines.length - 1; index += 1) {
    if (!matcher.test(blockLines[index])) continue;
    if (lineUsesExpression(blockLines[index])) {
      return { field, status: "skipped", reason: "Existing assignment looks expression-based. Keep manual review." };
    }
    blockLines[index] = `${indent}${renderedLine}`;
    return { field, status: "updated", reason: null };
  }

  if (blockLines.length >= 1) {
    blockLines.splice(blockLines.length - 1, 0, `${indent}${renderedLine}`);
    return { field, status: "inserted", reason: null };
  }

  return { field, status: "skipped", reason: "Unexpected block shape." };
}

function inferBlockIndent(line) {
  const match = line.match(/^(\s*)/);
  return match ? match[1] : "";
}

function isSimpleRootField(field) {
  return /^[A-Za-z0-9_]+$/.test(field);
}

function getValueAtPath(value, path) {
  if (!path || path === "(root)") return value;
  return path
    .replaceAll(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean)
    .reduce((current, segment) => current?.[segment], value);
}

function formatHclValue(value, depth = 0) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const indent = "  ".repeat(depth);
    const childIndent = "  ".repeat(depth + 1);
    return `[\n${value.map((item) => `${childIndent}${formatHclValue(item, depth + 1)}`).join(",\n")}\n${indent}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const indent = "  ".repeat(depth);
    const childIndent = "  ".repeat(depth + 1);
    return `{\n${entries.map(([key, child]) => `${childIndent}${key} = ${formatHclValue(child, depth + 1)}`).join("\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

function formatPreviewValue(value) {
  if (value === undefined) return "(unset)";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return JSON.stringify(value);
}

function tokenizePath(value = "") {
  return value
    .toLowerCase()
    .replaceAll(/[\[\].-]/g, "_")
    .split("_")
    .filter(Boolean)
    .filter((part) => !["module", "aws", "resource"].includes(part));
}

function dedupe(values) {
  return Array.from(new Set(values));
}

function fieldMatchesChange(field, changedFields = []) {
  return changedFields.some((changedField) =>
    changedField === field ||
    changedField.startsWith(`${field}.`) ||
    changedField.startsWith(`${field}[`)
  );
}

function isPrimitive(value) {
  return value === null || value === undefined || typeof value !== "object";
}

function isPlainObject(value) {
  return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function lineUsesExpression(line) {
  const match = line.match(/=\s*(.+)\s*$/);
  if (!match) return false;
  const value = match[1].trim();
  if (/^(true|false|null|-?\d+(\.\d+)?|".*"|\[.*\]|\{.*\})$/.test(value)) return false;
  return /\b(var|local|module|data|path|each|count)\b|[?()]|merge\s*\(|format\s*\(|join\s*\(/.test(value);
}
