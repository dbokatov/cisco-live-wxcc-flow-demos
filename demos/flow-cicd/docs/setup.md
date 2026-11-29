# Set up the GitHub Actions demo

## 1. Add the workflow to GitHub

1. Clone or copy this repository into a repo you control. The default branch is `main`.
2. Keep the [workflow file](../../../.github/workflows/flow-cicd.yml) in `.github/workflows/` at the repository root and the flow and script in `demos/flow-cicd/`. GitHub discovers the workflow automatically. Under **Actions**, look for **Webex CC flow release**.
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
| `WXCC_FLOW_ID` | Environment variable | Leave unset for the first deployment to that tenant. After it imports the demo flow, copy the generated ID from the Actions log into this variable. If you already imported a dedicated copy of this exact demo flow, set its ID before deployment. |

Use the least privileged supported administrator identity for each demo tenant. This starter consumes a short-lived token and leaves token lifecycle management to the operator. Follow your organization’s supported Webex authorization process for a persistent deployment. [Webex authentication and scopes](https://developer.webex.com/webex-contact-center/docs/integration-scopes) · [Flow Orchestration guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration)

The script sends the same JSON to each org. Validate the Play Message input with the tenant’s activity discovery API and confirm it has working TTS. If you extend the sample with queues, connectors, or audio, add an explicit mapping for each tenant and resolve it before validation. Keep credentials in environment secrets. Use the GitHub environments for private tenant settings and keep the checked-in sample portable.

## 3. Seed DEV and PROD with the original prompt

1. Under **Settings → Secrets and variables → Actions → Variables**, add the **repository** variable `WXCC_DEPLOY_ENABLED=true`. Leave `WXCC_PROMOTE_ENABLED` unset while checking DEV. Forks can run the local check before they configure deployment.
2. Open **Actions → Webex CC flow release → Run workflow**, select `main`, and choose `validate-dev`. The DEV job calls Webex validation without creating a flow. If the API reports a contract or activity error, correct the JSON and repeat the validation. Disable `WXCC_DEPLOY_ENABLED` before merging a fix if you want to keep this phase validation only.
3. Run `deploy-dev` on `main`. Record `WXCC_FLOW_ID` from the output. In DEV Control Hub, open **Contact Center → Customer Experience → Flows** and confirm that `CiscoLive_OrderStatus_Demo` has the `Dev` label on its published version.
4. In DEV, open **Contact Center → Customer Experience → Channels**. Create or edit a dedicated telephony entry point. Associate its demo dial number and select `CiscoLive_OrderStatus_Demo` with the **Dev** version label in the entry point’s routing settings. Save, then call that number and confirm the original greeting. [Set up a voice channel](https://help.webex.com/en-us/article/2dputx)
5. Add the **repository** variable `WXCC_PROMOTE_ENABLED=true`. Run `promote` from `main`. After DEV finishes, call its test number and approve the PROD job in **Actions → Review deployments**. Record the PROD flow ID in the `prod` environment.
6. In PROD, map its dedicated demo entry point and number to the published flow with the **Live** label. Confirm the label in Flow Designer and the greeting with a call. The pipeline publishes versions of the two flows. You set up the two entry point mappings once in Control Hub. [Flow version labels](https://help.webex.com/en-us/article/nhovcy4/Flow-Designer) · [Review a GitHub deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)

For the next release, merge a prompt change into `main`. Actions validates and publishes in DEV and waits for PROD approval. The reviewer checks the DEV call before approving. Actions then publishes in PROD using the same commit.

## Publish a test flow from GitHub

1. Open **Actions → Import test flow into Webex CC DEV → Run workflow** and select `main`.
2. Under **DEV test flow to import or publish**, select `dbokatov_cicd2` to try the [second test flow](../dev-draft/flows/dbokatov_cicd2.flow.json), or leave `dbokatov_cidc` selected to use the original.
3. Select **Publish to DEV with the Dev label** and run the workflow. This option is off by default. The job uses the `dev` environment and requires `WXCC_DEPLOY_ENABLED=true`.
4. Look for `Verified dbokatov_cicd2 published with the Dev label` when you select the second flow. The job confirms the greeting in the version that holds the `Dev` label. If a version already has that label, the job checks it without publishing a new one.
5. Map a dedicated DEV test number to the selected flow with the **Dev** label in Control Hub. Call the number and confirm the greeting plays before the call disconnects. [Set up a voice channel](https://help.webex.com/en-us/article/2dputx)

## Troubleshoot a run

| Symptom | Check |
| --- | --- |
| DEV or PROD skipped | Check the repository enable variables, selected dispatch mode, and branch. A PR runs the local JSON check. |
| HTTP 401 or 403 | Renew the token, confirm its scopes and admin access, and check that the UUID belongs to the authorized org. |
| HTTP 404 | Check the Flow API root, gateway prefix, endpoint availability, and, on updates, the tenant’s flow ID. |
| HTTP 409 on import | The dedicated flow name already exists. Inspect that flow and record its ID before retrying. A new import uses `overwrite=false`. |
| HTTP 409 on an update | Check for an open edit session or a newer publish and inspect the draft before rerunning. |
| Published prompt differs from the call | Check which flow and label the entry point is using, then inspect the interaction in Flow Designer Debug. |

After an ambiguous write error, inspect tenant state before rerunning. The job checks the stored draft and the latest published prompt. Use Control Hub and the test call to verify the label and routing behavior. [Webex API specification](https://github.com/webex/webex-openapi-specs/blob/main/public-spec/webex-contact-center.json)
