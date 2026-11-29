import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

const projectId = '5e5c9ad6d61f870d6d778c1b';
const flowFile = new URL('../flows/order-status.flow.json', import.meta.url);

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function checkFlow(flow) {
  // This check covers the three activities in the demo. Webex validates the full contract.
  requireValue(flow.name === 'CiscoLive_OrderStatus_Demo', 'Keep the demo flow name stable.');
  requireValue(flow.flowType === 'FLOW' && flow.contactType === 'telephony', 'Use a telephony flow.');
  requireValue(Array.isArray(flow.nodes) && flow.nodes.length === 3, 'Expected three demo activities.');
  requireValue(Array.isArray(flow.edges) && flow.edges.length === 2, 'Expected two demo connections.');

  const expectedNodes = [
    ['NewContact', 'start', 'start'],
    ['WelcomeMessage', 'action', 'play-message'],
    ['DisconnectContact', 'end', 'disconnect-contact'],
  ];
  for (const [name, type, activity] of expectedNodes) {
    const node = flow.nodes.find((item) => item.name === name);
    requireValue(node?.activityType === type && node.properties?.activityName === activity,
      `Expected ${name} to use ${activity}.`);
  }
  for (const [from, to, port] of [
    ['NewContact', 'WelcomeMessage', 'out'],
    ['WelcomeMessage', 'DisconnectContact', 'default'],
  ]) {
    const edge = flow.edges.find((item) => item.from === from && item.to === to);
    requireValue(edge?.condition === port, `${from} → ${to} must use the '${port}' output.`);
  }
  for (const items of [flow.nodes, flow.edges]) {
    const ids = items.map((item) => item.id);
    requireValue(ids.every((id) => typeof id === 'string' && id.trim()) && new Set(ids).size === ids.length,
      'Activities and connections must have unique IDs within their list.');
  }
  const prompt = readPrompt(flow);
  requireValue(typeof prompt === 'string' && prompt.trim(), 'WelcomeMessage requires prompt.text.');
}

function readPrompt(flow) {
  return flow.nodes?.find((node) => node.name === 'WelcomeMessage')?.properties?.prompt?.text;
}

function settings() {
  const { WXCC_API_ROOT, WXCC_ORG_ID, WXCC_FLOW_ID, WXCC_ACCESS_TOKEN, WXCC_LABEL, DEV_TENANT_HASH } = process.env;
  requireValue(WXCC_API_ROOT && WXCC_ORG_ID && WXCC_ACCESS_TOKEN,
    'Configure WXCC_API_ROOT, WXCC_ORG_ID, and WXCC_ACCESS_TOKEN for the GitHub environment.');
  const root = new URL(WXCC_API_ROOT);
  requireValue(root.protocol === 'https:' && !root.username && !root.password && !root.search && !root.hash,
    'WXCC_API_ROOT must be an HTTPS API root without credentials, query, or fragment.');
  requireValue(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(WXCC_ORG_ID),
    'WXCC_ORG_ID must be the Webex organization UUID.');
  requireValue(!WXCC_FLOW_ID || /^[0-9a-f]{24}$/i.test(WXCC_FLOW_ID),
    'WXCC_FLOW_ID must be the Webex flow ID from that tenant.');
  const orgId = WXCC_ORG_ID.toLowerCase();
  const tenantHash = createHash('sha256').update(orgId).digest('hex');
  if (WXCC_LABEL === 'Live' && process.env.GITHUB_ACTIONS === 'true') {
    requireValue(/^[0-9a-f]{64}$/.test(DEV_TENANT_HASH ?? '') && DEV_TENANT_HASH !== tenantHash,
      'PROD must use a different Webex organization from the successful DEV deployment.');
  }
  return {
    projectUrl: `${root.href.replace(/\/+$/, '')}/${orgId}/project/${projectId}`,
    token: WXCC_ACCESS_TOKEN,
    flowId: WXCC_FLOW_ID,
    label: WXCC_LABEL,
    tenantHash,
  };
}

