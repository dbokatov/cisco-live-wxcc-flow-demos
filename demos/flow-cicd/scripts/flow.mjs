import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createPlan, flowName, recordPlan, requireValue, selectedFlows } from './catalog.mjs';

const projectId = '5e5c9ad6d61f870d6d778c1b';
const objectId = /^[0-9a-f]{24}$/i;

function edgeParts(edge) {
  const port = edge.condition ?? edge.from_port;
  return [edge.from ?? edge.from_node, edge.to ?? edge.to_node,
    port === 'done' ? 'out' : port === 'defaultBranch' ? 'default' : port];
}

function checkFlow(flow) {
  requireValue(flow.flowType === 'FLOW', 'Use a FlowV2 document with flowType FLOW.');
  requireValue(Array.isArray(flow.nodes) && Array.isArray(flow.edges), 'Expected FlowV2 nodes and edges.');
  requireValue(flow.nodes.filter((node) => node.activityType === 'start').length === 1, 'Expected one start activity.');
  const nodes = new Map();
  for (const node of flow.nodes) {
    requireValue(typeof node.name === 'string' && node.name.trim() && !nodes.has(node.name),
      'Every activity needs a unique name.');
    nodes.set(node.name, node);
  }
  for (const edge of flow.edges) {
    const [from, to, port] = edgeParts(edge);
    requireValue(nodes.has(from) && nodes.has(to) && typeof port === 'string' && port,
      'Every connection needs two activities in the flow and an output condition.');
    const activity = nodes.get(from);
    if ((activity.properties?.activityName ?? activity.activityName) === 'play-message') {
      requireValue(['default', 'error'].includes(port), `${from} → ${to} must use the default or error output.`);
    }
  }
}

function settings() {
  const { WXCC_API_ROOT, WXCC_ORG_ID, WXCC_ACCESS_TOKEN, WXCC_LABEL, DEV_TENANT_HASH } = process.env;
  requireValue(WXCC_API_ROOT && WXCC_ORG_ID && WXCC_ACCESS_TOKEN,
    'Configure WXCC_API_ROOT, WXCC_ORG_ID, and WXCC_ACCESS_TOKEN for the GitHub environment.');
  const root = new URL(WXCC_API_ROOT);
  requireValue(root.protocol === 'https:' && !root.username && !root.password && !root.search && !root.hash,
    'WXCC_API_ROOT must be an HTTPS API root without credentials, query, or fragment.');
  requireValue(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(WXCC_ORG_ID),
    'WXCC_ORG_ID must be the Webex organization UUID.');
  const orgId = WXCC_ORG_ID.toLowerCase();
  const tenantHash = createHash('sha256').update(orgId).digest('hex');
  if (WXCC_LABEL === 'Live') {
    requireValue(/^[0-9a-f]{64}$/.test(DEV_TENANT_HASH ?? '') && DEV_TENANT_HASH !== tenantHash,
      'PROD must use a different Webex organization from the successful DEV deployment.');
  }
  return {
    projectUrl: `${root.href.replace(/\/+$/, '')}/${orgId}/project/${projectId}`,
    token: WXCC_ACCESS_TOKEN,
    label: WXCC_LABEL,
    tenantHash,
  };
}

