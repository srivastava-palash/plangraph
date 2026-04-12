import { MODEL_VERSION, emptyNormalizedPlan } from "./model.js";

const CATEGORY_RULES = [
  { label: "networking", match: [/^aws_(subnet|route|vpc|security_group|nat_gateway|internet_gateway|lb|alb|target_group)/, /^azurerm_(virtual_network|subnet|network_)/, /^google_compute_(network|subnetwork|firewall)/] },
  { label: "iam", match: [/_iam_/, /^aws_iam_/, /^azurerm_role_/, /^google_project_iam_/] },
  { label: "compute", match: [/instance/, /autoscaling/, /^aws_(ecs_|eks_|launch_template|instance)/, /^azurerm_(linux_virtual_machine|windows_virtual_machine|kubernetes_cluster)/, /^google_compute_instance/] },
  { label: "database", match: [/db/, /database/, /^aws_(rds_|db_|dynamodb_)/, /^azurerm_(mysql_|postgresql_|mssql_)/, /^google_sql_/] },
];

const CAPACITY_HINTS = ["desired", "min", "max", "capacity", "size", "instance_count", "replicas", "count"];
const SENSITIVE_HINTS = ["password", "secret", "token", "key", "private", "certificate"];
const FORCE_REPLACE_HINTS = ["name", "engine", "instance_class", "subnet", "cidr", "vpc", "role", "policy"];
const REQUIRED_TAG_KEYS = ["owner", "env"];
const COST_FIELD_HINTS = ["instance_type", "instance_class", "allocated_storage", "storage", "desired_capacity", "replicas", "size", "count"];
const DEFAULT_POLICY_CONFIG = {
  includeDefaults: true,
  rules: [],
};

const DOCS_BASE = {
  aws: "https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/",
  azurerm: "https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/",
  google: "https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/",
};

export function normalizePlan(rawPlan, options = {}) {
  validatePlan(rawPlan);
  const schemaIndex = buildSchemaIndex(options.providerSchema);
  const policyConfig = normalizePolicyConfig(options.policyConfig);
  const policyContext = {
    workspace: rawPlan.variables?.workspace?.value || null,
    policyConfig,
  };

  const actionableChanges = rawPlan.resource_changes.filter((resource) => isActionableChange(resource.change?.actions || []));
  const resources = actionableChanges.map((resource, index) =>
    normalizeResource(resource, index, schemaIndex, policyContext)
  );

  const byAddress = new Map(resources.map((resource) => [resource.address, resource]));

  for (const resource of resources) {
    for (const dependency of resource.dependencies.upstream) {
      const target = byAddress.get(dependency);
      if (target) {
        target.dependencies.downstream.push(resource.address);
      } else {
        resource.dependencies.missing.push(dependency);
      }
    }
  }

  for (const resource of resources) {
    resource.dependencies.downstream.sort();
    resource.dependencies.incomplete = resource.dependencies.missing.length > 0;
  }

  const graph = buildGraph(resources);

  return {
    version: MODEL_VERSION,
    metadata: {
      filename: options.filename || null,
      schemaFilename: options.schemaFilename || null,
      policyFilename: options.policyFilename || null,
      generatedAt: new Date().toISOString(),
      terraformVersion: rawPlan.terraform_version || null,
      workspace: policyContext.workspace,
      variableValues: extractVariableValues(rawPlan.variables),
    },
    summary: buildSummary(resources),
    graph,
    resources,
  };
}

export function parseAndNormalizePlan(jsonText, options = {}) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new Error("Invalid JSON. Expected full output from terraform show -json.");
  }
  return normalizePlan(parsed, options);
}

export function parseProviderSchema(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new Error("Invalid provider schema JSON.");
  }

  if (!parsed || typeof parsed !== "object" || !parsed.provider_schemas || typeof parsed.provider_schemas !== "object") {
    throw new Error("Unsupported provider schema shape. Expected terraform providers schema -json output.");
  }

  return parsed;
}

export function parsePolicyConfig(text, filename = "policy-config") {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    try {
      parsed = parseSimpleYaml(text);
    } catch {
      throw new Error(`Invalid policy config. Expected JSON or simple YAML in ${filename}.`);
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Unsupported policy config shape. Expected an object with optional includeDefaults and rules.");
  }

  if ("rules" in parsed && !Array.isArray(parsed.rules)) {
    throw new Error("Unsupported policy config shape. rules must be an array.");
  }

  const config = normalizePolicyConfig(parsed);
  validatePolicyConfig(config);
  return config;
}

