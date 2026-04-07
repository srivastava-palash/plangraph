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

function parseTerraformSources(sources) {
  return sources.map((source) => ({
    filename: source.filename,
    directory: dirname(source.filename),
    content: source.content,
    blocks: extractBlocks(source.content),
  }));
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
    const variableMatch = trimmed.match(/^variable\s+"([^"]+)"\s*\{/);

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

    if (variableMatch) {
      stack.push({
        kind: "variable",
        name: variableMatch[1],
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

export function buildChangeAdvice(plan, sourceFiles = []) {
  const parsedSources = parseTerraformSources(sourceFiles);
  const sourceIndex = buildSourceIndex(parsedSources);
  const adviceByResourceId = {};

  for (const resource of plan.resources) {
    adviceByResourceId[resource.id] = adviseResource(resource, plan.resources, parsedSources, sourceIndex, plan.metadata?.variableValues || {});
  }

  return adviceByResourceId;
}

function adviseResource(resource, allResources, parsedSources, sourceIndex, variableValues) {
  const dependents = allResources.filter((candidate) => candidate.dependencies.upstream.includes(resource.address));
  const dependencies = allResources.filter((candidate) => resource.dependencies.upstream.includes(candidate.address));
  const sourceMatch = findSourceMatch(resource, parsedSources);
  const moduleInputTrace = traceModuleInputs(resource, sourceIndex, variableValues);
  const rationale = [];

  if (sourceMatch?.resourceBlock) {
    rationale.push(`Terraform source likely declares this resource in ${sourceMatch.filename}:${sourceMatch.resourceBlock.startLine}.`);
  } else if (resource.module !== "root") {
    rationale.push(`Resource appears inside ${resource.module}, so the module call is likely causing it.`);
  } else {
    rationale.push("Resource appears directly in the root plan and likely comes from a root resource block.");
  }

  if (dependencies.length > 0) {
    rationale.push(`Plan shows it depends on ${dependencies.length} upstream resource${dependencies.length === 1 ? "" : "s"}.`);
  }

  if (resource.action === "create") {
    rationale.push("It is being introduced by the current configuration or enabled module path.");
  } else if (resource.action === "replace") {
    rationale.push("It still exists in config, but Terraform plans to replace it because one or more force-new fields changed.");
  } else if (resource.action === "update") {
    rationale.push("It already exists in config and fields under its declaration or module inputs have changed.");
  }

  if (moduleInputTrace.traces.length > 0) {
    const tracedNames = moduleInputTrace.traces.map((trace) => trace.inputName);
    rationale.push(`Module input tracing links this change to ${joinNaturalList(unique(tracedNames))}.`);
  } else if (resource.module !== "root" && moduleInputTrace.status !== "not-applicable") {
    rationale.push(moduleInputTrace.summary);
  }

  const collateral = [
    ...dependents.map((candidate) => ({
      address: candidate.address,
      reason: "Depends on the selected resource and may disappear or require edits if it is removed.",
      severity: candidate.risk.level,
    })),
    ...resource.dependencies.missing.map((address) => ({
      address,
      reason: "Referenced by the plan but missing from the loaded change set, so collateral is only partially known.",
      severity: "medium",
    })),
  ];

  const suggestions = buildRemovalSuggestions(resource, sourceMatch, dependents);
  const draftPatch = buildDraftPatch(resource, sourceMatch);

  return {
    whyItExists: rationale,
    moduleInputTrace,
    collateral,
    sourceMatch,
    suggestions,
    draftPatch,
  };
}

function findSourceMatch(resource, parsedSources) {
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

function buildSourceIndex(parsedSources) {
  const modulesByDirectory = new Map();
  const resourcesByDirectory = new Map();

  for (const source of parsedSources) {
    for (const block of source.blocks) {
      const enrichedBlock = {
        ...block,
        filename: source.filename,
        directory: source.directory,
        attributes: parseTopLevelAssignments(block.snippet, block.startLine),
      };

      if (block.kind === "module") {
        if (!modulesByDirectory.has(source.directory)) modulesByDirectory.set(source.directory, []);
        modulesByDirectory.get(source.directory).push(enrichedBlock);
      }

      if (block.kind === "resource") {
        enrichedBlock.attributeVariableRefs = extractAttributeVariableRefs(enrichedBlock.attributes);
        if (!resourcesByDirectory.has(source.directory)) resourcesByDirectory.set(source.directory, []);
        resourcesByDirectory.get(source.directory).push(enrichedBlock);
      }
    }
  }

  return { modulesByDirectory, resourcesByDirectory };
}

function traceModuleInputs(resource, sourceIndex, variableValues) {
  const moduleChain = inferModuleChain(resource.address);
  if (moduleChain.length === 0) {
    return {
      status: "not-applicable",
      summary: "Root resources do not have module input tracing.",
      traces: [],
    };
  }

  const resolution = resolveModuleResource(resource, moduleChain, sourceIndex);
  if (!resolution.resourceBlock) {
    return {
      status: "unresolved",
      summary: "Upload the local module source tree to trace which module inputs drove this resource.",
      traces: [],
    };
  }

  const traceCandidates = [];
  const changedTopLevelFields = unique(resource.changedFields.map((field) => field.split(".")[0]));

  for (const field of changedTopLevelFields) {
    const variableRefs = resolution.resourceBlock.attributeVariableRefs[field] || [];
    for (const inputName of variableRefs) {
      const moduleCall = resolution.moduleCalls[resolution.moduleCalls.length - 1] || null;
      const inputAssignment = moduleCall?.attributes[inputName] || null;
      traceCandidates.push({
        inputName,
        resourceField: field,
        resourceFile: resolution.resourceBlock.filename,
        resourceLine: resolution.resourceBlock.attributes[field]?.line || resolution.resourceBlock.startLine,
        moduleCallFile: moduleCall?.filename || null,
        moduleCallLine: inputAssignment?.line || moduleCall?.startLine || null,
        expression: inputAssignment?.expression || null,
        resolvedValue: resolveInputValue(inputAssignment?.expression || null, variableValues),
        confidence: inputAssignment ? "high" : "medium",
      });
    }
  }

  const traces = dedupeTraceCandidates(traceCandidates);
  const summary = traces.length > 0
    ? `Traced ${traces.length} module input ${traces.length === 1 ? "driver" : "drivers"} from the module call into this resource.`
    : "Module source was found, but no direct var.* references matched the changed fields.";

  return {
    status: traces.length > 0 ? "traced" : "no-direct-match",
    summary,
    traces,
  };
}

function resolveModuleResource(resource, moduleChain, sourceIndex) {
  let directory = ".";
  const moduleCalls = [];

  for (const moduleName of moduleChain) {
    const candidate = (sourceIndex.modulesByDirectory.get(directory) || []).find((block) => block.name === moduleName);
    if (!candidate) {
      return { moduleCalls, resourceBlock: null };
    }

    moduleCalls.push(candidate);
    const sourceAttribute = candidate.attributes.source?.expression || "";
    const resolvedDirectory = resolveLocalModuleSource(candidate.directory, sourceAttribute);
    if (!resolvedDirectory) {
      return { moduleCalls, resourceBlock: null };
    }
    directory = resolvedDirectory;
  }

  const resourceName = normalizeAddressName(resource.address.split(".").pop());
  const resourceBlock = (sourceIndex.resourcesByDirectory.get(directory) || []).find((block) =>
    block.resourceType === resource.resourceType && block.name === resourceName
  );

  return { moduleCalls, resourceBlock };
}

function parseTopLevelAssignments(snippet, startLine) {
  const lines = snippet.split("\n");
  const attributes = {};
  let braceDepth = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    const lineBraceDepth = braceDepth;
    const assignmentMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (lineBraceDepth === 1 && assignmentMatch) {
      attributes[assignmentMatch[1]] = {
        expression: assignmentMatch[2].trim(),
        line: startLine + index,
      };
    }

    braceDepth += (line.match(/\{/g) || []).length;
    braceDepth -= (line.match(/\}/g) || []).length;
  }

  return attributes;
}

function extractAttributeVariableRefs(attributes) {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, attribute]) => [
      name,
      Array.from(attribute.expression.matchAll(/\bvar\.([A-Za-z0-9_]+)/g)).map((match) => match[1]),
    ])
  );
}