class WebexHttpError extends Error {
  constructor(step, status, trackingId) {
    super(`${step} returned HTTP ${status}. Tracking ID ${trackingId}.`);
    this.status = status;
  }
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
    throw new Error(`${step} did not return a response. Check tenant state before retrying. Tracking ID ${trackingId}.`);
  }
  if (!response.ok) throw new WebexHttpError(step, response.status, trackingId);
  const raw = await response.text();
  if (!raw || raw === 'OK') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${step} returned an unexpected response. Tracking ID ${trackingId}.`);
  }
}

async function findFlow(config, name) {
  for (let page = 0; ; page += 1) {
    const query = new URLSearchParams({
      flowType: 'FLOW', partialNameSearch: name, includePagination: 'true', page: String(page), size: '50',
    });
    const result = await request(config, 'Find flow by name', 'GET', `/flows?${query}`);
    const items = Array.isArray(result) ? result : result?.data;
    requireValue(Array.isArray(items), 'Webex returned an unexpected flow list response.');
    const match = items.find((entry) => entry.name === name);
    if (match) return match;
    const totalPages = result?.totalPages ?? result?.pagination?.totalPages;
    if (Number.isInteger(totalPages) ? page + 1 >= totalPages : items.length < 50) return undefined;
  }
}

function labelVersion(metadata, label) {
  if (!Array.isArray(metadata?.tags)) return undefined;
  return metadata.tags.find((tag) => tag?.id === label && objectId.test(tag.flowVersionId ?? ''));
}

function readPrompt(node) {
  const inputs = node?.inputs ?? node?.properties;
  const tts = inputs?.promptsTts ?? node?.properties?.promptsTts;
  if (Array.isArray(tts)) return tts.length === 1 && tts[0]?.type === 'tts' ? tts[0].value : undefined;
  return inputs?.prompt?.text ?? node?.properties?.prompt?.text;
}

function verifyStoredFlow(stored, expected, step) {
  requireValue(flowName(stored) === expected.name, `${step} did not confirm the flow name.`);
  requireValue(Array.isArray(stored.nodes) && Array.isArray(stored.edges), `${step} did not return a flow graph.`);
  const nodes = new Map(stored.nodes.map((node) => [node.name, node]));
  requireValue(stored.nodes.length === expected.nodes.length && expected.nodes.every((node) => nodes.has(node.name)),
    `${step} did not confirm the expected activities.`);
  const connections = (edges) => edges.map((edge) => JSON.stringify(edgeParts(edge))).sort().join('\n');
  requireValue(connections(stored.edges) === connections(expected.edges), `${step} did not confirm the expected connections.`);
  for (const node of expected.nodes) {
    const prompt = readPrompt(node);
    if (typeof prompt === 'string') {
      requireValue(readPrompt(nodes.get(node.name)) === prompt, `${step} did not confirm the prompt for ${node.name}.`);
    }
  }
}

async function validateSource(config, flow) {
  const result = await request(config, 'Validate flow', 'POST', '/v2/flows:validate', flow);
  if (result?.valid !== true) {
    const detail = result?.errors?.[0]?.message;
    throw new Error(typeof detail === 'string' ? detail.replace(/[\r\n]/g, ' ').slice(0, 240) : 'Flow validation failed.');
  }
  console.log(`Webex validation passed for ${flow.name}.`);
}

async function findOrImport(config, flow) {
  const current = await findFlow(config, flow.name);
  if (current) return { metadata: current, created: false };
  try {
    const result = await request(config, 'Import draft', 'POST', '/v2/flows:import?overwrite=false&flowType=FLOW', flow);
    return { metadata: result?.flow, created: true };
  } catch (error) {
    if (error instanceof WebexHttpError && error.status === 409) {
      const existing = await findFlow(config, flow.name);
      if (existing) return { metadata: existing, created: false };
    }
    throw error;
  }
}

async function confirmPublish(config, flow, flowId, previousTag, published) {
  const newTag = (metadata) => {
    const tag = labelVersion(metadata, config.label);
    return tag?.flowVersionId !== previousTag?.flowVersionId ? tag : undefined;
  };
  let tag = newTag(published);
  for (let attempt = 0; !tag && attempt < 4; attempt += 1) {
    const metadata = await findFlow(config, flow.name);
    if (metadata?.id === flowId && metadata.status === 'Published') tag = newTag(metadata);
    if (!tag && attempt < 3) await delay(1000);
  }
  requireValue(tag, `Webex accepted publishing, but the new ${config.label} version could not be verified.`);
  const stored = await request(config, 'Read tagged version', 'GET', `/v2/flows/${flowId}:export?version=${tag.flowVersionId}`);
  verifyStoredFlow(stored, flow, 'Published version readback');
  return tag.versionNumber ?? stored.version;
}

async function deploy(config, flow, releaseCommit) {
  const { metadata, created } = await findOrImport(config, flow);
  const flowId = metadata?.id;
  requireValue(objectId.test(flowId ?? '') && ['Draft', 'Published'].includes(metadata.status),
    'Webex did not confirm the flow ID and status.');
  const path = `/flows/${flowId}`;
  const draftPath = `/v2${path}`;
  await request(config, 'Lock flow', 'POST', `${path}:lock`);
  try {
    const current = await request(config, 'Read current draft', 'GET', draftPath);
    requireValue(flowName(current) === flow.name, 'The draft name does not match the release flow.');
    if (!created) {
      requireValue(Number.isInteger(current.version) && current.version >= 0, 'Webex did not return the current flow version.');
      await request(config, 'Save draft', 'POST', `${draftPath}?expectedVersion=${current.version}`, flow);
    }
    const saved = created ? current : await request(config, 'Read saved draft', 'GET', draftPath);
    verifyStoredFlow(saved, flow, 'Draft readback');
    const validation = await request(config, 'Validate stored draft', 'GET', `${draftPath}:validate?versionId=draft`);
    requireValue(validation?.valid === true, 'The stored draft did not pass Webex validation.');

    const published = await request(config, 'Publish flow', 'POST', `${path}:publish`, {
      tagIds: [config.label],
      comment: `Cisco Live demo release ${releaseCommit}`,
    });
    const version = await confirmPublish(config, flow, flowId, labelVersion(metadata, config.label), published);
    const summary = `Verified ${flow.name} with the ${config.label} label${Number.isInteger(version) ? ` (version ${version})` : ''}.`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${summary}\n`);
  } finally {
    await request(config, 'Unlock flow', 'POST', `${path}:unlock`).catch((error) => console.warn(error.message));
  }
}

async function forEachFlow(entries, action) {
  for (const entry of entries) {
    try {
      await action(entry.flow);
    } catch (error) {
      throw new Error(`${entry.name}: ${error.message}`);
    }
  }
}

async function main() {
  const mode = process.argv[2];
  requireValue(['plan', 'check', 'validate', 'deploy'].includes(mode), 'Usage: node scripts/flow.mjs plan|check|validate|deploy');
  if (mode === 'plan') {
    const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' ? process.env.WXCC_MANUAL_FLOW ?? '' : undefined;
    const plan = createPlan(process.env.GITHUB_SHA, process.env.FLOW_BASE_SHA, manual);
    await forEachFlow(selectedFlows(JSON.stringify(plan)), checkFlow);
    recordPlan(plan);
    return;
  }

  requireValue(mode === 'check' || process.env.FLOW_PLAN, 'A reviewed flow plan is required for tenant API actions.');
  const entries = selectedFlows(process.env.FLOW_PLAN);
  await forEachFlow(entries, checkFlow);
  if (mode === 'check') {
    console.log(`Local checks passed for ${entries.length} flow(s).`);
    return;
  }
  if (!entries.length) return;

  const config = settings();
  await forEachFlow(entries, (flow) => validateSource(config, flow));
  if (mode === 'validate') return;
  requireValue(['Dev', 'Live'].includes(config.label), 'Set WXCC_LABEL to Dev or Live.');
  const { commit } = JSON.parse(process.env.FLOW_PLAN);
  await forEachFlow(entries, (flow) => deploy(config, flow, commit));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tenant_hash=${config.tenantHash}\n`);
}

main().catch((error) => {
  console.error(`Flow release failed. ${error.message}`);
  process.exitCode = 1;
});
