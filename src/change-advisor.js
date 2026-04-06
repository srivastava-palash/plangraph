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

export function buildChangeAdvice(plan, sourceFiles = []) {
  const parsedSources = parseTerraformSources(sourceFiles);
  const adviceByResourceId = {};

  for (const resource of plan.resources) {
    adviceByResourceId[resource.id] = adviseResource(resource, plan.resources, parsedSources);
  }

  return adviceByResourceId;
}

function adviseResource(resource, allResources, parsedSources) {
  const dependents = allResources.filter((candidate) => candidate.dependencies.upstream.includes(resource.address));
  const dependencies = allResources.filter((candidate) => resource.dependencies.upstream.includes(candidate.address));
  const sourceMatch = findSourceMatch(resource, parsedSources);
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
