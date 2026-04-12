export const MODEL_VERSION = "1";

export function emptyNormalizedPlan() {
  return {
    version: MODEL_VERSION,
    metadata: {
      filename: null,
      schemaFilename: null,
      policyFilename: null,
      generatedAt: null,
      terraformVersion: null,
      workspace: null,
      variableValues: {},
    },
    summary: {
      totalResources: 0,
      modulesAffected: 0,
      providersAffected: 0,
      replacements: 0,
      highRisk: 0,
      foundationalResources: 0,
      estimatedCostChanges: 0,
      policyIssues: 0,
      driftLikely: 0,
      reconcileCandidates: 0,
      decisionCounts: {
        "auto-apply": 0,
        "manual-review": 0,
        blocked: 0,
      },
      riskCounts: {
        low: 0,
        medium: 0,
        high: 0,
      },
      actionCounts: {
        create: 0,
        update: 0,
        delete: 0,
        replace: 0,
      },
      byModule: {},
      byProvider: {},
      byType: {},
      byLabel: {},
    },
    graph: {
      nodes: [],
      edges: [],
      clusters: [],
    },
    resources: [],
  };
}
