# Security

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability, leaked secret,
or unsafe plugin behavior. Use this repository's
[private security advisory form](https://github.com/tonyloehr/community-plugins/security/advisories/new).
If that form is unavailable, open a public issue containing only “Security
contact requested”—no technical details—and a maintainer will arrange a private
channel.

Include:

- the affected plugin and version or commit;
- a minimal reproduction;
- expected and observed behavior;
- possible impact and any safe mitigation;
- whether credentials, customer data, or external systems may be involved.

Do not include real tokens, credentials, customer data, or private URLs in a
report. Redact them before sharing.

## Supported scope

CDE maintainers triage reports for the current `main` branch and the latest
published version of each plugin in this marketplace on a best-effort basis.
Older versions may be fixed only by upgrading. This repository has no
guaranteed security response or remediation timeframe.

Plugin authors should document capabilities, authentication, external
endpoints, and data boundaries in each plugin README and manifest. A plugin
must not silently broaden those boundaries in a routine update.

## Required security review

Reviewers must inspect executable code, skills, hooks, setup commands, and
dependency changes, including install-time behavior. For each plugin, identify
the commands it can execute, files it can read or write, and all off-machine
destinations and the data sent to them. Review credential handling, secret
storage and redaction, and the permissions and failure behavior of each
operation.

All required security checks must pass before merge. Automated scans alone
cannot establish that a plugin is safe. See the
[review checklist](docs/review-and-publish.md).

## Code-owner approval

Require a successful `codeownerous` status from the Tempest GitHub App on
the current revision for every PR. A missing, pending or failed status blocks
merge. A reviewer assignment or a similarly named check cannot satisfy it.

Require a human CDE maintainer listed in [OWNERS](OWNERS), other than the
author, to approve the latest revision unless **all** of the following hold.

- Tempest approved that exact revision under the trusted base policy. Every
  changed path is active in [OWNERS](OWNERS) and one explicitly authorized
  low-risk category in [TEMPEST_REVIEW](TEMPEST_REVIEW) covers the full diff.
- Security reviewers have authorized Tempest to satisfy code-owner review
  for that category. Independent controls enforce identity, scope and evidence
  requirements, and the repository's merge rules accept the approval.

If any condition is uncertain, require human review. Changes to review policy,
ownership or security controls always need a human. Neither review route
waives CLA, CI, fork workflow authorization, release checks or branch protection.
Tempest never merges or publishes changes.