export function validatePlan(rawPlan) {
  if (!rawPlan || typeof rawPlan !== "object" || Array.isArray(rawPlan)) {
    throw new Error("Unsupported plan shape. Expected a Terraform plan JSON object.");
  }

  if (!Array.isArray(rawPlan.resource_changes)) {
    throw new Error("Unsupported plan shape. Missing resource_changes array.");
  }
}

function normalizeResource(resource, index, schemaIndex, policyContext) {
  const actions = resource.change?.actions || [];
  const action = classifyAction(actions);
  const before = resource.change?.before ?? null;
  const after = resource.change?.after ?? null;
  const changedFields = collectChangedFields(before, after);
  const dependencies = dedupe(resource.depends_on || resource.change?.after_unknown?.depends_on || []);
  const labels = deriveLabels(resource, action, changedFields, before, after);
  const provider = simplifyProvider(resource.provider_name);
  const resourceType = resource.type || inferType(resource.address);
  const schema = schemaIndex.get(`${provider}:${resourceType}`) || null;
  const fieldMetadata = buildFieldMetadata(changedFields, schema, before, after);
  const docs = buildDocs(provider, resourceType);

  const normalized = {
    id: `${resource.address || "resource"}:${index}`,
    address: resource.address || `unknown.${index}`,
    module: resource.module_address || "root",
    resourceType,
    provider,
    action,
    actions,
    replacement: action === "replace",
    changedFieldCount: changedFields.length,
    changedFields,
    fieldMetadata,
    beforeExcerpt: excerptValue(before),
    afterExcerpt: excerptValue(after),
    dependencies: {
      upstream: dependencies,
      downstream: [],
      missing: [],
      incomplete: false,
    },
    labels,
    docs,
    operationalContext: buildOperationalContext(before, after),
    raw: resource,
  };

  normalized.risk = buildRiskProfile(normalized, before, after);
  normalized.capacityInsights = buildCapacityInsights(changedFields, before, after);
  normalized.costInsights = buildCostInsights(normalized, before, after);
  normalized.policyChecks = buildPolicyChecks(normalized, before, after, policyContext);
  normalized.operationalContext = applyOperationalAnnotations(normalized, policyContext);
  normalized.changeDriver = inferChangeDriver(normalized, before, after);
  normalized.reconciliation = inferReconciliationSignals(normalized, before, after);
  normalized.reviewDecision = buildReviewDecision(normalized);
  return normalized;
}

function buildSummary(resources) {
  const summary = emptyNormalizedPlan().summary;
  summary.totalResources = resources.length;

  const modules = new Set();
  const providers = new Set();

  for (const resource of resources) {
    summary.actionCounts[resource.action] += 1;
    if (resource.replacement) summary.replacements += 1;
    summary.riskCounts[resource.risk.level] += 1;
    if (resource.risk.level === "high") summary.highRisk += 1;
    if (resource.dependencies.downstream.length > 0) summary.foundationalResources += 1;
    if (resource.costInsights.estimatedChange !== "none") summary.estimatedCostChanges += 1;
    summary.policyIssues += resource.policyChecks.filter((check) => check.severity !== "info").length;
    if (resource.changeDriver.classification === "drift-likely") summary.driftLikely += 1;
    if (resource.reconciliation?.candidate) summary.reconcileCandidates += 1;
    summary.decisionCounts[resource.reviewDecision.decision] += 1;

    modules.add(resource.module);
    providers.add(resource.provider);
    summary.byModule[resource.module] = (summary.byModule[resource.module] || 0) + 1;
    summary.byProvider[resource.provider] = (summary.byProvider[resource.provider] || 0) + 1;
    summary.byType[resource.resourceType] = (summary.byType[resource.resourceType] || 0) + 1;

    for (const label of resource.labels) {
      summary.byLabel[label] = (summary.byLabel[label] || 0) + 1;
    }
  }

  summary.modulesAffected = modules.size;
  summary.providersAffected = providers.size;
  return summary;
}

