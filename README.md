<div align="center">
  <img src="assets/aegis-banner.svg" width="100%" alt="AEGIS - repository readiness / public metadata. Original silver and crimson shield illustration.">
  <h3>Inspect the evidence. Prepare the release.</h3>
  <p>A local-first GitHub REST API integration for reviewing the publicly observable hygiene of a repository and keeping a practical maintenance checklist.</p>
  <p><code>JavaScript</code> &nbsp; <code>Node.js</code> &nbsp; <code>GitHub REST API</code> &nbsp; <code>Read-only</code> &nbsp; <code>MIT</code></p>
</div>

---

## What is AEGIS?

AEGIS derives its name from the protective shield of Greek mythology. It is a focused developer workbench for reviewing repository metadata and conventional project-maintenance artifacts before a release or a handoff.

Enter a public GitHub repository and click **Analyze**. AEGIS requests documented public REST API resources, summarizes what was actually observed, links to evidence, and suggests a manual review checklist. It does not inspect application source code for vulnerabilities or assign a security score.

## The dashboard

<img src="assets/dashboard-preview.jpg" width="100%" alt="Actual AEGIS dashboard showing the clearly marked fictional demonstration and repository-readiness cards">

<details>
<summary><strong>View the evidence and recommendations workspace</strong></summary>

<img src="assets/evidence-preview.jpg" width="100%" alt="Actual AEGIS evidence workbench showing the fictional eight checks, their individual statuses and recommended next steps">

</details>

*Actual local-browser render using the built-in fictional example. No public repository is represented in the demonstration.*

| Capability | What it does |
| :--- | :--- |
| **Public repository lookup** | Reads public repository metadata, its default branch and selected directory filenames plus latest-release metadata. |
| **Evidence-backed hygiene** | Review conventional README, license, security policy, contribution guide, test and workflow indicators. Results include their checked scope and source links. |
| **Release readiness** | Shows archived/disabled state and latest eligible published release, when available. It does not infer deployment or CI success. |
| **Transparent status** | Distinguishes observed, not observed in the inspected scope, unknown, and not applicable. A directory marker is not proof of implementation quality. |
| **Maintainership checklist** | Select relevant follow-up checks, keep your review in this session and export a user-initiated local JSON snapshot if desired. |
| **Bounded API access** | Explicit requests only; supports cancellation, response bounds, timeout, and GitHub rate-limit/error states. |

## Run locally

Requires **Node.js 20 or newer** and a modern browser. There are no npm dependencies, external fonts, API keys, GitHub login or backend account requirements.

```bash
git clone https://github.com/Rivalic/aegis.git
cd aegis
npm start
```

Open **http://127.0.0.1:4175**. Use the exact numeric loopback address printed by the server; other Host headers are rejected. Set another local port with `node server.mjs 4180`.

The fictional demo is available without network access. To retrieve live evidence, enter an explicit public repository such as `Rivalic/argos` and press **Analyze**. A network connection to GitHub is required for live analysis.

## What the integration checks

AEGIS uses documented GitHub REST API **GET** requests only (API version `2026-03-10`), with at most five calls per explicit analysis:

1. [Get a repository](https://docs.github.com/en/rest/repos/repos#get-a-repository): verifies that public metadata is available and records the default branch, archive/disabled flags and API-reported license information.
2. [Get repository content](https://docs.github.com/en/rest/repos/contents#get-repository-content): requests only the root directory on the explicit default branch. When the response identifies conventional `.github` or `docs` directories with valid tree SHAs, [Get a tree](https://docs.github.com/en/rest/git/trees#get-a-tree) reads each pinned nonrecursive tree. This avoids requesting a file if a path changes concurrently. Only filenames/type markers are used; no file contents, blob requests, download URLs or arbitrary nested traversal.
3. [Get the latest release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release): reads an eligible published release tag, date and source link. Drafts and prereleases are excluded by this endpoint. A 404 here means no latest eligible release was returned, not necessarily no tags or prior prereleases.

Public requests do not need authentication. Current [GitHub REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) include an unauthenticated primary quota of 60 requests per hour per originating IP, subject to GitHub's additional limits. A displayed quota can be unavailable if the browser cannot see the relevant response headers. There is no automatic retry or polling. Manual Retry is available only while the failed or cancelled target still matches the visible repository input; editing the target requires a new explicit Analyze action.

### Reading the statuses

- **Observed:** a relevant public metadata field or conventional filename/directory marker was present in the inspected scope.
- **Not observed:** the evidence marker was absent from the explicitly inspected scope; another path, organization-wide policy, or external system may still supply it.
- **Unknown:** the relevant public evidence could not be retrieved completely. Missing, forbidden, truncated, or invalid responses do not become a definitive absence.
- **Not applicable:** a check does not currently apply based on available repository metadata.

The results are not a vulnerability scan, compliance audit, dependency review, CI run, or security certification. The app does not establish the content, correctness, policy effectiveness or execution status of discovered files/directories. Review the linked repository before making a release decision.

## Privacy and application boundaries

The local Node server only serves explicitly allowed static application files over numeric loopback. It has no API proxy, account connection, arbitrary file read, remote fetch or write endpoint. A strict Content Security Policy permits browser API calls only to `https://api.github.com`.

- The initial demo makes no API requests.
- Clicking **Analyze** sends the entered public owner/repository to GitHub from the browser. GitHub receives those requests and your network address under its own [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- No login, PAT, OAuth client, application secret, private repository access, repository cloning, raw file downloads or repository changes are used.
- The integration uses only bounded public metadata and directory marker data; it does not retain raw response payloads, credentials, release bodies, contributor identities or arbitrary file contents in its analysis.
- Results and checklist selections are held in browser memory for the current session. Local JSON export happens only on user action. No analytics, cookies, persistent application storage, background service or automatic data upload.

## Architecture

```text
Explicit Analyze action
  -> validate owner/repository
  -> bounded, read-only requests to fixed GitHub REST API origin
  -> reduce public metadata into source-linked evidence
  -> status filters / manual review checklist
  -> optional local JSON download

Node loopback server -> allowlisted static UI files only
```

- `engine.mjs`: input validation, bounded requests, public metadata reduction, status logic, fictional demonstration.
- `app.mjs`: interaction, result presentation, cancellation and export.
- `server.mjs`: exact Host and static path allowlist, restrictive browser policy.
- `tests/`: deterministic mocked API coverage and real local-server tests.

## Test

```bash
npm test
```

The 38-test automated suite (35 validation/mocked API tests and 3 real loopback server tests) uses no credentials or live GitHub API requests. Tests cover input validation, pinned tree reads, incomplete evidence, rate limits, cancellation, redirects, response bounds and strict local server paths.

Browser verification also exercised real public metadata requests to ARGOS and NOESIS, each using three GET requests, initial demo without API calls, safe filters, checklist, user-initiated export, synthetic error/cancel flows, responsive widths and no persistent application storage.

For ordinary app defects or feature requests, use this repository's Issues tab. Do not post tokens, real private repository content, or sensitive security details in a public issue.

## License

Original AEGIS source and artwork are released under the [MIT License](LICENSE). GitHub is a third-party service; this independent application is not affiliated with, endorsed by, or a security certification from GitHub.
