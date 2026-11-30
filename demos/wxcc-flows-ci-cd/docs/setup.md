# Set up the GitHub Actions demo

## 1. Add the workflow to GitHub

1. Clone or copy this repository into a repo you control. The default branch is `main`.
2. Keep the [workflow file](../../../.github/workflows/flow-cicd.yml) in `.github/workflows/` at the repository root and the flow and script in `demos/wxcc-flows-ci-cd/`. GitHub discovers the workflow automatically. Under **Actions**, look for **Webex CC flow release**.
3. Under **Settings → Environments**, create `dev` and `prod`. In both environments restrict deployment branches to `main`. In `prod`, add a **Required reviewer**. If **Prevent self-review** is enabled, arrange for a second person to approve. Add these settings before storing the PROD token or enabling promotion. [GitHub environment setup](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
4. For a shared repo, protect `main` with PR review and require the **Check the flow JSON** status check once it has run. Review changes to the release workflow and script along with changes to the flow.

## 2. Connect the Webex tenants

Use two distinct Webex CC organizations intended for the demo. The tenant called PROD in this repo should have a dedicated test number and entry point.

Add the following in **Settings → Environments → dev**, then repeat for **prod** with that tenant’s values.

| Name | Where to add it | Value |
| --- | --- | --- |
| `WXCC_API_ROOT` | Environment variable | The supported HTTPS Flow API root for that tenant. It goes immediately before `/{orgId}/project/…`. Include `/flow-store` if it appears before the org ID in your gateway’s documented request URL. The Cisco walkthrough uses an integration gateway. Confirm the correct URL and endpoint access for each of your demo tenants. |
| `WXCC_ORG_ID` | Environment variable | The organization UUID from that tenant. |
| `WXCC_ACCESS_TOKEN` | Environment secret | A current API access token authorized in that tenant. Use a Contact Center admin identity authorized for both `cjp:config_read` and `cjp:config_write`. Renew demo tokens before rehearsal and before presenting. |

The release script resolves each flow by its exact name in the target tenant. Treat those names as managed by Git. A new name is imported and an existing name is updated through its draft. The former single `WXCC_FLOW_ID` setting is no longer used.

Use the least privileged supported administrator identity for each demo tenant. This starter consumes a short-lived token and leaves token lifecycle management to the operator. Follow your organization’s supported Webex authorization process for a persistent deployment. [Webex authentication and scopes](https://developer.webex.com/webex-contact-center/docs/integration-scopes) · [Flow Orchestration guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration)

The script sends the same JSON to each org. Validate the Play Message input with the tenant’s activity discovery API and confirm it has working TTS. If you extend the sample with queues, connectors, or audio, add an explicit mapping for each tenant and resolve it before validation. Keep credentials in environment secrets. Use the GitHub environments for private tenant settings and keep the checked-in sample portable.

## 3. Seed DEV and PROD with the original prompt

1. Under **Settings → Secrets and variables → Actions → Variables**, add the **repository** variable `WXCC_DEPLOY_ENABLED=true`. Leave `WXCC_PROMOTE_ENABLED` unset while checking DEV. Forks can run the local check before they configure deployment.
2. Open **Actions → Webex CC flow release → Run workflow**, select `main`, choose `validate-dev`, and leave `CiscoLive_OrderStatus_Demo` in **Exact repository flow name**. The DEV job calls Webex validation without creating a flow. If the API reports a contract or activity error, correct the JSON and repeat the validation. Disable `WXCC_DEPLOY_ENABLED` before merging a fix if you want to keep this phase validation only.
3. Run `deploy-dev` on `main` for the same flow. In DEV Control Hub, open **Contact Center → Customer Experience → Flows** and confirm that `CiscoLive_OrderStatus_Demo` has the `Dev` label on its published version.
4. In DEV, open **Contact Center → Customer Experience → Channels**. Create or edit a dedicated telephony entry point. Associate its demo dial number and select `CiscoLive_OrderStatus_Demo` with the **Dev** version label in the entry point’s routing settings. Save, then call that number and confirm the original greeting. [Set up a voice channel](https://help.webex.com/en-us/article/2dputx)
5. Add the **repository** variable `WXCC_PROMOTE_ENABLED=true` once the `prod` environment and required reviewer are configured. Run `promote` from `main` for the same flow. After DEV finishes, call its test number and approve the PROD job in **Actions → Review deployments**.
6. In PROD, map its dedicated demo entry point and number to the published flow with the **Live** label. Confirm the label in Flow Designer and the greeting with a call. The pipeline publishes versions of the two flows. You set up the two entry point mappings once in Control Hub. [Flow version labels](https://help.webex.com/en-us/article/nhovcy4/Flow-Designer) · [Review a GitHub deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)

## Release new or changed flows

1. Add or edit a `*.flow.json` under [`flows/`](../flows/) and open a pull request. The **Check the flow JSON** job shows which definitions would be deployed. The catalog uses the flow name as its identity, so a move or formatting change alone produces no deployment. A changed name is treated as a new flow.
2. Merge the pull request. The push to `main` compares the previous and new commits and records the planned files and commit. If the plan is empty, both tenant jobs are skipped. Removing a file leaves the existing Webex flow in place.
3. Check the Actions run summary for the exact set of flows. DEV first validates the whole set. It then updates or imports each flow, verifies its draft, publishes with `Dev`, and confirms the published version. A DEV failure blocks PROD.
4. When promotion is enabled, GitHub confirms that `prod` has a required reviewer. Review the release plan and the DEV result, then approve the PROD job. The job uses the same list and commit, validates it against PROD, and publishes with `Live`.

Each release includes the Git commit message for the flow change in Webex **Version history → Publish note**. The plan shows that message before deployment. If Git cannot find a non-merge commit for the file in the release range, the workflow uses the release commit message.

Tenant writes happen one flow at a time. If a job fails mid-release, inspect which versions were already published before retrying. A retry targets the same planned flows and can create another version of a flow already published by that release.

## Publish a test flow from GitHub

1. Open **Actions → Import test flow into Webex CC DEV → Run workflow** and select `main`.
2. Under **DEV test flow to import or publish**, select `dbokatov_cicd2` to try the [second test flow](../flows/dbokatov_cicd2.flow.json), or leave `dbokatov_cidc` selected to use the original.
3. Select **Publish to DEV with the Dev label** and run the workflow. This option is off by default. The job uses the `dev` environment and requires `WXCC_DEPLOY_ENABLED=true`.
4. Look for `Verified dbokatov_cicd2 published with the Dev label` when you select the second flow. The job confirms the greeting in the version that holds the `Dev` label. If a version already has that label, the job checks it without publishing a new one.
5. Map a dedicated DEV test number to the selected flow with the **Dev** label in Control Hub. Call the number and confirm the greeting plays before the call disconnects. [Set up a voice channel](https://help.webex.com/en-us/article/2dputx)

## Troubleshoot a run

| Symptom | Check |
| --- | --- |
| DEV or PROD skipped | Check the repository enable variables, selected dispatch mode, and branch. A PR runs the local JSON check. |
| HTTP 401 or 403 | Renew the token, confirm its scopes and admin access, and check that the UUID belongs to the authorized org. |
| HTTP 404 | Check the Flow API root, gateway prefix, endpoint availability, and, on updates, the tenant’s flow ID. |
| HTTP 409 on import | A new import uses `overwrite=false`. The release script looks up the flow by exact name again if another process created it first. |
| HTTP 409 on an update | Check for an open edit session or a newer publish and inspect the draft before rerunning. |
| Published prompt differs from the call | Check which flow and label the entry point is using, then inspect the interaction in Flow Designer Debug. |

After an ambiguous write error, inspect tenant state before rerunning. The job checks the stored draft and the latest published prompt. Use Control Hub and the test call to verify the label and routing behavior. [Webex API specification](https://github.com/webex/webex-openapi-specs/blob/main/public-spec/webex-contact-center.json)
