export function groupResources(resources = [], groupBy = "none") {
  if (groupBy === "none") return [];

  const buckets = new Map();

  for (const resource of resources) {
    const value = groupValue(resource, groupBy);
    const key = makeGroupKey(groupBy, value);
    if (!buckets.has(key)) {
      buckets.set(key, {
        id: key,
        groupBy,
        value,
        label: value,
        resources: [],
      });
    }
    buckets.get(key).resources.push(resource);
  }

  return Array.from(buckets.values())
    .map((group) => ({
      ...group,
      summary: summarizeGroup(group.resources),
    }))
    .sort((left, right) => right.resources.length - left.resources.length || left.label.localeCompare(right.label));
}

export function summarizeGroup(resources = []) {
  const summary = {
    resourceCount: resources.length,
    risk: { high: 0, medium: 0, low: 0 },
    actions: { create: 0, update: 0, delete: 0, replace: 0 },
  };

  for (const resource of resources) {
    if (summary.risk[resource.risk.level] !== undefined) summary.risk[resource.risk.level] += 1;
    if (summary.actions[resource.action] !== undefined) summary.actions[resource.action] += 1;
  }

  return summary;
}

export function makeGroupKey(groupBy, value) {
  return `${groupBy}:${value}`;
}

export function buildReviewStorageKey(plan) {
  const fingerprint = [
    plan?.metadata?.filename || "unknown",
    plan?.summary?.totalResources || 0,
    plan?.resources?.[0]?.address || "none",
  ].join("|");

  return `viewtfplan:review:${shortHash(fingerprint)}`;
}

export function createReviewSnapshot(plan, manualReviewedResourceAddresses = [], groupDecisions = {}, groupNotes = {}) {
  return {
    resourceAddresses: (plan?.resources || []).map((resource) => resource.address),
    reviewedResourceAddresses: Array.from(manualReviewedResourceAddresses),
    groupDecisions: { ...groupDecisions },
    groupNotes: { ...groupNotes },
  };
}

export function reviewSnapshotMatchesPlan(snapshot, plan) {
  if (!snapshot || !plan) return false;
  const addresses = (plan.resources || []).map((resource) => resource.address);
  if (addresses.length !== (snapshot.resourceAddresses || []).length) return false;
  return addresses.every((address, index) => snapshot.resourceAddresses[index] === address);
}

export function getEffectiveReviewedResourceIds(manualReviewedResourceAddresses = [], groups = [], groupDecisions = {}) {
  const reviewed = new Set(manualReviewedResourceAddresses);

  for (const group of groups) {
    if (groupDecisions[group.id] !== "approved") continue;
    for (const resource of group.resources) {
      reviewed.add(resource.address);
    }
  }

  return reviewed;
}

export function applyGroupDecision(groupDecisions = {}, groupId, decision) {
  const next = { ...groupDecisions };
  if (!groupId) return next;
  if (!decision || next[groupId] === decision) {
    delete next[groupId];
    return next;
  }
  next[groupId] = decision;
  return next;
}

export function buildGuidedReviewExport(plan, groups = [], groupDecisions = {}, groupNotes = {}) {
  const approved = groups.filter((group) => groupDecisions[group.id] === "approved");
  const skipped = groups.filter((group) => groupDecisions[group.id] === "skipped");
  const unreviewed = groups.filter((group) => !groupDecisions[group.id]);
  const date = new Date().toISOString().slice(0, 10);

  return [
    `## Terraform Plan Review — ${plan?.metadata?.filename || "unknown"}`,
    `**Date:** ${date}  **Groups:** ${approved.length} approved, ${skipped.length} skipped, ${unreviewed.length} unreviewed`,
    "",
    "### Approved",
    ...(approved.length ? approved.map(formatExportGroup) : ["- None"]),
    "",
    "### Skipped (needs follow-up)",
    ...(skipped.length ? skipped.map((group) => formatExportGroup(group, groupNotes[group.id])) : ["- None"]),
    "",
    "### Unreviewed",
    ...(unreviewed.length ? unreviewed.map((group) => formatExportGroup(group, groupNotes[group.id])) : ["- None"]),
    "",
  ].join("\n");
}

export function buildGuidedReviewJson(plan, groups = [], groupDecisions = {}, groupNotes = {}, groupBy = "none") {
  const approved = groups.filter((group) => groupDecisions[group.id] === "approved");
  const skipped = groups.filter((group) => groupDecisions[group.id] === "skipped");
  const unreviewed = groups.filter((group) => !groupDecisions[group.id]);

  return {
    groupBy,
    progress: {
      approved: approved.length,
      skipped: skipped.length,
      unreviewed: unreviewed.length,
      total: groups.length,
    },
    groups: groups.map((group) => ({
      id: group.id,
      label: group.label,
      groupBy: group.groupBy,
      decision: groupDecisions[group.id] || null,
      note: groupNotes[group.id] || null,
      summary: group.summary,
      resourceAddresses: group.resources.map((resource) => resource.address),
    })),
  };
}

function formatExportGroup(group, note = "") {
  const highRisk = group.summary.risk.high;
  const suffix = note ? ` — Note: ${note}` : "";
  return `- \`${group.label}\` — ${group.summary.resourceCount} resource${group.summary.resourceCount === 1 ? "" : "s"} (${highRisk} high risk${highRisk > 0 ? " \u26a0\ufe0f" : ""})${suffix}`;
}

function groupValue(resource, groupBy) {
  if (groupBy === "module") return resource.module || "root";
  if (groupBy === "resourceType") return resource.resourceType || "unknown";
  if (groupBy === "provider") return resource.provider || "unknown";
  return "all";
}

function shortHash(value) {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}