function dedupeTraceCandidates(candidates) {
  const seen = new Set();
  const traces = [];

  for (const candidate of candidates) {
    const key = `${candidate.inputName}:${candidate.resourceField}`;
    if (seen.has(key)) continue;
    seen.add(key);
    traces.push(candidate);
  }

  return traces.sort((left, right) =>
    left.inputName.localeCompare(right.inputName) || left.resourceField.localeCompare(right.resourceField)
  );
}

function resolveInputValue(expression, variableValues) {
  if (!expression) return null;

  const variableMatch = expression.match(/^var\.([A-Za-z0-9_]+)$/);
  if (variableMatch) {
    return variableValues[variableMatch[1]] ?? null;
  }

  const literalMatch = expression.match(/^"(.*)"$/) || expression.match(/^(\d+(?:\.\d+)?)$/);
  if (literalMatch) return literalMatch[1];

  if (expression === "true") return true;
  if (expression === "false") return false;
  return null;
}

function resolveLocalModuleSource(baseDirectory, expression) {
  const quoted = expression.match(/^"([^"]+)"$/);
  if (!quoted) return null;

  const rawPath = quoted[1];
  if (!rawPath.startsWith("./") && !rawPath.startsWith("../")) return null;
  return normalizePath(joinPath(baseDirectory, rawPath));
}