function buildGraph(resources) {
  const nodes = resources.map((resource) => ({
    id: resource.id,
    resourceId: resource.id,
    address: resource.address,
    label: resource.address.split(".").slice(-2).join(".") || resource.address,
    fullLabel: resource.address,
    type: "resource",
    provider: resource.provider,
    resourceType: resource.resourceType,
    module: resource.module,
    action: resource.action,
    risk: resource.risk.level,
    replacement: resource.replacement,
    blastRadius: resource.risk.blastRadius,
    estimatedCostChange: resource.costInsights.estimatedChange,
    policyIssueCount: resource.policyChecks.filter((check) => check.severity !== "info").length,
    changeDriver: resource.changeDriver.classification,
    downstreamCount: resource.dependencies.downstream.length,
    upstreamCount: resource.dependencies.upstream.length,
    incomplete: resource.dependencies.incomplete,
    clusterId: `${resource.module}::${resource.resourceType}`,
  }));

  const nodeByAddress = new Map(resources.map((resource) => [resource.address, resource]));
  const explicitEdges = [];
  const missingEdges = [];

  for (const resource of resources) {
    for (const upstream of resource.dependencies.upstream) {
      const target = nodeByAddress.get(upstream);
      if (target) {
        explicitEdges.push({
          id: `${target.id}->${resource.id}`,
          source: target.id,
          target: resource.id,
          type: "explicit_dependency",
          confidence: "confirmed",
        });
      } else {
        missingEdges.push({
          id: `${upstream}->${resource.id}`,
          source: upstream,
          target: resource.id,
          type: "missing_context",
          confidence: "partial",
          missingAddress: upstream,
        });
      }
    }
  }

  const clusterMap = new Map();
  for (const node of nodes) {
    if (!clusterMap.has(node.clusterId)) {
      clusterMap.set(node.clusterId, {
        id: node.clusterId,
        label: `${node.module} • ${node.resourceType}`,
        module: node.module,
        resourceType: node.resourceType,
        provider: node.provider,
        nodeIds: [],
        size: 0,
        highRiskCount: 0,
        replacementCount: 0,
      });
    }

    const cluster = clusterMap.get(node.clusterId);
    cluster.nodeIds.push(node.id);
    cluster.size += 1;
    if (node.risk === "high") cluster.highRiskCount += 1;
    if (node.replacement) cluster.replacementCount += 1;
  }

  return {
    nodes,
    edges: [...explicitEdges, ...missingEdges],
    clusters: Array.from(clusterMap.values()).sort((left, right) => left.label.localeCompare(right.label)),
  };
}

function classifyAction(actions) {
  if (actions.includes("no-op")) return "no-op";
  if (actions.includes("create") && actions.includes("delete")) return "replace";
  if (actions.includes("create")) return "create";
  if (actions.includes("delete")) return "delete";
  return "update";
}

function isActionableChange(actions) {
  return classifyAction(actions) !== "no-op";
}

function simplifyProvider(providerName) {
  if (!providerName) return "unknown";
  return providerName.split("/").pop();
}

function inferType(address = "") {
  const parts = address.split(".");
  return parts.length >= 2 ? parts[parts.length - 2] : "unknown";
}

function collectChangedFields(before, after) {
  const acc = [];
  walkDiff(before, after, [], acc);
  return acc.slice(0, 24);
}

function walkDiff(before, after, path, acc) {
  if (acc.length >= 24) return;

  if (isPrimitive(before) || isPrimitive(after)) {
    if (!Object.is(before, after)) acc.push(path.join(".") || "(root)");
    return;
  }

  if (Array.isArray(before) || Array.isArray(after)) {
    if (!arraysEqual(before, after)) acc.push(path.join(".") || "(root)");
    return;
  }

  const keys = new Set([
    ...Object.keys(before || {}),
    ...Object.keys(after || {}),
  ]);

  for (const key of keys) {
    walkDiff(before?.[key], after?.[key], [...path, key], acc);
    if (acc.length >= 24) break;
  }
}

function arraysEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;
  return left.every((value, index) => JSON.stringify(value) === JSON.stringify(right[index]));
}

function isPrimitive(value) {
  return value === null || value === undefined || typeof value !== "object";
}

function deriveLabels(resource, action, changedFields, before, after) {
  const labels = new Set();
  const type = resource.type || "";
  const name = resource.name || resource.address || "";

  for (const rule of CATEGORY_RULES) {
    if (rule.match.some((pattern) => pattern.test(type) || pattern.test(name))) {
      labels.add(rule.label);
    }
  }

  if (action === "replace") labels.add("replacement");
  if (action === "delete") labels.add("destructive");
  if (changedFields.some((field) => CAPACITY_HINTS.some((hint) => field.includes(hint)))) {
    labels.add("scale-like change");
  }

  const tags = [before?.tags, after?.tags, before?.labels, after?.labels]
    .filter(Boolean)
    .flatMap((value) => Object.values(value));

  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const normalized = tag.toLowerCase();
    if (["network", "networking", "iam", "database", "db", "compute"].includes(normalized)) {
      labels.add(normalized === "db" ? "database" : normalized);
    }
  }

  return Array.from(labels).sort();
}

