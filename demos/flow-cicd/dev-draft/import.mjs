import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const flow = JSON.parse(readFileSync(new URL('../flows/order-status.flow.json', import.meta.url), 'utf8'));
flow.name = 'dbokatov_cidc';
flow.description = 'Test draft for the Webex Contact Center DEV tenant.';
const prompt = 'Hello. This is a test of the Webex Contact Center DEV flow.';
flow.nodes.find((node) => node.name === 'WelcomeMessage').properties.prompt.text = prompt;

const { WXCC_API_ROOT, WXCC_ORG_ID, WXCC_ACCESS_TOKEN } = process.env;
const projectId = '5e5c9ad6d61f870d6d778c1b';

async function request(project, method, path, body) {
  const trackingId = randomUUID();
  const response = await fetch(`${project}${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: {
      Authorization: `Bearer ${WXCC_ACCESS_TOKEN}`,
      Accept: 'application/json',
      TrackingId: trackingId,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new Error(`${method} ${path.split('/').at(-1)} received no response. Tracking ID ${trackingId}.`);
  });
  if (response.status === 409 && path.startsWith('/flows:import')) {
    throw new Error(`The draft name ${flow.name} already exists. Inspect it in Control Hub. Tracking ID ${trackingId}.`);
  }
  if (!response.ok) {
    throw new Error(`${method} ${path.split('/').at(-1)} returned HTTP ${response.status}. Tracking ID ${trackingId}.`);
  }
  return response.json();
}

async function main() {
  if (!WXCC_API_ROOT || !WXCC_ACCESS_TOKEN || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(WXCC_ORG_ID ?? '')) {
    throw new Error('Configure the API root, organization UUID, and access token in DEV.');
  }
  const root = new URL(WXCC_API_ROOT);
  if (root.protocol !== 'https:' || root.username || root.password || root.search || root.hash) {
    throw new Error('Use an HTTPS API root without credentials, query, or fragment.');
  }
  const project = `${root.href.replace(/\/+$/, '')}/${WXCC_ORG_ID.toLowerCase()}/project/${projectId}/v2`;

  const validation = await request(project, 'POST', '/flows:validate', flow);
  if (validation.valid !== true) {
    throw new Error('Webex validation rejected the test flow.');
  }
  console.log(`Validated ${flow.name} in DEV.`);

  const { flow: imported } = await request(project, 'POST', '/flows:import?overwrite=false&flowType=FLOW', flow);
  if (!/^[0-9a-f]{24}$/i.test(imported?.id ?? '') || imported?.status !== 'Draft') {
    throw new Error('Webex did not confirm the draft ID and status. Inspect the flow list before retrying.');
  }
  const stored = await request(project, 'GET', `/flows/${imported.id}:export?version=draft`);
  const storedPrompt = stored?.nodes?.find((node) => node.name === 'WelcomeMessage')?.properties?.prompt?.text;
  if (stored?.name !== flow.name || storedPrompt !== prompt) {
    throw new Error('The saved draft does not match the expected name and welcome prompt. Inspect it in Control Hub.');
  }
  console.log(`Verified DEV draft ${flow.name} and its welcome prompt.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
