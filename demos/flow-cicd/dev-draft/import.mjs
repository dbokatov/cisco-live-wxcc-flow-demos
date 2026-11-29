import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const flow = JSON.parse(readFileSync(new URL('../flows/order-status.flow.json', import.meta.url), 'utf8'));
flow.name = 'dbokatov_cidc';
flow.description = 'Test draft for the Webex Contact Center DEV tenant.';
const prompt = 'Hello. This is a test of the Webex Contact Center DEV flow.';
flow.nodes.find((node) => node.name === 'WelcomeMessage').properties.prompt.text = prompt;

const { WXCC_API_ROOT, WXCC_ORG_ID, WXCC_ACCESS_TOKEN } = process.env;
const projectId = '5e5c9ad6d61f870d6d778c1b';

class WebexHttpError extends Error {
  constructor(operation, status, trackingId) {
    super(`${operation} returned HTTP ${status}. Tracking ID ${trackingId}.`);
    this.status = status;
  }
}

async function request(project, operation, method, path, body) {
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
    throw new Error(`${operation} received no response. Tracking ID ${trackingId}.`);
  });
  if (!response.ok) throw new WebexHttpError(operation, response.status, trackingId);
  return response.json();
}

async function findExistingFlow(project) {
  for (let page = 0; ; page += 1) {
    const query = new URLSearchParams({
      flowType: 'FLOW',
      partialNameSearch: flow.name,
      includePagination: 'true',
      page: String(page),
      size: '50',
    });
    const result = await request(project, 'Find existing flow', 'GET', `/flows?${query}`);
    const items = Array.isArray(result) ? result : result?.data;
    const totalPages = result?.totalPages ?? result?.pagination?.totalPages;
    if (!Array.isArray(items)) throw new Error('Webex returned an unexpected flow list response.');
    const existing = items.find((entry) => entry.name === flow.name);
    if (existing) return existing;
    if (Number.isInteger(totalPages) ? page + 1 >= totalPages : items.length < 50) return undefined;
  }
}

async function getOrImportDraft(project) {
  const existing = await findExistingFlow(project);
  if (existing) {
    console.log(`Found existing ${flow.name} in DEV. Checking the stored draft.`);
    return existing;
  }
  try {
    const result = await request(project, 'Import DEV draft', 'POST', '/v2/flows:import?overwrite=false&flowType=FLOW', flow);
    return result?.flow;
  } catch (error) {
    if (error instanceof WebexHttpError && error.status === 409) {
      const concurrent = await findExistingFlow(project);
      if (concurrent) return concurrent;
    }
    throw error;
  }
}

function verifyDraft(stored) {
  if ((stored?.flowName ?? stored?.name) !== flow.name) {
    throw new Error(`Draft readback did not confirm the name ${flow.name}.`);
  }
  const welcome = Array.isArray(stored.nodes) && stored.nodes.find((node) => node.name === 'WelcomeMessage');
  if (!welcome) throw new Error('Draft readback did not contain the WelcomeMessage activity.');

  // The draft API can return activity inputs separately or in node properties.
  const inputs = welcome.inputs ?? welcome.properties;
  const greetings = inputs?.promptsTts ?? welcome.properties?.promptsTts;
  const storedPrompt = Array.isArray(greetings)
    ? greetings.length === 1 && greetings[0]?.type === 'tts' && greetings[0].value
    : inputs?.prompt?.text ?? welcome.properties?.prompt?.text;
  if (storedPrompt !== prompt) {
    const reason = typeof storedPrompt === 'string' ? 'differs from the test greeting' : 'is missing from the draft response';
    throw new Error(`The saved WelcomeMessage greeting ${reason}. Check the Play Message settings in DEV Flow Designer.`);
  }
}

async function main() {
  if (!WXCC_API_ROOT || !WXCC_ACCESS_TOKEN || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(WXCC_ORG_ID ?? '')) {
    throw new Error('Configure the API root, organization UUID, and access token in DEV.');
  }
  const root = new URL(WXCC_API_ROOT);
  if (root.protocol !== 'https:' || root.username || root.password || root.search || root.hash) {
    throw new Error('Use an HTTPS API root without credentials, query, or fragment.');
  }
  const project = `${root.href.replace(/\/+$/, '')}/${WXCC_ORG_ID.toLowerCase()}/project/${projectId}`;

  const validation = await request(project, 'Validate DEV flow', 'POST', '/v2/flows:validate', flow);
  if (validation.valid !== true) {
    throw new Error('Webex validation rejected the test flow.');
  }
  console.log(`Validated ${flow.name} in DEV.`);

  const draft = await getOrImportDraft(project);
  if (!/^[0-9a-f]{24}$/i.test(draft?.id ?? '') || draft.status !== 'Draft') {
    throw new Error('Webex did not confirm an unpublished draft. Inspect the flow in DEV Control Hub.');
  }
  const stored = await request(project, 'Read current draft', 'GET', `/v2/flows/${draft.id}`);
  verifyDraft(stored);
  console.log(`Verified DEV draft ${flow.name} and its welcome prompt.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
