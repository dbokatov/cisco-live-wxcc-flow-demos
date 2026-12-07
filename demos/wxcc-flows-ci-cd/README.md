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
| [`scripts/export-flow-pr.py`](scripts/export-flow-pr.py) | Exports a published FlowV2 version by name and can open a draft PR for the reviewed JSON. |
| [`docs/setup.md`](docs/setup.md) | GitHub configuration, Webex tenant setup, first deployment, and troubleshooting. |
| [`docs/demo.md`](docs/demo.md) | Live walkthrough and recovery steps. |

The sample uses text to speech to keep the first release independent of queue IDs and uploaded audio. See the [setup guide](docs/setup.md) for adding tenant-specific resources. Run `node demos/wxcc-flows-ci-cd/scripts/flow.mjs check` from the repository root to check the JSON locally. Use a current Node.js LTS release.

Add managed definitions as `*.flow.json` under [`flows/`](flows/). Keep a stable, unique Webex flow name in each file. The workflow resolves that name independently in each tenant. The manual DEV workflow can also select `dbokatov_cidc` or `dbokatov_cicd2` from this directory.

The sample requires Flow Orchestration API access in both tenants. Confirm the Play Message input schema and TTS settings in each tenant before your live demo. See the [Webex Flow Orchestration guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration) and the [published Webex Contact Center API specification](https://github.com/webex/webex-openapi-specs/blob/main/public-spec/webex-contact-center.json).

## Author a flow in a third tenant and release it through Git

Build and test in an **authoring tenant**, then have GitHub Actions deploy the reviewed definition to **DEV** and **PROD**. The authoring tenant needs its own test number and read access to the Flow API for export. Set up the two release environments in your own repository using the [CI/CD setup guide](docs/setup.md).

### 1. Build and test in the authoring tenant

1. In the authoring tenant's Control Hub, go to **Contact Center → Customer Experience → Flows**. Create a flow in Flow Designer. For an existing Git-managed flow, start with the current definition from `main`. Load that FlowV2 definition using the Flow Orchestration API if you need to seed the authoring tenant.
2. Make your changes. Turn on **Validation**, fix any errors, and publish with the **Test** label. Keep the same Webex flow name when updating an existing flow. The release workflow uses that name to find the corresponding flow in each tenant.
3. Under **Customer Experience → Channels**, map a dedicated inbound number in the authoring tenant to the flow and the **Test** label. Call the number and verify the path you changed. Record the tested version number from Flow Designer's **Version history** for the pull request. [Build and publish a flow](https://help.webex.com/en-us/article/nhovcy4) · [Set up an inbound voice channel](https://help.webex.com/en-us/article/2dputx)

### 2. Export the tested version as FlowV2 JSON

Use the FlowV2 API to export the specific version you tested. Its API version ID is different from the version number shown in Flow Designer. The **Test** label in the flow list metadata gives you the version ID. Control Hub also offers JSON export. Check its format before using it with this workflow, which expects FlowV2 `nodes` and `edges`. [Flow Designer export](https://help.webex.com/en-us/article/nhovcy4) · [Flow API specification](https://github.com/webex/webex-openapi-specs/blob/main/public-spec/webex-contact-center.json)

From a Bash shell, set the values below for your **authoring tenant**. `AUTHOR_API_ROOT` follows the same rules as `WXCC_API_ROOT` in the [tenant setup](docs/setup.md#2-connect-the-webex-tenants). Use an authoring tenant token with `cjp:config_read` and the required Webex permissions. These commands use `curl` and `jq`.

```bash
AUTHOR_API_ROOT='https://YOUR-AUTHORING-FLOW-API-ROOT'
AUTHOR_ORG_ID='YOUR-AUTHORING-ORG-UUID'
FLOW_NAME='CiscoLive_OrderStatus_Demo'
PROJECT_URL="${AUTHOR_API_ROOT%/}/${AUTHOR_ORG_ID}/project/5e5c9ad6d61f870d6d778c1b"

read -rs -p 'Authoring tenant access token: ' AUTHOR_ACCESS_TOKEN
printf '\n'
webex_get() {
  printf 'Authorization: Bearer %s\n' "$AUTHOR_ACCESS_TOKEN" |
    curl --fail --silent --show-error --header @- "$@"
}

webex_get --get "$PROJECT_URL/flows" \
  --data-urlencode "partialNameSearch=$FLOW_NAME" \
  --data-urlencode 'flowType=FLOW' \
  --data-urlencode 'includePagination=true' \
  --data-urlencode 'size=50' |
  jq -e --arg name "$FLOW_NAME" '
    (if type == "array" then . else .data end)[]
    | select(.name == $name) | .id as $flow
    | .tags[]? | select(.id == "Test" and .flowVersionId != null)
    | {flow_id: $flow, version_id: .flowVersionId}'
```

Copy `flow_id` and `version_id` from the output. If there is no result, check the exact flow name and that the tested version still has the **Test** label. Export immediately after testing or use the version ID you recorded at the time of the test.

```bash
FLOW_ID='FLOW_ID_FROM_THE_LIST'
VERSION_ID='TEST_VERSION_ID_FROM_THE_LIST'
FLOW_EXPORT=$(mktemp)
webex_get "$PROJECT_URL/v2/flows/$FLOW_ID:export?version=$VERSION_ID" --output "$FLOW_EXPORT"
unset AUTHOR_ACCESS_TOKEN
```

### 3. Resolve tenant-specific resources

Inspect the export for queues, audio files, schedules, connectors, subflows, and entry points. The sample workflow resolves the **flow's own name** in each tenant. For its activities, it sends the committed JSON as-is. A reference that works in the authoring tenant can point to a resource that does not exist in DEV or PROD.

| If the flow uses… | How to handle it |
| --- | --- |
| Text to speech and other portable settings | Use the same definition when the activity and settings are available in each tenant. The sample greeting flow is a good first release. |
| An activity that supports an externally configurable variable | Bind the activity to that variable, then set the correct value on the channel in each tenant under **Override flow settings**. For example, use `supportQueue` in the flow and select each tenant's support queue on its channel. Any default in the JSON must also pass validation in the target tenant. [Flow overrides](https://help.webex.com/en-us/article/nhovcy4) · [Channel settings](https://help.webex.com/en-us/article/ewuay1) |
| An activity that requires a concrete resource ID | Provision the resource in each tenant. Use a stable logical key such as `supportQueue` in your deployment configuration and map it to the exact resource in DEV and PROD. Extend `scripts/flow.mjs` in your copy to resolve the selected activity fields **before** Webex validation, import, or save. Validate each resolved value in the target tenant and stop on missing or ambiguous mappings. This sample does not include that resolver. [Activity input choices](https://developer.webex.com/webex-contact-center/docs/flow-orchestration) |

Review the intended bindings in the PR. For example, `supportQueue` can point to the `Author Support`, `DEV Support`, and `PROD Support` queues, each with its own ID. Store any deployment mapping outside `flows/` and keep tokens, connector credentials, and customer data outside the flow JSON and public repository. The automatic release selects changed flow files. If only a deployment mapping changes in your implementation, run `deploy-dev` or `promote` manually for that flow. For a first run with the supplied workflow, choose a portable flow or an override supported by the activity and verified in the target tenant.

### 4. Commit the export and create a pull request

In a clone of **your own** GitHub repository, create a branch from `main`. Use the existing filename when updating a flow. The example uses `order-status.flow.json`. Strip server-managed metadata from the export and keep the activity configuration and graph. Review the differences before pushing.

```bash
git switch main &&
git pull --ff-only origin main &&
git switch -c flow/update-order-status

FLOW_FILE=demos/wxcc-flows-ci-cd/flows/order-status.flow.json
jq -e '
  if .flowType == "FLOW" and (.nodes | type == "array") and (.edges | type == "array")
  then del(.id, .orgId, .projectId, .version, .status,
           .createdBy, .createdDate, .lastModifiedBy, .lastModifiedDate)
  else error("Expected a FlowV2 FLOW export") end
' "$FLOW_EXPORT" > "$FLOW_EXPORT.normalized" &&
  cp "$FLOW_EXPORT.normalized" "$FLOW_FILE" &&
  node demos/wxcc-flows-ci-cd/scripts/flow.mjs check
```

After the local check passes, stage the export and review the diff.

```bash
git add -- "$FLOW_FILE"
git diff --cached -- "$FLOW_FILE"
```

When the diff shows the intended change, commit and push the branch.

```bash
git commit -m 'Update the order status greeting' &&
git push -u origin flow/update-order-status
```

1. On GitHub, open **your repository → Pull requests → New pull request**. You can also use **Compare & pull request** after pushing.
2. Set **base** to `main` in the repository where you want the deployment to run. Set **compare** to `flow/update-order-status`. If you are using a fork, check the **base repository** as well as the branch.
3. Give the PR a title and describe what changed, which authoring version you called, what you heard, and any DEV or PROD resource bindings required. Open **Files changed** to verify the flow diff, then click **Create pull request**. The workflow uses the flow's Git commit message as the Webex **Publish note**.
4. Wait for **Check the flow JSON** and open its run summary. It lists the exact new or changed flows. Ask a reviewer to check the diff and test evidence before merging. [Create a pull request in GitHub](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-a-pull-request)

VS Code is optional. You can create the topic branch on GitHub, use **Add file → Upload files** in the `flows/` directory for a new export or **Edit** on an existing file, commit to the topic branch, and open the PR using the same **base** and **compare** settings.

### 5. Deploy to DEV, then approve PROD

1. Merge the PR into `main`. With `WXCC_DEPLOY_ENABLED=true`, the release workflow validates and publishes only the selected flow files to DEV with the **Dev** label. Open the Actions summary to confirm the flow names and published versions. Call the dedicated DEV number mapped to the flow and **Dev** label. Check the greeting or the changed path and verify **Version history → Publish note**.
2. When the `prod` environment has its own credentials, required reviewers, and `WXCC_PROMOTE_ENABLED=true`, GitHub queues PROD after DEV succeeds. In **Actions → the release run → Review deployments**, review the exact commit and flow list, then approve `prod` after the DEV test passes.
3. Confirm the same listed flows are published in PROD with **Live**. Call the number mapped to the **Live** label and verify the expected behavior. Configure or verify the entry point mapping in each tenant before using that number. [Release setup](docs/setup.md#release-new-or-changed-flows) · [Review a GitHub deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)

### Export and open a draft PR with Python

The [`export-flow-pr.py`](scripts/export-flow-pr.py) script exports a published Webex flow to a local preview and can open a draft PR for the reviewed JSON. Python 3 and its standard library are enough to export. For PR creation, install Git, a current Node.js LTS release, and [GitHub CLI](https://cli.github.com/manual/gh_auth_login). Sign in with `gh auth login`, configure your Git identity, and point `origin` to the GitHub repository where you want the PR. Use `gh auth setup-git` if Git needs HTTPS credentials.

#### Export interactively

Run this from the repository root in a terminal.

```bash
python3 demos/wxcc-flows-ci-cd/scripts/export-flow-pr.py
```

Enter the HTTPS API root, organization UUID, Webex access token with `cjp:config_read`, and exact flow name when prompted. The terminal hides the token as you enter it. The script exports the latest published version and prints the local JSON path after `FlowV2 preview:`. Add `--label Dev` or `--label Test` to select a different label.

Add `--create-pr` to open a draft PR in the same run. Review the preview, enter a commit message or press Enter to use `Export Webex flow <name>`, then type `push` when prompted. The message becomes the commit message and draft PR title, and the release workflow uses the flow commit message as the Webex publish note. To edit the preview before submitting it, use the reviewed-file command in step 3.

#### 1. Set tenant values for a command-line export

From the folder that contains your clone, run `cd cisco-live-wxcc-flow-demos`. If you chose another clone directory, use its name instead. Run `git rev-parse --show-toplevel` to confirm the path. The commands below use the repository root as the working directory.

Set the values for the tenant that holds the tested flow. `WXCC_AUTHOR_DC` uses the API region code, such as `us1` or `eu2`. If your tenant uses a different gateway or the `/flow-store` prefix, set `WXCC_AUTHOR_API_ROOT` to the full API root from the [tenant setup guide](docs/setup.md#2-connect-the-webex-tenants). That setting takes precedence over the region code. [Cisco regional API URLs](https://developer.webex.com/webex-contact-center/docs/frequently-asked-questions-cc)

```bash
export WXCC_AUTHOR_ORG_ID='YOUR-AUTHORING-ORG-UUID'
export WXCC_AUTHOR_DC='us1'
printf 'Webex access token for this tenant: '
read -rs WXCC_AUTHOR_ACCESS_TOKEN
printf '\n'
export WXCC_AUTHOR_ACCESS_TOKEN
```

#### 2. Export the published version you tested

Use the exact Webex flow name and the label shown in **Version history**. The authoring walkthrough uses **Test**, which is the default when you pass the flow name on the command line. To export the version of `dbokatov_cidc` labeled **Dev**, use the DEV tenant settings above and run:

```bash
python3 demos/wxcc-flows-ci-cd/scripts/export-flow-pr.py dbokatov_cidc --label Dev
```

The script prints a real path after `FlowV2 preview:`. It removes server metadata and preserves the flow graph, variables, activity settings, and event paths. Use `--version-id VERSION_OBJECT_ID` to pin the exact published version when a label may have moved. Pass the API's version object ID, which differs from the version number shown in Flow Designer.

#### 3. Review the preview and open the draft PR

Open the preview in an editor and review tenant-specific fields, URLs, request bodies, and headers. Use the resource options above to prepare the flow for DEV and PROD. Then run this with the same flow name and paste the full preview file path when prompted.

```bash
printf 'Reviewed FlowV2 preview path: '
IFS= read -r preview_path
python3 demos/wxcc-flows-ci-cd/scripts/export-flow-pr.py dbokatov_cidc \
  --from-file "$preview_path" \
  --create-pr \
  --message 'Export the dbokatov_cidc DEV flow'
```

The second command uses the reviewed file and requires no Webex token. It keeps the existing Git path if the flow name already exists, then checks the JSON, pushes a new branch, and opens a draft PR against `main`. Add your test evidence before marking it ready for review. In a public repository, the branch and draft PR are visible as soon as they are pushed.

The `--message` option supplies the commit message up front. Omit it to enter the message during an interactive run.

Open **Flow visual diff** in the PR description to see the before-and-after Mermaid diagrams. The exporter uses the version on `main` when you run the command as the baseline. Unchanged activities and paths provide context. Green marks additions, red marks removals, and amber marks modified activities. Canvas positions and generated IDs are ignored in the preview. For a new flow, only the proposed graph is available. Use **Files changed** to review actual settings and flow-level changes such as variables.

You can also run the export and PR creation together by adding `--create-pr` to the export command in step 2. The script pauses for you to review the preview and confirm the push. Use the two-command method above if you need to edit the export before submitting it.

| If you see… | What to do |
| --- | --- |
| `can't open file ... export-flow-pr.py` | Check that you are inside the cloned repository and on a branch containing the script. |
| `No published version with the Test label` | Open the flow's **Version history** and pass the label you actually tested, such as `--label Dev`, or the exact `--version-id`. |
| `already matches main. No PR to create.` | The reviewed definition is already in Git. Make the flow change, publish it in the authoring tenant, and export the new version. |

## Retire a flow from PROD

When a flow name is removed from the Git catalog, open the **Check the flow JSON** run summary on the PR. It lists the flow under **Flow retirements** with the notice `Retirement requested`. The notice records the requested retirement. The pipeline leaves the flow in Webex CC, and a PR that only removes flows has no tenant deployment. Moving a file while keeping the same flow name does not request retirement.

1. **Move traffic off the old flow.** Deploy the replacement if one is needed. In PROD Control Hub, review channel and entry point routing, including scheduled strategies, and any references from other flows. Update those references, then make test calls through the affected entry points and confirm the old flow is no longer receiving traffic. [Cisco routing and flow chaining guide](https://help.webex.com/en-us/article/nhovcy4)
2. **Keep the old flow for rollback.** Record the original routing and version labels, export a copy of the flow to approved storage, and keep the flow in PROD for the agreed rollback window. A JSON export does not restore routing assignments or the flow's version history.
3. **Delete the flow after sign-off.** In the **PROD** organization, go to **Contact Center → Customer Experience → Flows**, find the exact flow, select **⋯ → Delete**, then confirm. If Webex blocks deletion because another flow still references it, resolve the reference first. The documented Flow Orchestration API has no flow delete operation. [Cisco deletion steps](https://help.webex.com/en-us/article/nhovcy4) · [Flow Orchestration API guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration)
4. **Verify and record the result.** Confirm the flow is gone from the PROD Flows list, make a final test call on the replacement path if one exists, and record the result in the PR or change ticket.

## Use a Webex OAuth 2.0 Integration with GitHub Actions

The sample workflow accepts a Webex access token in `WXCC_ACCESS_TOKEN`. Use the steps below in **your own repository** to have each deployment job obtain that token automatically. A Webex CC admin authorizes the integration in a browser during setup. GitHub Actions then uses the refresh token on subsequent runs.

### 1. Prepare your DEV environment

1. Fork or copy this repository and enable Actions. Create the `dev` environment in **Settings → Environments** and restrict deployment to your `main` branch.
2. In your DEV organization in Webex Control Hub, get the organization UUID from **Management → Account → Info**. Set it as `WXCC_ORG_ID` in the GitHub `dev` environment. Set `WXCC_API_ROOT` to your tenant's Flow API root as described in the [setup guide](docs/setup.md#2-connect-the-webex-tenants).
3. Confirm you have a Webex CC administrator who can use the Flow Orchestration APIs in that organization. The user's role and the integration's scopes both apply. [Webex authentication](https://developer.webex.com/webex-contact-center/docs/authentication) · [Flow Orchestration guide](https://developer.webex.com/webex-contact-center/docs/api/guides/flow-orchestration)

### 2. Register and authorize the integration

1. In the [Webex Developer Portal](https://developer.webex.com/my-apps), select **My Apps → Create a New App → Create an Integration**. Register the callback URL of a trusted OAuth client or callback service you control. It must match the redirect URI used in the requests below.
2. Select `cjp:config_read` and `cjp:config_write`. Save the integration, record the client ID, and store the client secret securely when it is shown. [Register a Webex integration](https://developer.webex.com/webex-contact-center/docs/integrations) · [Integration scopes](https://developer.webex.com/webex-contact-center/docs/integration-scopes)
3. Start the browser authorization at `https://webexapis.com/v1/authorize` with these URL query parameters. Use a fresh random `state` value and keep it for the callback check. Sign in as the DEV tenant admin and approve the requested scopes.

   | Query parameter | Value |
   | --- | --- |
   | `response_type` | `code` |
   | `client_id` | Your integration's client ID |
   | `redirect_uri` | The exact registered callback URL |
   | `scope` | `cjp:config_read cjp:config_write` |
   | `state` | The random value generated for this request |

4. Verify that the callback returns the same `state`. Use your OAuth client or callback service to exchange the one-time `code` right away. Send a form-encoded `POST` to `https://webexapis.com/v1/access_token` with `grant_type=authorization_code`, `client_id`, `client_secret`, `code`, and the same `redirect_uri`. Save the returned `refresh_token` securely. Use the expiration values from the response when planning renewal. [Authorization code exchange](https://developer.webex.com/webex-contact-center/docs/authentication)

### 3. Store the refresh token and give the DEV job access

The workflow needs durable storage because a runner is discarded after the job. Webex may return a replacement refresh token. This example uses AWS Secrets Manager and GitHub OpenID Connect (OIDC). You can use your organization's secret store by replacing the read and write operations in step 4.

1. In AWS Secrets Manager, create a secret of type **Other type of secret** with key `refresh_token` and the DEV refresh token as its value. Record the secret ARN and region.
2. In AWS IAM, add GitHub as an OIDC provider if needed. Use provider URL `https://token.actions.githubusercontent.com` and audience `sts.amazonaws.com`. Create a role for the DEV job. Set the trust policy to require that audience and the exact `dev` environment subject from the next step. Grant `secretsmanager:GetSecretValue` and `secretsmanager:PutSecretValue` on the DEV secret ARN. If you use a customer managed encryption key, grant the role the KMS permissions required for that key. [Configure GitHub OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) · [AWS Secrets Manager permissions](https://docs.aws.amazon.com/secretsmanager/latest/userguide/auth-and-access.html)
3. Use the exact OIDC subject format for your repository in the role's `token.actions.githubusercontent.com:sub` condition. For newer repositories and those that opted in to immutable subjects, use `repo:OWNER@OWNER_ID/REPO@REPO_ID:environment:dev`. For repositories using the previous format, use `repo:OWNER/REPO:environment:dev`. You can look up the IDs with `gh api repos/OWNER/REPO --jq '{owner_id: .owner.id, repo_id: .id}'`. [GitHub OIDC subject formats](https://docs.github.com/en/actions/reference/security/oidc)

Open **Settings → Environments → dev** in your repository and add the following values.

| Name | Where to add it | Value |
| --- | --- | --- |
| `WXCC_OAUTH_CLIENT_ID` | Environment variable | Webex integration client ID |
| `WXCC_OAUTH_CLIENT_SECRET` | Environment secret | Webex integration client secret |
| `WXCC_TOKEN_STORE_ROLE_ARN` | Environment variable | IAM role ARN for the DEV job |
| `WXCC_TOKEN_STORE_REGION` | Environment variable | AWS region containing the DEV secret |
| `WXCC_REFRESH_SECRET_ARN` | Environment variable | ARN of the DEV refresh token secret |

### 4. Add the refresh step to your deployment job

In your copy of [`.github/workflows/flow-cicd.yml`](../../.github/workflows/flow-cicd.yml), add job-level `permissions` under `jobs.dev` with `contents: read` and `id-token: write`. Insert these steps into `jobs.dev.steps` after checkout and before `scripts/flow.mjs`. They use Node.js and AWS CLI on the runner.

```yaml
- name: Connect to the tenant's token store
  id: token-store
  uses: aws-actions/configure-aws-credentials@v6.3.1
  with:
    role-to-assume: ${{ vars.WXCC_TOKEN_STORE_ROLE_ARN }}
    aws-region: ${{ vars.WXCC_TOKEN_STORE_REGION }}
    output-credentials: true
    output-env-credentials: false

- name: Get Webex access token
  env:
    AWS_ACCESS_KEY_ID: ${{ steps.token-store.outputs.aws-access-key-id }}
    AWS_SECRET_ACCESS_KEY: ${{ steps.token-store.outputs.aws-secret-access-key }}
    AWS_SESSION_TOKEN: ${{ steps.token-store.outputs.aws-session-token }}
    AWS_REGION: ${{ vars.WXCC_TOKEN_STORE_REGION }}
    WXCC_REFRESH_SECRET_ARN: ${{ vars.WXCC_REFRESH_SECRET_ARN }}
    WXCC_OAUTH_CLIENT_ID: ${{ vars.WXCC_OAUTH_CLIENT_ID }}
    WXCC_OAUTH_CLIENT_SECRET: ${{ secrets.WXCC_OAUTH_CLIENT_SECRET }}
  run: |
    node --input-type=module <<'NODE'
    import { spawnSync } from 'node:child_process';
    import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';

    const env = process.env;
    const secretArn = env.WXCC_REFRESH_SECRET_ARN;
    if (!env.WXCC_OAUTH_CLIENT_ID || !env.WXCC_OAUTH_CLIENT_SECRET || !secretArn) {
      throw new Error('Configure the OAuth client and refresh secret ARN in this GitHub environment.');
    }

    function secretsManager(args) {
      const result = spawnSync('aws', ['secretsmanager', ...args], {
        encoding: 'utf8',
        timeout: 30000,
      });
      if (result.status !== 0) throw new Error(`Secrets Manager ${args[0]} failed.`);
      return result.stdout;
    }

    const secret = secretsManager(['get-secret-value', '--secret-id', secretArn, '--query', 'SecretString', '--output', 'text']);
    let refreshToken;
    try {
      refreshToken = JSON.parse(secret)?.refresh_token;
    } catch {
      throw new Error('The stored refresh token secret must be JSON.');
    }
    if (typeof refreshToken !== 'string' || !refreshToken) throw new Error('The stored secret must contain refresh_token.');

    const response = await fetch('https://webexapis.com/v1/access_token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: env.WXCC_OAUTH_CLIENT_ID,
        client_secret: env.WXCC_OAUTH_CLIENT_SECRET,
        refresh_token: refreshToken,
      }),
    });
    if (!response.ok) throw new Error(`Webex OAuth refresh returned HTTP ${response.status}.`);
    const { access_token, refresh_token } = await response.json().catch(() => {
      throw new Error('Webex returned an invalid OAuth token response.');
    });
    if (typeof access_token !== 'string' || !access_token || /[\r\n]/.test(access_token)) {
      throw new Error('Webex did not return a usable access token.');
    }

    if (typeof refresh_token === 'string' && refresh_token && refresh_token !== refreshToken) {
      const temp = mkdtempSync(join(tmpdir(), 'wxcc-token-'));
      try {
        const file = join(temp, 'secret.json');
        writeFileSync(file, JSON.stringify({ refresh_token }), { mode: 0o600 });
        secretsManager(['put-secret-value', '--secret-id', secretArn, '--secret-string', `file://${file}`]);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }

    console.log(`::add-mask::${access_token.replaceAll('%', '%25')}`);
    appendFileSync(env.GITHUB_ENV, `WXCC_ACCESS_TOKEN=${access_token}\n`);
    console.log('Webex OAuth refresh succeeded.');
    NODE
```

In the following Flow API step, remove `WXCC_ACCESS_TOKEN: ${{ secrets.WXCC_ACCESS_TOKEN }}` from `env`. The step now inherits the refreshed token through `GITHUB_ENV`. Keep the refresh steps inside the environment job so GitHub applies its protection rules before granting access to the secrets. Use one refresh owner per tenant, or serialize workflows that share and update the same refresh token. [GitHub workflow commands](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands) · [AWS secret updates](https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/put-secret-value.html)

### 5. Verify DEV, then set up PROD

1. Merge your workflow change into `main`. Under **Settings → Secrets and variables → Actions → Variables**, set the repository variable `WXCC_DEPLOY_ENABLED=true`. Open **Actions → Webex CC flow release → Run workflow** on `main`, choose **`validate-dev`**, and select a flow configured for your tenant. Look for `Webex OAuth refresh succeeded.` followed by `Webex validation passed for …`. This checks authentication and flow validation without saving a draft.
2. If the job cannot read or update the secret, check the IAM trust subject, secret ARN, region, and permissions. If the Webex refresh token expired or was revoked, repeat browser authorization and update the stored token. If refresh succeeds but the Flow API rejects the request, check the tenant UUID, API root, admin permissions, and scopes.
3. After validation passes, run `deploy-dev` for the same flow. Confirm the `Dev` label in Webex and call the DEV test number using the [first deployment guide](docs/setup.md#3-seed-dev-and-prod-with-the-original-prompt).
4. Repeat authorization for the PROD tenant and store its refresh token in a separate secret. Create a separate IAM role that trusts only the GitHub `prod` environment and can access only the PROD secret. Create `prod` in GitHub, add its variables and secrets, restrict it to `main`, and configure required reviewers. Add the refresh steps and job permissions to `jobs.prod`, then remove its static access token mapping. Enable `WXCC_PROMOTE_ENABLED` only after those settings are in place. The PROD job gets its token after GitHub approval. [GitHub environment protections](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

For unattended production use, a [Webex Contact Center Service App](https://developer.webex.com/webex-contact-center/docs/contact-center-service-apps) can reduce dependence on an individual admin account. Confirm Service App support for the Flow API operations you need before adopting it.
