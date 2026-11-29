# Webex Contact Center Flow CI/CD Demo

Sample code for a Cisco Live Flow Designer session. GitHub Actions detects new and changed FlowV2 JSON definitions on `main`, publishes only those flows to DEV, and promotes the same commit and flow list to PROD after approval.

```mermaid
flowchart LR
    A[VS Code<br/>Edit the welcome prompt] -->|Push branch| B[GitHub pull request<br/>Check flow JSON]
    B -->|Merge to main| C[GitHub Actions<br/>Plan only new and changed flows]
    C -->|Exact commit and flow list| D[Webex CC DEV<br/>Publish Dev label]
    D -->|Call DEV number| E{Approve PROD in GitHub}
    E -->|Same commit and PROD credentials| F[Webex CC PROD demo tenant<br/>Publish Live label]
    F -->|Call PROD demo number| G[Hear the released prompt]
```

| File | Purpose |
| --- | --- |
| [`flows/order-status.flow.json`](flows/order-status.flow.json) | Start → play a welcome message → disconnect. Change `WelcomeMessage.properties.prompt.text` on stage. |
| [GitHub Actions workflow](../../.github/workflows/flow-cicd.yml) | Checks pull requests and runs the DEV and PROD jobs with the same release plan. |
| [`scripts/catalog.mjs`](scripts/catalog.mjs) | Compares the Git versions of the managed flows and records the selected files and commit. |
| [`scripts/flow.mjs`](scripts/flow.mjs) | Checks the selected graphs and calls the Webex validate, draft, publish, and readback APIs. |
| [`docs/setup.md`](docs/setup.md) | GitHub configuration, Webex tenant setup, first deployment, and troubleshooting. |
| [`docs/demo.md`](docs/demo.md) | Live walkthrough and recovery steps. |

The sample uses text to speech to keep the first release independent of queue IDs and uploaded audio. See the [setup guide](docs/setup.md) for adding tenant-specific resources. Run `node demos/flow-cicd/scripts/flow.mjs check` from the repository root to check the JSON locally. Use a current Node.js LTS release.

Add managed definitions as `*.flow.json` under [`flows/`](flows/). Keep a stable, unique Webex flow name in each file. The workflow resolves that name independently in each tenant. The manual DEV workflow can also select `dbokatov_cidc` or `dbokatov_cicd2` from this directory.

The sample requires Flow Orchestration API access in both tenants. Confirm the Play Message input schema and TTS settings in each tenant before your live demo. See the [Webex Flow Orchestration guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration) and the [published Webex Contact Center API specification](https://github.com/webex/webex-openapi-specs/blob/main/public-spec/webex-contact-center.json).