async function request(config, step, method, path, body) {
  const trackingId = randomUUID();
  let response;
  try {
    response = await fetch(`${config.projectUrl}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: 'application/json',
        TrackingId: trackingId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`${step} did not return a response. Check the gateway and verify tenant state before retrying. Tracking ID ${trackingId}.`);
  }
  const detail = `${step} returned HTTP ${response.status}. Tracking ID ${trackingId}.`;
  requireValue(response.ok, detail);
  const raw = await response.text();
  try {
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    throw new Error(`${detail} Expected JSON from Webex.`);
  }
}

function verifyPrompt(stored, expected, step) {
  requireValue(stored?.name === expected.name && readPrompt(stored) === readPrompt(expected),
    `${step} did not return the expected flow name and welcome prompt. Check the draft in Flow Designer.`);
}

async function deploy(config, flow) {
  requireValue(['Dev', 'Live'].includes(config.label), 'Set WXCC_LABEL to Dev or Live.');
  let flowId = config.flowId;
  let locked = false;
  try {
    if (!flowId) {
      const result = await request(config, 'Import draft', 'POST', '/v2/flows:import?overwrite=false&flowType=FLOW', flow);
      flowId = result?.flow?.id;
      requireValue(/^[0-9a-f]{24}$/i.test(flowId ?? ''), 'Import did not return a valid flow ID. Check Control Hub before retrying.');
      console.log(`Created demo flow ${flowId}. Save this ID as WXCC_FLOW_ID in this GitHub environment.`);
    }

    const path = `/flows/${flowId}`;
    const draft = `/v2${path}`;
    await request(config, 'Lock flow', 'POST', `${path}:lock`);
    locked = true;
    const current = await request(config, 'Read draft', 'GET', `${draft}:export?version=draft`);
    requireValue(current?.name === flow.name, 'The flow ID does not match the demo flow name.');
    if (config.flowId) {
      requireValue(Number.isInteger(current.version) && current.version >= 0,
        'Webex did not return the current flow version.');
      await request(config, 'Save draft', 'POST', `${draft}?expectedVersion=${current.version}`, flow);
    }
    verifyPrompt(await request(config, 'Verify saved draft', 'GET', `${draft}:export?version=draft`), flow, 'Draft readback');

    const sha = process.env.GITHUB_SHA ?? 'local';
    await request(config, 'Publish flow', 'POST', `${path}:publish`, {
      tagIds: [config.label],
      comment: `Cisco Live demo release ${sha}`,
    });
    const published = await request(config, 'Read published version', 'GET', `${draft}:export?version=latest`);
    verifyPrompt(published, flow, 'Published readback');
    const version = Number.isInteger(published.version) ? published.version : 'See Flow Designer';
    const summary = `Commit ${sha}\nFlow ${flowId}\nPublished version ${version}\nRequested label ${config.label}\n`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\x60\x60\x60text\n${summary}\x60\x60\x60\n`);
  } finally {
    if (locked) {
      await request(config, 'Unlock flow', 'POST', `/flows/${flowId}:unlock`).catch((error) => {
        console.warn(`${error.message} Check the lock in Flow Designer.`);
      });
    }
  }
}

async function main() {
  const mode = process.argv[2];
  requireValue(['check', 'validate', 'deploy'].includes(mode), 'Usage: node scripts/flow.mjs check|validate|deploy');
  const flow = JSON.parse(readFileSync(flowFile, 'utf8'));
  checkFlow(flow);
  console.log(`Local flow check passed for ${flow.name}.`);
  if (mode === 'check') return;

  const config = settings();
  const validation = await request(config, 'Validate flow', 'POST', '/v2/flows:validate', flow);
  if (validation?.valid !== true) {
    const issue = validation?.errors?.[0];
    const message = typeof issue?.message === 'string' ? issue.message : 'Check the activity configuration in Webex.';
    // Print only a bounded single-line diagnostic, never an entire API response.
    throw new Error(`Webex rejected the flow. ${message.replace(/[\r\n]/g, ' ').slice(0, 240)}`);
  }
  console.log('Webex validation passed.');
  if (mode === 'validate') return;
  await deploy(config, flow);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tenant_hash=${config.tenantHash}\n`);
}

main().catch((error) => {
  console.error(`Flow release failed. ${error.message}`);
  process.exitCode = 1;
});