function buildSchemaIndex(providerSchema) {
  const index = new Map();
  if (!providerSchema?.provider_schemas) return index;

  for (const [providerAddress, providerInfo] of Object.entries(providerSchema.provider_schemas)) {
    const provider = simplifyProvider(providerAddress);
    const resourceSchemas = providerInfo.resource_schemas || {};
    for (const [resourceType, resourceSchema] of Object.entries(resourceSchemas)) {
      index.set(`${provider}:${resourceType}`, resourceSchema);
    }
  }
  return index;
}

function buildFieldMetadata(changedFields, schema, before, after) {
  return changedFields.map((field) => {
    const schemaAttribute = getSchemaAttribute(schema, field);
    const beforeValue = getValueAtPath(before, field);
    const afterValue = getValueAtPath(after, field);

    return {
      field,
      schemaFound: Boolean(schemaAttribute),
      sensitive: Boolean(schemaAttribute?.sensitive) || SENSITIVE_HINTS.some((hint) => field.toLowerCase().includes(hint)),
      computed: Boolean(schemaAttribute?.computed),
      optional: Boolean(schemaAttribute?.optional),
      required: Boolean(schemaAttribute?.required),
      forcesReplacement: inferForcesReplacement(field, beforeValue, afterValue, schemaAttribute),
      description: buildFieldDescription(field, schemaAttribute, beforeValue, afterValue),
    };
  });
}

function getSchemaAttribute(schema, fieldPath) {
  if (!schema?.block) return null;
  const [firstSegment] = fieldPath.split(".");
  return schema.block.attributes?.[firstSegment] || null;
}

function inferForcesReplacement(field, beforeValue, afterValue, schemaAttribute) {
  if (schemaAttribute?.force_new) return true;
  if (beforeValue === undefined && afterValue === undefined) return false;
  return FORCE_REPLACE_HINTS.some((hint) => field.toLowerCase().includes(hint)) && !Object.is(beforeValue, afterValue);
}

function buildFieldDescription(field, schemaAttribute, beforeValue, afterValue) {
  if (schemaAttribute?.description) return schemaAttribute.description.split(". ")[0];

  if (beforeValue === undefined && afterValue !== undefined) return `${field} is newly set.`;
  if (beforeValue !== undefined && afterValue === undefined) return `${field} is being removed.`;
  if (typeof beforeValue === "number" && typeof afterValue === "number") {
    const direction = afterValue > beforeValue ? "increases" : "decreases";
    return `${field} ${direction} from ${beforeValue} to ${afterValue}.`;
  }
  return `${field} changes in this plan.`;
}

function buildDocs(provider, resourceType) {
  const base = DOCS_BASE[provider];
  if (!base) {
    return {
      providerDocsUrl: null,
      resourceDocsUrl: null,
    };
  }

  return {
    providerDocsUrl: base.replace(/resources\/$/, ""),
    resourceDocsUrl: `${base}${resourceType.replace(`${provider}_`, "")}`,
  };
}

function buildRiskProfile(resource, before, after) {
  const reasons = [];
  let score = 0;

  if (resource.replacement) {
    score += 5;
    reasons.push("Replacement requires delete/create semantics.");
  }

  if (resource.action === "delete") {
    score += 4;
    reasons.push("Destructive delete is planned.");
  }

  if (resource.dependencies.downstream.length >= 2) {
    score += 2;
    reasons.push(`Resource has ${resource.dependencies.downstream.length} downstream dependents.`);
  }

  if (resource.labels.includes("database")) {
    score += 2;
    reasons.push("Database resources tend to be stateful and operationally sensitive.");
  }

  if (resource.labels.includes("iam")) {
    score += 2;
    reasons.push("IAM changes can broaden or break access paths.");
  }

  if (resource.labels.includes("networking")) {
    score += 1;
    reasons.push("Networking changes can affect reachability.");
  }

  if (resource.labels.includes("scale-like change")) {
    score += 2;
    reasons.push("Capacity-related fields changed.");
  }

  const forcedFields = resource.fieldMetadata.filter((field) => field.forcesReplacement);
  if (forcedFields.length > 0) {
    score += 2;
    reasons.push(`One or more changed fields may force replacement: ${forcedFields.slice(0, 3).map((field) => field.field).join(", ")}.`);
  }

  const sensitiveFields = resource.fieldMetadata.filter((field) => field.sensitive);
  if (sensitiveFields.length > 0) {
    score += 1;
    reasons.push("Sensitive-related fields changed.");
  }

  if (isPublicIngressChange(before, after)) {
    score += 5;
    reasons.push("Ingress appears to open public or broader network access.");
  }

  if (resource.policyChecks?.some((check) => check.severity === "high")) {
    score += 2;
    reasons.push("Policy checks found high-severity issues.");
  }

  const level = score >= 6 ? "high" : score >= 2 ? "medium" : "low";
  const blastRadius = resource.dependencies.downstream.length + resource.dependencies.upstream.length;

  return {
    level,
    score,
    blastRadius,
    reasons,
  };
}

