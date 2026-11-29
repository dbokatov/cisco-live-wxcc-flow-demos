import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const testFlow = process.env.WXCC_TEST_FLOW || 'dbokatov_cidc';
const flowFiles = new Map([
  ['dbokatov_cidc', '../flows/order-status.flow.json'],
  ['dbokatov_cicd2', './flows/dbokatov_cicd2.flow.json'],
]);
const flowFile = flowFiles.get(testFlow);
if (!flowFile) throw new Error('Select a supported DEV test flow.');

const flow = JSON.parse(readFileSync(new URL(flowFile, import.meta.url), 'utf8'));
const welcome = flow.nodes.find((node) => node.name === 'WelcomeMessage');
if (testFlow === 'dbokatov_cidc') {
  flow.name = testFlow;
  flow.description = 'Test draft for the Webex Contact Center DEV tenant.';
  welcome.properties.prompt.text = 'Hello. This is a test of the Webex Contact Center DEV flow.';
}
const prompt = welcome?.properties?.prompt?.text;
if (flow.name !== testFlow || typeof prompt !== 'string' || !prompt.trim()) {
  throw new Error('The selected test flow must have the expected name and a welcome prompt.');
}

const { WXCC_API_ROOT, WXCC_ORG_ID, WXCC_ACCESS_TOKEN, WXCC_PUBLISH_DEV } = process.env;
const projectId = '5e5c9ad6d61f870d6d778c1b';
const objectId = /^[0-9a-f]{24}$/i;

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
  const content = await response.text();
  if (!content) return undefined;
  if (content === 'OK') return content;
  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`${operation} returned an unexpected response. Tracking ID ${trackingId}.`);
  }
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
    console.log(`Found existing ${flow.name} in DEV.`);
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

function verifyFlow(stored, source) {
  if ((stored?.flowName ?? stored?.name) !== flow.name) {
    throw new Error(`${source} readback did not confirm the name ${flow.name}.`);
  }
  const welcome = Array.isArray(stored.nodes) && stored.nodes.find((node) => node.name === 'WelcomeMessage');
  if (!welcome) throw new Error(`${source} readback did not contain the WelcomeMessage activity.`);

  // The draft API can return activity inputs separately or in node properties.
  const inputs = welcome.inputs ?? welcome.properties;
  const greetings = inputs?.promptsTts ?? welcome.properties?.promptsTts;
  const storedPrompt = Array.isArray(greetings)
    ? greetings.length === 1 && greetings[0]?.type === 'tts' && greetings[0].value
    : inputs?.prompt?.text ?? welcome.properties?.prompt?.text;
  if (storedPrompt !== prompt) {
    const reason = typeof storedPrompt === 'string' ? 'differs from the test greeting' : 'is missing from the response';
    throw new Error(`${source} WelcomeMessage greeting ${reason}. Check Play Message in DEV Flow Designer.`);
  }
}

async function verifyCurrentDraft(project, flowId) {
  const stored = await request(project, 'Read current draft', 'GET', `/v2/flows/${flowId}`);
  verifyFlow(stored, 'Draft');
  console.log(`Verified DEV draft ${flow.name} and its welcome prompt.`);
}

function devTag(metadata) {
  if (!Array.isArray(metadata?.tags)) return undefined;
  return metadata.tags.find((tag) => tag?.id === 'Dev' && objectId.test(tag.flowVersionId ?? ''));
}

async function verifyPublishedVersion(project, flowId, tag) {
  const path = `/v2/flows/${flowId}:export?version=${tag.flowVersionId}`;
  const published = await request(project, 'Read published Dev version', 'GET', path);
  verifyFlow(published, 'Published Dev version');
  const version = tag.versionNumber ?? published.version;
  const versionText = Number.isInteger(version) ? ` (version ${version})` : '';
  console.log(`Verified ${flow.name} published with the Dev label${versionText}.`);
}

async function publishVerifiedDraft(project, flowId) {
  const flowPath = `/flows/${flowId}`;
  await request(project, 'Lock DEV draft', 'POST', `${flowPath}:lock`);
  try {
    // A previous run may have published successfully before its readback failed.
    const current = await findExistingFlow(project);
    if (current?.id !== flowId) throw new Error('Webex did not confirm the locked test flow.');
    const currentTag = devTag(current);
    if (currentTag) {
      await verifyPublishedVersion(project, flowId, currentTag);
      return;
    }

    await verifyCurrentDraft(project, flowId);
    const storedValidation = await request(project, 'Validate stored DEV draft', 'GET', `/v2${flowPath}:validate?versionId=draft`);
    if (storedValidation?.valid !== true) {
      throw new Error('The stored draft did not pass Webex validation. Open the draft in DEV Flow Designer to review the errors.');
    }

    const published = await request(project, 'Publish DEV test flow', 'POST', `${flowPath}:publish`, {
      tagIds: ['Dev'],
      comment: `Publish ${flow.name} from GitHub Actions`,
    });
    let tag = devTag(published);
    for (let attempt = 0; !tag && attempt < 4; attempt += 1) {
      const metadata = await findExistingFlow(project);
      if (metadata?.id === flowId && metadata.status === 'Published') tag = devTag(metadata);
      if (!tag && attempt < 3) await delay(1000);
    }
    if (!tag) throw new Error('Webex accepted publishing, but the Dev label could not be verified. Check version history in DEV Flow Designer.');
    await verifyPublishedVersion(project, flowId, tag);
  } finally {
    await request(project, 'Unlock test flow', 'POST', `${flowPath}:unlock`).catch((error) => console.warn(error.message));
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
  if (!objectId.test(draft?.id ?? '') || !['Draft', 'Published'].includes(draft.status)) {
    throw new Error('Webex did not confirm the test flow ID and status. Inspect the flow in DEV Control Hub.');
  }
  if (WXCC_PUBLISH_DEV === 'true') {
    const tag = devTag(draft);
    if (tag) await verifyPublishedVersion(project, draft.id, tag);
    else await publishVerifiedDraft(project, draft.id);
    return;
  }
  if (draft.status !== 'Draft') {
    throw new Error('Webex did not confirm an unpublished draft. Inspect the flow in DEV Control Hub.');
  }
  await verifyCurrentDraft(project, draft.id);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
