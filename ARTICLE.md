# Reviewing Terraform Plans Without Reading Walls of Text

Terraform plans are accurate, but they are not always easy to review. Once a plan gets large, the output becomes a long stream of creates, updates, replacements, and deletes that is difficult to scan quickly. Reviewers end up doing extra work just to answer basic questions: what changed, what is risky, and what could break downstream.

That is the problem `viewtfplan` is trying to solve.

`viewtfplan` is a local UI for reviewing large `terraform show -json` outputs. Instead of reading raw plan text line by line, you load the JSON into the app and get a clearer review surface with summary cards, risk signals, filters, dependency context, policy checks, and exportable review artifacts.

![Screenshot suggestion: App landing view with upload panel]

The biggest value is speed. The app turns raw Terraform data into something a reviewer can triage fast. You can see action counts, replacements, high-risk resources, affected modules, and approval-oriented decisions like `auto-apply`, `manual-review`, or `blocked`. That makes it much easier to focus on the changes that actually need attention.

The resource table is also designed for real review workflows. Instead of treating every resource equally, you can filter by action, module, provider, label, or decision and sort by risk. That means you can quickly isolate the dangerous parts of a plan, such as replacements, networking changes, or blocked resources.

![Screenshot suggestion: Summary cards and filtered resource table]

One of the strongest aspects of the project is that it stays local-first. Plan files, provider schema files, policy configs, and Terraform folders are processed in the browser session instead of being shipped to a backend. For infrastructure teams, that matters. Terraform plans often contain sensitive operational details, so a review tool should improve visibility without creating a new data exposure problem.

`viewtfplan` also goes beyond simple rendering. If you upload a Terraform folder, it can help explain why a resource exists, where it likely comes from, what depends on it, and what collateral changes may follow. If you load provider schema data, the app can enrich field-level details and replacement hints. If you load policy rules, it can flag issues directly in the review flow instead of leaving everything to CI.

The dependency diagram adds another useful layer. It helps reviewers understand blast radius visually, especially for foundational resources and high-risk changes, without forcing them to reconstruct dependencies manually from plan output.

![Screenshot suggestion: Dependency diagram focused on a high-risk resource]

What makes `viewtfplan` useful is not just that it displays Terraform JSON in a browser. It organizes plan data around review decisions. For teams dealing with large infrastructure changes, that is the real improvement: less time parsing text, more time making clear approval decisions.