function buildCapacityInsights(changedFields, before, after) {
  const relevantFields = changedFields.filter((field) =>
    CAPACITY_HINTS.some((hint) => field.toLowerCase().includes(hint))
  );

  const changes = relevantFields.map((field) => {
    const beforeValue = getValueAtPath(before, field);
    const afterValue = getValueAtPath(after, field);
    return {
      field,
      beforeValue,
      afterValue,
      direction: numericDirection(beforeValue, afterValue),
    };
  });

  return {
    hasCapacityChange: changes.length > 0,
    changes,
  };
}

function buildCostInsights(resource, before, after) {
  const costSignals = resource.changedFields.filter((field) =>
    COST_FIELD_HINTS.some((hint) => field.toLowerCase().includes(hint))
  );
  const reasons = [];
  let estimatedChange = "none";

  for (const field of costSignals) {
    const beforeValue = getValueAtPath(before, field);
    const afterValue = getValueAtPath(after, field);
    const direction = numericDirection(beforeValue, afterValue);

    if (direction === "up") {
      estimatedChange = "increase";
      reasons.push(`${field} increases from ${beforeValue} to ${afterValue}.`);
    } else if (direction === "down" && estimatedChange !== "increase") {
      estimatedChange = "decrease";
      reasons.push(`${field} decreases from ${beforeValue} to ${afterValue}.`);
    } else if (beforeValue !== afterValue && estimatedChange === "none") {
      estimatedChange = "review";
      reasons.push(`${field} changed and may affect spend.`);
    }
  }

  if (resource.action === "create" && ["aws_db_instance", "aws_nat_gateway", "aws_lb"].includes(resource.resourceType)) {
    estimatedChange = estimatedChange === "none" ? "increase" : estimatedChange;
    reasons.push("Creating this resource type often increases recurring cost.");
  }

  return {
    estimatedChange,
    reasons,
  };
}

function buildPolicyChecks(resource, before, after, policyContext = { workspace: null, policyConfig: DEFAULT_POLICY_CONFIG }) {
  const checks = [];
  const tags = after?.tags || before?.tags || {};

  if (policyContext.policyConfig.includeDefaults) {
    for (const key of REQUIRED_TAG_KEYS) {
      if (!(key in tags)) {
        checks.push({
          severity: "medium",
          message: `Missing recommended tag: ${key}.`,
          source: "default",
        });
      }
    }

    if (resource.labels.includes("networking") && isPublicIngressChange(before, after)) {
      checks.push({
        severity: "high",
        message: "Networking change appears to allow public ingress.",
        source: "default",
      });
    }

    if (resource.labels.includes("iam")) {
      checks.push({
        severity: "medium",
        message: "IAM-related change should be reviewed for privilege impact.",
        source: "default",
      });
    }
  }

  checks.push(...runConfiguredPolicyChecks(resource, before, after, tags, policyContext));

  if (checks.length === 0) {
    checks.push({
      severity: "info",
      message: "No policy-style issues detected from current heuristics.",
      source: "default",
    });
  }

  return checks;
}

function normalizePolicyConfig(config = DEFAULT_POLICY_CONFIG) {
  const safeConfig = config && typeof config === "object" && !Array.isArray(config)
    ? config
    : DEFAULT_POLICY_CONFIG;

  return {
    includeDefaults: safeConfig.includeDefaults !== false,
    rules: Array.isArray(safeConfig.rules) ? safeConfig.rules.map(normalizePolicyRule) : [],
  };
}

function extractVariableValues(variables) {
  if (!variables || typeof variables !== "object" || Array.isArray(variables)) return {};

  return Object.fromEntries(
    Object.entries(variables)
      .filter(([, value]) => value && typeof value === "object" && "value" in value)
      .map(([key, value]) => [key, value.value])
  );
}

