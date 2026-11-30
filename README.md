# Cisco Live Webex Contact Center Flow Designer Demos

Sample flows and walkthroughs for the Cisco Live Flow Designer session.

| Demo | What it shows |
| --- | --- |
| [Webex CC Flow CI/CD](demos/wxcc-flows-ci-cd/) | Edit a voice flow in VS Code, check it in a GitHub pull request, and promote the same commit through DEV and PROD demo tenants. |

To run the demo in your own Webex Contact Center tenants, follow the [CI/CD setup guide](demos/wxcc-flows-ci-cd/docs/setup.md). Then follow [Author a flow in a third tenant and release it through Git](demos/wxcc-flows-ci-cd/README.md#author-a-flow-in-a-third-tenant-and-release-it-through-git) for Flow Designer, export, pull request, and deployment steps. To let GitHub Actions obtain an access token on each run, follow the [Webex OAuth 2.0 Integration guide](demos/wxcc-flows-ci-cd/README.md#use-a-webex-oauth-20-integration-with-github-actions).

Use the [Python exporter guide](demos/wxcc-flows-ci-cd/README.md#export-and-open-a-draft-pr-with-python) to export a published flow and open a draft PR for the reviewed JSON.
