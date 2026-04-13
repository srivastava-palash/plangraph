import assert from "node:assert/strict";

import { normalizePlan, parseAndNormalizePlan, parsePolicyConfig } from "../src/parser.js";
import { buildChangeAdvice } from "../src/change-advisor.js";
import { buildReconciliationAdvice } from "../src/reconciliation.js";
import {
  applyGroupDecision,
  buildGuidedReviewExport,
  buildGuidedReviewJson,
  buildReviewStorageKey,
  getEffectiveReviewedResourceIds,
  groupResources,
  reviewSnapshotMatchesPlan,
  createReviewSnapshot,
} from "../src/guided-review.js";

const tests = [
  {
    name: "normalizes mixed actions and replacement counts",
    run() {
      const plan = normalizePlan({
        terraform_version: "1.8.0",
        resource_changes: [
          {
            address: "aws_instance.web",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            depends_on: ["aws_vpc.main"],
            change: { actions: ["create"], before: null, after: { instance_type: "t3.micro" } },
          },
          {
            address: "aws_vpc.main",
            type: "aws_vpc",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["delete", "create"],
              before: { cidr_block: "10.0.0.0/16" },
              after: { cidr_block: "10.1.0.0/16" },
            },
          },
          {
            address: "aws_iam_role.app",
            type: "aws_iam_role",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["delete"],
              before: { name: "app-role" },
              after: null,
            },
          },
        ],
      });

      assert.equal(plan.summary.totalResources, 3);
      assert.equal(plan.summary.actionCounts.create, 1);
      assert.equal(plan.summary.actionCounts.delete, 1);
      assert.equal(plan.summary.actionCounts.replace, 1);
      assert.equal(plan.summary.replacements, 1);
    },
  },
  {
    name: "filters no-op resource changes so summary stays actionable",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_ecs_service.backend",
            type: "aws_ecs_service",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { desired_count: 2 },
              after: { desired_count: 3 },
            },
          },
          {
            address: "aws_cloudwatch_log_group.backend",
            type: "aws_cloudwatch_log_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["no-op"],
              before: { name: "backend" },
              after: { name: "backend" },
            },
          },
        ],
      });

      assert.equal(plan.summary.totalResources, 1);
      assert.equal(plan.resources.some((resource) => resource.address === "aws_cloudwatch_log_group.backend"), false);
    },
  },
  {
    name: "extracts modules labels and downstream dependencies",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.compute.aws_autoscaling_group.api",
            module_address: "module.compute",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            depends_on: ["module.network.aws_security_group.app"],
            change: {
              actions: ["update"],
              before: { desired_capacity: 2 },
              after: { desired_capacity: 4 },
            },
          },
          {
            address: "module.network.aws_security_group.app",
            module_address: "module.network",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { name: "app" },
              after: { name: "app" },
            },
          },
        ],
      });

      const asg = plan.resources.find((resource) => resource.address.includes("autoscaling_group"));
      const sg = plan.resources.find((resource) => resource.address.includes("security_group"));

      assert.deepEqual(asg.labels, ["compute", "scale-like change"]);
      assert.deepEqual(asg.dependencies.upstream, ["module.network.aws_security_group.app"]);
      assert.deepEqual(sg.dependencies.downstream, ["module.compute.aws_autoscaling_group.api"]);
      assert.equal(asg.risk.level, "medium");
      assert.equal(plan.graph.nodes.length, 2);
      assert.equal(plan.graph.edges.length, 1);
      assert.equal(plan.graph.edges[0].type, "explicit_dependency");
    },
  },
  {
    name: "marks incomplete dependencies when references are missing",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_db_instance.app",
            type: "aws_db_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            depends_on: ["aws_subnet_group.db"],
            change: {
              actions: ["create"],
              before: null,
              after: { allocated_storage: 100 },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].dependencies.incomplete, true);
      assert.deepEqual(plan.resources[0].dependencies.missing, ["aws_subnet_group.db"]);
      assert.equal(plan.graph.edges[0].type, "missing_context");
    },
  },
  {
    name: "handles nested modules and large objects without throwing",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.app.module.db.aws_db_instance.main",
            module_address: "module.app.module.db",
            type: "aws_db_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { env: "dev" }, performance_insights_enabled: false },
              after: { tags: { env: "prod" }, performance_insights_enabled: true },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].module, "module.app.module.db");
      assert.equal(plan.resources[0].resourceType, "aws_db_instance");
      assert.ok(plan.resources[0].changedFields.length >= 1);
    },
  },
  {
    name: "enriches changed fields from provider schema and docs links",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_launch_template.api",
            type: "aws_launch_template",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { name: "v1", image_id: "ami-1" },
              after: { name: "v2", image_id: "ami-2" },
            },
          },
        ],
      }, {
        providerSchema: {
          provider_schemas: {
            "registry.terraform.io/hashicorp/aws": {
              resource_schemas: {
                aws_launch_template: {
                  block: {
                    attributes: {
                      name: { description: "Template name", optional: true, force_new: true },
                      image_id: { description: "Machine image", optional: true, force_new: true },
                    },
                  },
                },
              },
            },
          },
        },
      });

      const resource = plan.resources[0];
      assert.equal(resource.fieldMetadata.some((field) => field.forcesReplacement), true);
      assert.match(resource.docs.resourceDocsUrl, /aws\/latest\/docs\/resources\/launch_template/);
      assert.equal(resource.risk.level, "medium");
    },
  },
  {
    name: "detects public ingress as high risk",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_security_group.app",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { ingress: [{ from_port: 443, to_port: 443, cidr_blocks: ["10.0.0.0/8"] }] },
              after: { ingress: [{ from_port: 443, to_port: 443, cidr_blocks: ["0.0.0.0/0"] }] },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].risk.level, "high");
      assert.equal(plan.summary.highRisk, 1);
      assert.equal(plan.resources[0].policyChecks.some((check) => check.severity === "high"), true);
    },
  },
  {
    name: "applies configurable policy rules from json",
    run() {
      const plan = normalizePlan({
        variables: {
          workspace: { value: "prod" },
        },
        resource_changes: [
          {
            address: "aws_db_instance.app",
            type: "aws_db_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform", env: "prod" }, storage_encrypted: false, instance_class: "db.t3.micro" },
              after: { tags: { owner: "platform", env: "prod" }, storage_encrypted: false, instance_class: "db.t3.micro" },
            },
          },
        ],
      }, {
        policyConfig: parsePolicyConfig(JSON.stringify({
          includeDefaults: false,
          rules: [
            { type: "required-true", field: "storage_encrypted", resourceTypes: ["aws_db_instance"], severity: "high" },
            { type: "forbidden-values", field: "instance_class", values: ["db.t3.micro"], workspaces: ["prod"], severity: "medium" },
          ],
        })),
      });

      assert.equal(plan.resources[0].policyChecks.length, 2);
      assert.equal(plan.resources[0].policyChecks.every((check) => check.source === "config"), true);
      assert.equal(plan.resources[0].reviewDecision.decision, "blocked");
    },
  },
  {
    name: "parses simple yaml policy config",
    run() {
      const config = parsePolicyConfig(`
includeDefaults: false
rules:
  - type: required-tags
    tags: [owner, env, service]
    severity: medium
  - type: disallow-action
    actions: [delete]
    workspaces: [prod]
    severity: high
      `, "policy.yaml");

      assert.equal(config.includeDefaults, false);
      assert.equal(config.rules.length, 2);
      assert.deepEqual(config.rules[0].tags, ["owner", "env", "service"]);
      assert.deepEqual(config.rules[1].actions, ["delete"]);
    },
  },
  {
    name: "applies annotation rules for ownership and runbooks",
    run() {
      const plan = normalizePlan({
        variables: {
          workspace: { value: "prod" },
        },
        resource_changes: [
          {
            address: "aws_db_instance.app",
            type: "aws_db_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform", env: "prod", service: "billing" }, storage_encrypted: true },
              after: { tags: { owner: "platform", env: "prod", service: "billing" }, storage_encrypted: true },
            },
          },
        ],
      }, {
        policyConfig: parsePolicyConfig(JSON.stringify({
          rules: [
            {
              type: "annotate",
              resourceTypes: ["aws_db_instance"],
              team: "database-platform",
              runbook: "https://internal.example/runbooks/db",
              rollbackNotes: "Restore from latest snapshot before retry.",
              serviceImpactTags: ["stateful", "customer-data"],
            },
          ],
        })),
      });

      const resource = plan.resources[0];
      assert.equal(resource.operationalContext.owner, "platform");
      assert.equal(resource.operationalContext.team, "database-platform");
      assert.equal(resource.operationalContext.runbook, "https://internal.example/runbooks/db");
      assert.match(resource.operationalContext.rollbackNotes, /snapshot/);
      assert.deepEqual(resource.operationalContext.serviceImpactTags.sort(), ["billing", "customer-data", "stateful"]);
    },
  },
  {
    name: "derives cost capacity and change-driver signals",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_autoscaling_group.api",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { desired_capacity: 2, tags: { owner: "platform", env: "dev" } },
              after: { desired_capacity: 5, tags: { owner: "platform", env: "dev" } },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      assert.equal(resource.costInsights.estimatedChange, "increase");
      assert.equal(resource.capacityInsights.hasCapacityChange, true);
      assert.equal(resource.changeDriver.classification, "config-driven");
      assert.equal(plan.summary.estimatedCostChanges, 1);
    },
  },
  {
    name: "flags missing tags and drift-like tag-only changes",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_instance.web",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform" } },
              after: { tags: { owner: "platform", managed_by: "external" } },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      assert.equal(resource.changeDriver.classification, "drift-likely");
      assert.equal(resource.policyChecks.some((check) => /env/.test(check.message)), true);
      assert.equal(plan.summary.driftLikely, 1);
      assert.ok(plan.summary.policyIssues >= 1);
    },
  },
  {
    name: "marks added live-only fields as reconciliation candidates",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.backend_django.aws_ecs_service.backend",
            module_address: "module.backend_django",
            type: "aws_ecs_service",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { load_balancer: [] },
              after: {
                load_balancer: [
                  {
                    container_name: "nginx",
                    container_port: 4201,
                    target_group_arn: "arn:blue",
                  },
                ],
              },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      assert.equal(resource.reconciliation.candidate, true);
      assert.deepEqual(resource.reconciliation.candidateFields, ["load_balancer"]);
      assert.equal(plan.summary.reconcileCandidates, 1);
    },
  },
  {
    name: "builds stable graph clusters for nested modules and repeated types",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.app.aws_instance.a",
            module_address: "module.app",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { instance_type: "t3.small" }, after: { instance_type: "t3.medium" } },
          },
          {
            address: "module.app.aws_instance.b",
            module_address: "module.app",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { instance_type: "t3.small" }, after: { instance_type: "t3.medium" } },
          },
          {
            address: "module.app.module.db.aws_db_instance.main",
            module_address: "module.app.module.db",
            type: "aws_db_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { allocated_storage: 100 } },
          },
        ],
      });

      const appCluster = plan.graph.clusters.find((cluster) => cluster.id === "module.app::aws_instance");
      const dbCluster = plan.graph.clusters.find((cluster) => cluster.id === "module.app.module.db::aws_db_instance");

      assert.equal(appCluster.size, 2);
      assert.equal(dbCluster.size, 1);
    },
  },
  {
    name: "groups resources by module resource type and provider",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.network.aws_security_group.app",
            module_address: "module.network",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { name: "app" } },
          },
          {
            address: "module.compute.aws_instance.web",
            module_address: "module.compute",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { instance_type: "t3.small" }, after: { instance_type: "t3.medium" } },
          },
          {
            address: "azurerm_resource_group.rg",
            type: "azurerm_resource_group",
            provider_name: "registry.terraform.io/hashicorp/azurerm",
            change: { actions: ["create"], before: null, after: { name: "rg-app" } },
          },
        ],
      });

      assert.deepEqual(groupResources(plan.resources, "module").map((group) => group.label), ["module.compute", "module.network", "root"]);
      assert.deepEqual(groupResources(plan.resources, "resourceType").map((group) => group.label), ["aws_instance", "aws_security_group", "azurerm_resource_group"]);
      assert.deepEqual(groupResources(plan.resources, "provider").map((group) => group.label), ["aws", "azurerm"]);
    },
  },
  {
    name: "summarizes grouped risk and action counts accurately",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.compute.aws_autoscaling_group.api",
            module_address: "module.compute",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { desired_capacity: 2 }, after: { desired_capacity: 4 } },
          },
          {
            address: "module.compute.aws_security_group.open",
            module_address: "module.compute",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { ingress: [{ cidr_blocks: ["10.0.0.0/8"] }] }, after: { ingress: [{ cidr_blocks: ["0.0.0.0/0"] }] } },
          },
          {
            address: "module.compute.aws_iam_role.app",
            module_address: "module.compute",
            type: "aws_iam_role",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { name: "app-role" } },
          },
        ],
      });

      const group = groupResources(plan.resources, "module")[0];
      assert.equal(group.summary.resourceCount, 3);
      assert.equal(group.summary.actions.create, 1);
      assert.equal(group.summary.actions.update, 2);
      assert.equal(group.summary.risk.high, 1);
      assert.equal(group.summary.risk.high + group.summary.risk.medium + group.summary.risk.low, 3);
      assert.ok(group.summary.risk.medium >= 1);
    },
  },
  {
    name: "builds stable review storage keys and validates plan snapshots",
    run() {
      const planA = normalizePlan({
        resource_changes: [
          {
            address: "aws_instance.web",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { instance_type: "t3.micro" } },
          },
        ],
      }, { filename: "plan-a.json" });
      const planB = normalizePlan({
        resource_changes: [
          {
            address: "aws_instance.api",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { instance_type: "t3.micro" } },
          },
        ],
      }, { filename: "plan-b.json" });

      assert.equal(buildReviewStorageKey(planA), buildReviewStorageKey(planA));
      assert.notEqual(buildReviewStorageKey(planA), buildReviewStorageKey(planB));

      const snapshot = createReviewSnapshot(planA, ["aws_instance.web"], { "module:root": "approved" }, { "module:root": "already reviewed" });
      assert.deepEqual(snapshot.reviewedResourceAddresses, ["aws_instance.web"]);
      assert.equal(snapshot.groupNotes["module:root"], "already reviewed");
      assert.equal(reviewSnapshotMatchesPlan(snapshot, planA), true);
      assert.equal(reviewSnapshotMatchesPlan(snapshot, planB), false);
    },
  },
  {
    name: "formats guided review export markdown",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.network.aws_vpc.main",
            module_address: "module.network",
            type: "aws_vpc",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { cidr_block: "10.0.0.0/16" } },
          },
          {
            address: "module.compute.aws_autoscaling_group.api",
            module_address: "module.compute",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { desired_capacity: 2 }, after: { desired_capacity: 4 } },
          },
        ],
      }, { filename: "plan.json" });

      const groups = groupResources(plan.resources, "module");
      const markdown = buildGuidedReviewExport(plan, groups, {
        "module:module.network": "approved",
        "module:module.compute": "skipped",
      }, {
        "module:module.compute": "needs service-owner follow-up",
      });

      assert.match(markdown, /## Terraform Plan Review — plan\.json/);
      assert.match(markdown, /### Approved/);
      assert.match(markdown, /`module\.network`/);
      assert.match(markdown, /### Skipped \(needs follow-up\)/);
      assert.match(markdown, /`module\.compute`/);
      assert.match(markdown, /needs service-owner follow-up/);
    },
  },
  {
    name: "formats guided review export json with decisions notes and progress",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.network.aws_vpc.main",
            module_address: "module.network",
            type: "aws_vpc",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { cidr_block: "10.0.0.0/16" } },
          },
          {
            address: "module.compute.aws_autoscaling_group.api",
            module_address: "module.compute",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["update"], before: { desired_capacity: 2 }, after: { desired_capacity: 4 } },
          },
        ],
      }, { filename: "plan.json" });

      const groups = groupResources(plan.resources, "module");
      const exported = buildGuidedReviewJson(plan, groups, {
        "module:module.network": "approved",
        "module:module.compute": "skipped",
      }, {
        "module:module.compute": "waiting on capacity sign-off",
      }, "module");

      assert.equal(exported.groupBy, "module");
      assert.deepEqual(exported.progress, { approved: 1, skipped: 1, unreviewed: 0, total: 2 });
      assert.equal(exported.groups.length, 2);
      assert.equal(exported.groups.find((group) => group.id === "module:module.compute").note, "waiting on capacity sign-off");
      assert.deepEqual(exported.groups.find((group) => group.id === "module:module.network").resourceAddresses, ["module.network.aws_vpc.main"]);
    },
  },
  {
    name: "group approval makes all group resources effectively reviewed",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.compute.aws_instance.web",
            module_address: "module.compute",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { instance_type: "t3.micro" } },
          },
          {
            address: "module.compute.aws_security_group.app",
            module_address: "module.compute",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { name: "app" } },
          },
        ],
      });

      const groups = groupResources(plan.resources, "module");
      const decisions = applyGroupDecision({}, groups[0].id, "approved");
      const effective = getEffectiveReviewedResourceIds([], groups, decisions);

      assert.equal(effective.size, 2);
      assert.ok(effective.has(plan.resources[0].address));
      assert.ok(effective.has(plan.resources[1].address));
    },
  },
  {
    name: "clearing group approval does not reset individually reviewed resources",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.compute.aws_instance.web",
            module_address: "module.compute",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { instance_type: "t3.micro" } },
          },
          {
            address: "module.compute.aws_security_group.app",
            module_address: "module.compute",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { name: "app" } },
          },
        ],
      });

      const groups = groupResources(plan.resources, "module");
      let decisions = applyGroupDecision({}, groups[0].id, "approved");
      decisions = applyGroupDecision(decisions, groups[0].id, "approved");
      const effective = getEffectiveReviewedResourceIds([plan.resources[0].address], groups, decisions);

      assert.equal(effective.size, 1);
      assert.ok(effective.has(plan.resources[0].address));
      assert.equal(effective.has(plan.resources[1].address), false);
    },
  },
  {
    name: "builds why-it-exists advice and draft patch from terraform source",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_efs_file_system.shared",
            type: "aws_efs_file_system",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: { actions: ["create"], before: null, after: { encrypted: true } },
          },
          {
            address: "aws_efs_mount_target.shared_a",
            type: "aws_efs_mount_target",
            provider_name: "registry.terraform.io/hashicorp/aws",
            depends_on: ["aws_efs_file_system.shared"],
            change: { actions: ["create"], before: null, after: { subnet_id: "subnet-1" } },
          },
        ],
      });

      const advice = buildChangeAdvice(plan, [
        {
          filename: "storage.tf",
          content: `resource "aws_efs_file_system" "shared" {\n  encrypted = true\n}\n\nresource "aws_efs_mount_target" "shared_a" {\n  file_system_id = aws_efs_file_system.shared.id\n}`,
        },
      ]);

      const efs = plan.resources.find((resource) => resource.address === "aws_efs_file_system.shared");
      assert.match(advice[efs.id].whyItExists[0], /storage\.tf/);
      assert.equal(advice[efs.id].collateral[0].address, "aws_efs_mount_target.shared_a");
      assert.match(advice[efs.id].draftPatch.patch, /aws_efs_file_system/);
    },
  },
  {
    name: "traces module inputs into changed module resources when local module source is loaded",
    run() {
      const plan = normalizePlan({
        variables: {
          instance_type: { value: "t3.large" },
          desired_capacity: { value: 4 },
        },
        resource_changes: [
          {
            address: "module.compute.aws_launch_template.api",
            module_address: "module.compute",
            type: "aws_launch_template",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { instance_type: "t3.medium" },
              after: { instance_type: "t3.large" },
            },
          },
          {
            address: "module.compute.aws_autoscaling_group.api",
            module_address: "module.compute",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { desired_capacity: 2 },
              after: { desired_capacity: 4 },
            },
          },
        ],
      });

      const advice = buildChangeAdvice(plan, [
        {
          filename: "main.tf",
          content: `module "compute" {\n  source = "./modules/compute"\n  instance_type = var.instance_type\n  desired_capacity = var.desired_capacity\n}`,
        },
        {
          filename: "modules/compute/main.tf",
          content: `resource "aws_launch_template" "api" {\n  instance_type = var.instance_type\n}\n\nresource "aws_autoscaling_group" "api" {\n  desired_capacity = var.desired_capacity\n}`,
        },
      ]);

      const launchTemplate = plan.resources.find((resource) => resource.address === "module.compute.aws_launch_template.api");
      const autoscaling = plan.resources.find((resource) => resource.address === "module.compute.aws_autoscaling_group.api");

      assert.equal(advice[launchTemplate.id].moduleInputTrace.status, "traced");
      assert.deepEqual(
        advice[launchTemplate.id].moduleInputTrace.traces.map((trace) => [trace.inputName, trace.resourceField, trace.resolvedValue]),
        [["instance_type", "instance_type", "t3.large"]]
      );
      assert.deepEqual(
        advice[autoscaling.id].moduleInputTrace.traces.map((trace) => [trace.inputName, trace.resourceField, trace.resolvedValue]),
        [["desired_capacity", "desired_capacity", 4]]
      );
      assert.match(advice[launchTemplate.id].whyItExists.at(-1), /instance_type/);
    },
  },
  {
    name: "builds reconciliation patch for simple root attributes",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_autoscaling_group.api",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { desired_capacity: 2 },
              after: { desired_capacity: 5 },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      const reconciliation = buildReconciliationAdvice(resource, [
        {
          filename: "compute.tf",
          content: `resource "aws_autoscaling_group" "api" {\n  desired_capacity = 2\n}`,
        },
      ], ["desired_capacity"]);

      assert.equal(reconciliation.patch.filename, "compute.tf");
      assert.equal(reconciliation.patch.appliedFields[0], "desired_capacity");
      assert.match(reconciliation.patch.snippet, /desired_capacity = 5/);
      assert.match(reconciliation.patch.preview, /desired_capacity = 5/);
      assert.equal(reconciliation.copy.status, "ready");
      assert.equal(reconciliation.destination.line, 1);
    },
  },
  {
    name: "formats copy-ready reconciliation output as hcl for maps and lists",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_instance.web",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { env: "dev" }, security_groups: ["sg-1"] },
              after: { tags: { env: "prod", owner: "platform" }, security_groups: ["sg-1", "sg-2"] },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      const reconciliation = buildReconciliationAdvice(resource, [
        {
          filename: "compute.tf",
          content: `resource "aws_instance" "web" {\n  tags = {\n    env = "dev"\n  }\n  security_groups = ["sg-1"]\n}`,
        },
      ], ["tags", "security_groups"]);

      assert.equal(reconciliation.copy.status, "ready");
      assert.match(reconciliation.copy.text, /tags = \{\n\s+env = "prod"\n\s+owner = "platform"\n\}/);
      assert.match(reconciliation.copy.text, /security_groups = \[\n\s+"sg-1",\n\s+"sg-2"\n\]/);
    },
  },
  {
    name: "refuses unsafe reconciliation for nested fields or module-managed resources",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.compute.aws_instance.web",
            module_address: "module.compute",
            type: "aws_instance",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { env: "dev" } },
              after: { tags: { env: "prod" } },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      const reconciliation = buildReconciliationAdvice(resource, [
        {
          filename: "main.tf",
          content: `module "compute" {\n  source = "./modules/compute"\n}`,
        },
      ], ["tags.env"]);

      assert.equal(reconciliation.safeToApply, false);
      assert.match(reconciliation.patch.reason, /module-managed|Matching root resource block was not found/);
      assert.match(reconciliation.patch.snippet, /could not be generated/i);
      assert.notEqual(reconciliation.copy.status, "ready");
    },
  },
  {
    name: "refuses copy-ready reconciliation when source assignment is expression-based",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_autoscaling_group.api",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { desired_capacity: 2 },
              after: { desired_capacity: 5 },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      const reconciliation = buildReconciliationAdvice(resource, [
        {
          filename: "compute.tf",
          content: `resource "aws_autoscaling_group" "api" {\n  desired_capacity = var.desired_capacity\n}`,
        },
      ], ["desired_capacity"]);

      assert.equal(reconciliation.safeToApply, false);
      assert.equal(reconciliation.copy.status, "manual");
      assert.match(reconciliation.copy.blockers.join(" "), /expression-based/i);
    },
  },
  {
    name: "expands nested module-managed drift and suggests likely module inputs",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "module.backend_django.aws_ecs_service.backend",
            module_address: "module.backend_django",
            type: "aws_ecs_service",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: {
                load_balancer: [],
              },
              after: {
                load_balancer: [
                  {
                    container_name: "constrafor-sandbox-nginx",
                    container_port: 4201,
                    target_group_arn: "arn:blue",
                    advanced_configuration: {
                      alternate_target_group_arn: "arn:green",
                      production_listener_rule: "arn:rule",
                      role_arn: "arn:role",
                    },
                  },
                ],
              },
            },
          },
        ],
      });

      const resource = plan.resources[0];
      const reconciliation = buildReconciliationAdvice(resource, [
        {
          filename: "services.tf",
          content: `module "backend_django" {\n  source = "./modules/backend-django"\n  backend_target_group_arn = aws_lb_target_group.blue.arn\n  backend_green_target_group_arn = aws_lb_target_group.green.arn\n  production_listener_rule_arn = aws_lb_listener_rule.blue.arn\n  ecs_deployment_role_arn = aws_iam_role.bg.arn\n}`,
        },
      ], ["load_balancer"]);

      assert.equal(reconciliation.safeToApply, false);
      assert.equal(reconciliation.strategy.target, "module-call");
      assert.ok(reconciliation.nestedChanges.some((item) => item.path.includes("load_balancer[0].container_name")));
      assert.ok(reconciliation.nestedChanges.some((item) => item.path.includes("advanced_configuration.production_listener_rule")));
      assert.ok(reconciliation.candidateInputs.some((item) => item.name.includes("target_group")));
      assert.match(reconciliation.patch.preview, /Likely module inputs to inspect/);
    },
  },
  {
    name: "classifies high-risk changes as blocked for approval workflows",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_security_group.app",
            type: "aws_security_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform", env: "prod" }, ingress: [{ cidr_blocks: ["10.0.0.0/8"] }] },
              after: { tags: { owner: "platform", env: "prod" }, ingress: [{ cidr_blocks: ["0.0.0.0/0"] }] },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].reviewDecision.decision, "blocked");
      assert.equal(plan.summary.decisionCounts.blocked, 1);
    },
  },
  {
    name: "classifies low-risk changes as auto-apply candidates",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_s3_bucket_logging.logs",
            type: "aws_s3_bucket_logging",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform", env: "dev" }, target_prefix: "old/" },
              after: { tags: { owner: "platform", env: "dev" }, target_prefix: "new/" },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].reviewDecision.decision, "auto-apply");
      assert.equal(plan.summary.decisionCounts["auto-apply"], 1);
    },
  },
  {
    name: "classifies medium-risk capacity changes as manual review",
    run() {
      const plan = normalizePlan({
        resource_changes: [
          {
            address: "aws_autoscaling_group.api",
            type: "aws_autoscaling_group",
            provider_name: "registry.terraform.io/hashicorp/aws",
            change: {
              actions: ["update"],
              before: { tags: { owner: "platform", env: "prod" }, desired_capacity: 2 },
              after: { tags: { owner: "platform", env: "prod" }, desired_capacity: 4 },
            },
          },
        ],
      });

      assert.equal(plan.resources[0].reviewDecision.decision, "manual-review");
      assert.equal(plan.summary.decisionCounts["manual-review"], 1);
    },
  },
  {
    name: "throws clear errors for invalid and unsupported json input",
    run() {
      assert.throws(
        () => parseAndNormalizePlan("{bad json"),
        /Invalid JSON/
      );

      assert.throws(
        () => parseAndNormalizePlan(JSON.stringify({ foo: "bar" })),
        /Missing resource_changes/
      );

      assert.throws(
        () => parsePolicyConfig("rules: ["),
        /policy config/
      );
    },
  },
];

let failures = 0;

for (const test of tests) {
  try {
    test.run();
    console.log(`PASS ${test.name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${test.name}`);
    console.error(error.stack);
  }
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exit(1);
}

console.log(`\n${tests.length} test(s) passed.`);