function normalizePolicyRule(rule = {}) {
  return {
    type: String(rule.type || "").trim(),
    severity: ["info", "medium", "high"].includes(rule.severity) ? rule.severity : "medium",
    message: typeof rule.message === "string" && rule.message.trim() ? rule.message.trim() : null,
    resourceTypes: Array.isArray(rule.resourceTypes) ? rule.resourceTypes.map(String) : [],
    providers: Array.isArray(rule.providers) ? rule.providers.map(String) : [],
    labels: Array.isArray(rule.labels) ? rule.labels.map(String) : [],
    actions: Array.isArray(rule.actions) ? rule.actions.map(String) : [],
    workspaces: Array.isArray(rule.workspaces) ? rule.workspaces.map(String) : [],
    tags: Array.isArray(rule.tags) ? rule.tags.map(String) : [],
    field: typeof rule.field === "string" ? rule.field : null,
    values: Array.isArray(rule.values) ? rule.values : [],
    pattern: typeof rule.pattern === "string" ? rule.pattern : null,
    value: rule.value,
    owner: typeof rule.owner === "string" ? rule.owner : null,
    team: typeof rule.team === "string" ? rule.team : null,
    runbook: typeof rule.runbook === "string" ? rule.runbook : null,
    rollbackNotes: typeof rule.rollbackNotes === "string" ? rule.rollbackNotes : null,
    serviceImpactTags: Array.isArray(rule.serviceImpactTags) ? rule.serviceImpactTags.map(String) : [],
  };
}

function validatePolicyConfig(config) {
  for (const rule of config.rules) {
    if (!rule.type) {
      throw new Error("Unsupported policy config shape. Each rule requires a type.");
    }

    if (
      ["required-tags", "forbidden-values", "required-true", "pattern", "disallow-public-ingress", "disallow-action", "annotate"].includes(rule.type) === false
    ) {
      throw new Error(`Unsupported policy rule type: ${rule.type}.`);
    }

    if (rule.type === "required-tags" && rule.tags.length === 0) {
      throw new Error("required-tags rules must include at least one tag.");
    }

    if (["forbidden-values", "required-true", "pattern"].includes(rule.type) && !rule.field) {
      throw new Error(`${rule.type} rules must include a field.`);
    }

    if (rule.type === "forbidden-values" && rule.values.length === 0) {
      throw new Error("forbidden-values rules must include at least one value.");
    }

    if (rule.type === "pattern" && !rule.pattern) {
      throw new Error("pattern rules must include a regex pattern.");
    }

    if (rule.type === "disallow-action" && rule.actions.length === 0) {
      throw new Error("disallow-action rules must include at least one action.");
    }

    if (
      rule.type === "annotate" &&
      !rule.owner &&
      !rule.team &&
      !rule.runbook &&
      !rule.rollbackNotes &&
      rule.serviceImpactTags.length === 0
    ) {
      throw new Error("annotate rules must include at least one metadata field.");
    }
  }
}

function runConfiguredPolicyChecks(resource, before, after, tags, policyContext) {
  const checks = [];

  for (const rule of policyContext.policyConfig.rules) {
    if (!ruleMatchesResource(rule, resource, policyContext.workspace)) continue;

    if (rule.type === "required-tags") {
      for (const tag of rule.tags) {
        if (!(tag in tags)) {
          checks.push(buildPolicyCheck(rule, `Missing required tag: ${tag}.`));
        }
      }
      continue;
    }

    if (rule.type === "forbidden-values") {
      const currentValue = getValueAtPath(after ?? before, rule.field);
      if (rule.values.some((candidate) => valuesEqual(candidate, currentValue))) {
        checks.push(buildPolicyCheck(rule, `${rule.field} uses a forbidden value: ${currentValue}.`));
      }
      continue;
    }

    if (rule.type === "required-true") {
      const currentValue = getValueAtPath(after ?? before, rule.field);
      if (currentValue !== true) {
        checks.push(buildPolicyCheck(rule, `${rule.field} must be true.`));
      }
      continue;
    }

    if (rule.type === "pattern") {
      const currentValue = getValueAtPath(after ?? before, rule.field);
      if (typeof currentValue !== "string" || !new RegExp(rule.pattern).test(currentValue)) {
        checks.push(buildPolicyCheck(rule, `${rule.field} does not match required pattern ${rule.pattern}.`));
      }
      continue;
    }

    if (rule.type === "disallow-public-ingress" && isPublicIngressChange(before, after)) {
      checks.push(buildPolicyCheck(rule, "Public ingress is not allowed by policy."));
      continue;
    }

    if (rule.type === "disallow-action" && rule.actions.includes(resource.action)) {
      checks.push(buildPolicyCheck(rule, `${resource.action} actions are not allowed for this scope.`));
    }
  }

  return checks;
}

function buildOperationalContext(before, after) {
  const tags = after?.tags || before?.tags || {};
  const impactTags = [tags.service, tags.system, tags.component, tags.tier]
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.trim());

  return {
    owner: typeof tags.owner === "string" ? tags.owner : null,
    team: typeof tags.team === "string" ? tags.team : null,
    runbook: typeof tags.runbook === "string" ? tags.runbook : null,
    rollbackNotes: typeof tags.rollback === "string" ? tags.rollback : null,
    serviceImpactTags: Array.from(new Set(impactTags)),
  };
}

