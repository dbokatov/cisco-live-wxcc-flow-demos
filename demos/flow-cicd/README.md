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
