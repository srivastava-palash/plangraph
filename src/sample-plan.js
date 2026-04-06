export const SAMPLE_PLAN = {
  terraform_version: "1.8.5",
  variables: {
    workspace: {
      value: "staging",
    },
  },
  resource_changes: [
    {
      address: "module.network.aws_security_group.app",
      module_address: "module.network",
      mode: "managed",
      type: "aws_security_group",
      name: "app",
      provider_name: "registry.terraform.io/hashicorp/aws",
      depends_on: ["module.network.aws_vpc.main"],
      change: {
        actions: ["update"],
        before: {
          name: "app-sg",
          description: "app traffic",
          tags: { tier: "networking" },
          ingress: [{ from_port: 443, to_port: 443, cidr_blocks: ["10.0.0.0/8"] }],
        },
        after: {
          name: "app-sg",
          description: "app traffic",
          tags: { tier: "networking" },
          ingress: [
            { from_port: 443, to_port: 443, cidr_blocks: ["10.0.0.0/8"] },
            { from_port: 8443, to_port: 8443, cidr_blocks: ["0.0.0.0/0"] }
          ],
        },
      },
    },
    {
      address: "module.network.aws_vpc.main",
      module_address: "module.network",
      mode: "managed",
      type: "aws_vpc",
      name: "main",
      provider_name: "registry.terraform.io/hashicorp/aws",
      change: {
        actions: ["update"],
        before: {
          cidr_block: "10.0.0.0/16",
          enable_dns_hostnames: true,
        },
        after: {
          cidr_block: "10.0.0.0/16",
          enable_dns_hostnames: true,
          enable_dns_support: true,
        },
      },
    },
    {
      address: "module.compute.aws_autoscaling_group.api",
      module_address: "module.compute",
      mode: "managed",
      type: "aws_autoscaling_group",
      name: "api",
      provider_name: "registry.terraform.io/hashicorp/aws",
      depends_on: ["module.network.aws_security_group.app"],
      change: {
        actions: ["update"],
        before: {
          desired_capacity: 3,
          min_size: 2,
          max_size: 5,
          tags: { team: "compute" },
        },
        after: {
          desired_capacity: 5,
          min_size: 3,
          max_size: 7,
          tags: { team: "compute" },
        },
      },
    },
    {
      address: "module.compute.aws_launch_template.api",
      module_address: "module.compute",
      mode: "managed",
      type: "aws_launch_template",
      name: "api",
      provider_name: "registry.terraform.io/hashicorp/aws",
      depends_on: ["module.network.aws_security_group.app"],
      change: {
        actions: ["delete", "create"],
        before: {
          name: "api-template-v3",
          image_id: "ami-abc123",
          instance_type: "t3.medium",
        },
        after: {
          name: "api-template-v4",
          image_id: "ami-def456",
          instance_type: "t3.large",
        },
      },
    },
    {
      address: "module.data.aws_db_instance.app",
      module_address: "module.data",
      mode: "managed",
      type: "aws_db_instance",
      name: "app",
      provider_name: "registry.terraform.io/hashicorp/aws",
      depends_on: ["module.network.aws_security_group.app", "module.network.aws_subnet_group.db"],
      change: {
        actions: ["create"],
        before: null,
        after: {
          identifier: "app-db",
          engine: "postgres",
          instance_class: "db.m6g.large",
          allocated_storage: 100,
          tags: { tier: "database" },
        },
      },
    },
    {
      address: "module.network.aws_subnet_group.db",
      module_address: "module.network",
      mode: "managed",
      type: "aws_db_subnet_group",
      name: "db",
      provider_name: "registry.terraform.io/hashicorp/aws",
      depends_on: ["module.network.aws_vpc.main"],
      change: {
        actions: ["create"],
        before: null,
        after: {
          name: "db-subnets",
          subnet_ids: ["subnet-1", "subnet-2"],
        },
      },
    },
  ],
};