function applyOperationalAnnotations(resource, policyContext) {
  const context = {
    owner: resource.operationalContext.owner,
    team: resource.operationalContext.team,
    runbook: resource.operationalContext.runbook,
    rollbackNotes: resource.operationalContext.rollbackNotes,
    serviceImpactTags: [...resource.operationalContext.serviceImpactTags],
  };

  for (const rule of policyContext.policyConfig.rules) {
    if (rule.type !== "annotate") continue;
    if (!ruleMatchesResource(rule, resource, policyContext.workspace)) continue;

    if (rule.owner) context.owner = context.owner || rule.owner;
    if (rule.team) context.team = context.team || rule.team;
    if (rule.runbook) context.runbook = context.runbook || rule.runbook;
    if (rule.rollbackNotes) context.rollbackNotes = context.rollbackNotes || rule.rollbackNotes;
    if (rule.serviceImpactTags.length > 0) {
      context.serviceImpactTags = Array.from(new Set([...context.serviceImpactTags, ...rule.serviceImpactTags]));
    }
  }

  return context;
}

function ruleMatchesResource(rule, resource, workspace) {
  if (rule.resourceTypes.length > 0 && !rule.resourceTypes.includes(resource.resourceType)) return false;
  if (rule.providers.length > 0 && !rule.providers.includes(resource.provider)) return false;
  if (rule.labels.length > 0 && !rule.labels.some((label) => resource.labels.includes(label))) return false;
  if (rule.actions.length > 0 && !rule.actions.includes(resource.action) && rule.type !== "disallow-action") return false;
  if (rule.workspaces.length > 0 && !rule.workspaces.includes(workspace || "")) return false;
  return true;
}

function buildPolicyCheck(rule, fallbackMessage) {
  return {
    severity: rule.severity,
    message: rule.message || fallbackMessage,
    source: "config",
  };
}

function valuesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseSimpleYaml(text) {
  const lines = text
    .replace(/\t/g, "  ")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

  const root = {};
  const stack = [{ indent: -1, container: root }];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = line.match(/^ */)[0].length;
    const trimmed = line.trim();

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }

    const parent = stack[stack.length - 1].container;

    if (trimmed.startsWith("- ")) {
      if (!Array.isArray(parent)) {
        throw new Error("Invalid YAML list placement.");
      }

      const itemText = trimmed.slice(2).trim();
      if (!itemText) {
        const nextContainer = [];
        parent.push(nextContainer);
        stack.push({ indent, container: nextContainer });
        continue;
      }

      if (itemText.includes(":")) {
        const objectItem = {};
        parent.push(objectItem);
        const [key, rawValue] = splitYamlKeyValue(itemText);
        objectItem[key] = parseYamlScalar(rawValue);
        stack.push({ indent, container: objectItem });
        continue;
      }

      parent.push(parseYamlScalar(itemText));
      continue;
    }

    const [key, rawValue] = splitYamlKeyValue(trimmed);
    if (rawValue === "") {
      const nextLine = lines[index + 1]?.trim() || "";
      const nextContainer = nextLine.startsWith("- ") ? [] : {};
      parent[key] = nextContainer;
      stack.push({ indent, container: nextContainer });
      continue;
    }

    parent[key] = parseYamlScalar(rawValue);
  }

  return root;
}

function splitYamlKeyValue(line) {
  const separatorIndex = line.indexOf(":");
  if (separatorIndex < 0) {
    throw new Error("Invalid YAML mapping entry.");
  }
  const key = line.slice(0, separatorIndex).trim();
  const rawValue = line.slice(separatorIndex + 1).trim();
  return [key, rawValue];
}

function parseYamlScalar(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((item) => parseYamlScalar(item.trim()));
  }
  return value;
}

