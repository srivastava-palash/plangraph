export const SAMPLE_PROVIDER_SCHEMA = {
  provider_schemas: {
    "registry.terraform.io/hashicorp/aws": {
      resource_schemas: {
        aws_security_group: {
          block: {
            attributes: {
              description: { description: "Security group description", optional: true },
              ingress: { description: "Ingress rules for the security group", optional: true },
              tags: { description: "Map of tags for the resource", optional: true },
            },
          },
        },
        aws_autoscaling_group: {
          block: {
            attributes: {
              desired_capacity: { description: "Number of EC2 instances that should be running", optional: true },
              min_size: { description: "Minimum size of the group", optional: true },
              max_size: { description: "Maximum size of the group", optional: true },
            },
          },
        },
        aws_launch_template: {
          block: {
            attributes: {
              image_id: { description: "AMI to use for instances", optional: true, force_new: true },
              instance_type: { description: "EC2 instance type", optional: true },
              name: { description: "Launch template name", optional: true, force_new: true },
            },
          },
        },
        aws_db_instance: {
          block: {
            attributes: {
              allocated_storage: { description: "Storage size in gibibytes", optional: true },
              engine: { description: "Database engine to use", optional: true, force_new: true },
              instance_class: { description: "Database instance size class", optional: true },
            },
          },
        },
      },
    },
  },
};