function normalizeAddressName(name = "") {
  return name.replace(/\[.*\]$/, "");
}

function dirname(filename) {
  const normalized = filename.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index === -1 ? "." : normalized.slice(0, index);
}

function joinPath(base, relative) {
  return base === "." ? relative : `${base}/${relative}`;
}

function normalizePath(pathValue) {
  const segments = [];
  for (const segment of pathValue.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? "." : segments.join("/");
}

function buildRemovalSuggestions(resource, sourceMatch, dependents) {
  const suggestions = [];

  if (sourceMatch?.resourceBlock) {
    suggestions.push(`Remove or conditionally disable resource block ${resource.resourceType}.${sourceMatch.resourceBlock.name} in ${sourceMatch.filename}.`);
  }

  if (sourceMatch?.moduleBlock) {
    suggestions.push(`Adjust module call "${sourceMatch.moduleBlock.name}" in ${sourceMatch.filename} so it no longer produces ${resource.resourceType}.`);
  }

  if (resource.action === "create") {
    suggestions.push("If this creation is optional, look for feature flags such as enable/create/count/for_each inputs or locals feeding this resource.");
  }

  if (dependents.length > 0) {
    suggestions.push(`Review ${dependents.length} dependent resource${dependents.length === 1 ? "" : "s"} before removal so you do not leave dangling references.`);
  }

  if (suggestions.length === 0) {
    suggestions.push("No source-backed suggestion found. Load Terraform source files to get a more specific removal path.");
  }

  return suggestions;
}

function buildDraftPatch(resource, sourceMatch) {
  if (sourceMatch?.resourceBlock) {
    return {
      filename: sourceMatch.filename,
      patch: `# Draft patch suggestion for ${resource.address}\n# Remove or gate this block:\n# lines ${sourceMatch.resourceBlock.startLine}-${sourceMatch.resourceBlock.endLine}\n${sourceMatch.resourceBlock.snippet.split("\n").map((line) => `# ${line}`).join("\n")}`,
    };
  }

  if (sourceMatch?.moduleBlock) {
    return {
      filename: sourceMatch.filename,
      patch: `# Draft patch suggestion for ${resource.address}\n# Review module call "${sourceMatch.moduleBlock.name}" around lines ${sourceMatch.moduleBlock.startLine}-${sourceMatch.moduleBlock.endLine}\n# Consider a module input or conditional that suppresses this resource type.`,
    };
  }

  return null;
}

function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

function joinNaturalList(values) {
  if (values.length === 0) return "";
  if (values.length === 1) return values[0];
  if (values.length === 2) return `${values[0]} and ${values[1]}`;
  return `${values.slice(0, -1).join(", ")}, and ${values[values.length - 1]}`;
}