function inferChangeDriver(resource, before, after) {
  if (resource.action === "create" || resource.action === "delete") {
    return {
      classification: "config-driven",
      reason: "Create/delete actions usually come from configuration changes or toggles.",
    };
  }

  if (resource.changedFields.length === 0) {
    return {
      classification: "unknown",
      reason: "No changed fields were extracted.",
    };
  }

  const nonTagFields = resource.changedFields.filter((field) => !field.startsWith("tags"));
  if (nonTagFields.length === 0) {
    return {
      classification: "drift-likely",
      reason: "Only tag-like fields changed, which can be caused by drift or external taggers.",
    };
  }

  const capacityFields = resource.changedFields.filter((field) =>
    CAPACITY_HINTS.some((hint) => field.toLowerCase().includes(hint))
  );
  if (capacityFields.length > 0) {
    return {
      classification: "config-driven",
      reason: "Capacity-oriented fields changed, which usually traces back to config inputs.",
    };
  }

  const beforeKeys = Object.keys(before || {});
  const afterKeys = Object.keys(after || {});
  if (beforeKeys.length > 0 && afterKeys.length > 0 && resource.changedFields.length <= 2) {
    return {
      classification: "review-needed",
      reason: "Small field deltas can be either config-driven or drift-driven and need source correlation.",
    };
  }

  return {
    classification: "config-driven",
    reason: "The change shape looks more like a planned config mutation than external drift.",
  };
}

function inferReconciliationSignals(resource, before, after) {
  const candidateFields = Array.from(new Set(
    resource.changedFields
      .map((field) => field.split(".")[0])
      .filter(Boolean)
      .filter((field) => valueLooksUiAdded(getValueAtPath(before, field), getValueAtPath(after, field)))
  ));
  const reasons = [];

  if (candidateFields.length > 0) {
    reasons.push(`Terraform plan is trying to remove or overwrite ${candidateFields.join(", ")} that now exist in live infrastructure.`);
  }

  if (resource.changeDriver.classification === "drift-likely") {
    reasons.push("Change shape looks drift-like, so the live state likely diverged outside Terraform code.");
  }

  return {
    candidate: candidateFields.length > 0 || resource.changeDriver.classification === "drift-likely",
    candidateFields,
    reasons,
  };
}

function buildReviewDecision(resource) {
  const hasHighPolicyIssue = resource.policyChecks.some((check) => check.severity === "high");
  const hasMediumPolicyIssue = resource.policyChecks.some((check) => check.severity === "medium");
  const touchesStatefulResource = resource.labels.includes("database");
  const changeNeedsJudgment = resource.changeDriver.classification === "drift-likely";
  const ambiguousChange = resource.changeDriver.classification === "review-needed";
  const costNeedsReview = ["increase", "review"].includes(resource.costInsights.estimatedChange);
  const dependencyHeavy = resource.risk.blastRadius >= 3;

  if (
    hasHighPolicyIssue ||
    (resource.action === "delete" && dependencyHeavy) ||
    (resource.replacement && touchesStatefulResource) ||
    (resource.risk.level === "high" && (resource.replacement || dependencyHeavy))
  ) {
    return {
      decision: "blocked",
      reason: "High-risk or policy-sensitive change should not auto-apply.",
    };
  }

  if (
    resource.risk.level === "high" ||
    resource.replacement ||
    hasMediumPolicyIssue ||
    changeNeedsJudgment ||
    costNeedsReview ||
    (ambiguousChange && resource.risk.level !== "low")
  ) {
    return {
      decision: "manual-review",
      reason: "Change has operational or policy signals that warrant reviewer sign-off.",
    };
  }

  return {
    decision: "auto-apply",
    reason: "No strong risk, policy, or cost signals were detected.",
  };
}

function numericDirection(beforeValue, afterValue) {
  if (typeof beforeValue === "number" && typeof afterValue === "number") {
    if (afterValue > beforeValue) return "up";
    if (afterValue < beforeValue) return "down";
  }
  return "flat";
}

function isPublicIngressChange(before, after) {
  const beforeIngress = before?.ingress;
  const afterIngress = after?.ingress;
  if (!Array.isArray(afterIngress)) return false;
  if (JSON.stringify(beforeIngress) === JSON.stringify(afterIngress)) return false;

  return afterIngress.some((rule) => {
    const cidrs = rule?.cidr_blocks || rule?.ipv6_cidr_blocks || [];
    return Array.isArray(cidrs) && cidrs.some((cidr) => cidr === "0.0.0.0/0" || cidr === "::/0");
  });
}

function getValueAtPath(value, path) {
  if (!path || path === "(root)") return value;
  return path.split(".").reduce((current, segment) => current?.[segment], value);
}

function valueLooksUiAdded(before, after) {
  return isAbsentLike(before) && isMeaningfulValue(after);
}

function isAbsentLike(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

function isMeaningfulValue(value) {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") return value.length > 0;
  return true;
}

function excerptValue(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 4);
  if (typeof value !== "object") return value;

  const excerpt = {};
  for (const key of Object.keys(value).slice(0, 8)) {
    excerpt[key] = value[key];
  }
  return excerpt;
}

function dedupe(values) {
  return Array.from(new Set(values.filter((value) => typeof value === "string" && value.length > 0))).sort();
}
