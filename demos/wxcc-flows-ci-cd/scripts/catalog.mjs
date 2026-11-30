import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const directory = 'demos/wxcc-flows-ci-cd/flows/';
const previousDirectory = 'demos/flow-cicd/flows/';
const commitId = /^(?!0{40}$)[0-9a-f]{40}$/;

export function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function flowName(flow) {
  return flow?.flowName ?? flow?.name;
}

function git(...args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function parseFlow(source, file) {
  let flow;
  try {
    flow = JSON.parse(source);
  } catch {
    throw new Error(`Invalid JSON in ${JSON.stringify(file)}.`);
  }
  const name = flowName(flow);
  requireValue(typeof name === 'string' && name.trim() === name && name.length > 0 && !/[\u0000-\u001f\u007f]/.test(name),
    `A stable flow name is required in ${JSON.stringify(file)}.`);
  requireValue(flow.name === undefined || flow.name === name, `Conflicting name fields in ${JSON.stringify(file)}.`);
  const digest = createHash('sha256').update(source).digest('hex');
  return { file, name, digest, flow: { ...flow, name } };
}

function addEntry(entries, item) {
  const key = item.name.toLowerCase();
  requireValue(!entries.has(key), `Multiple files define the flow ${item.name}.`);
  entries.set(key, item);
}

function listFlows(commit, directories = [directory]) {
  const entries = new Map();
  for (const entry of git('ls-tree', '-rz', '--full-tree', commit, '--', ...directories).split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const file = entry.slice(tab + 1);
    if (!file.endsWith('.flow.json')) continue;
    requireValue(/^100(?:644|755) blob /.test(entry.slice(0, tab)), `Flow ${JSON.stringify(file)} must be a regular file.`);
    addEntry(entries, parseFlow(git('show', `${commit}:${file}`), file));
  }
  return entries;
}

function describe(item, change, head, base) {
  const range = base ? `${base}..${head}` : head;
  // Prefer the commit that changed the flow file over GitHub's generated merge message.
  const publishNote = git('log', '-1', '--no-merges', '--full-history', '--format=%B', range, '--', item.file).trim()
    || git('show', '-s', '--format=%B', head).trim()
    || `Release commit ${head}`;
  return { file: item.file, name: item.name, digest: item.digest, change, publishNote };
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

export function createPlan(head, base, manualName) {
  requireValue(commitId.test(head ?? ''), 'A valid release commit is required.');
  const current = listFlows(head);
  if (manualName !== undefined) {
    const selected = current.get(manualName.toLowerCase());
    requireValue(selected?.name === manualName, 'Select the exact name of one flow in the release directory.');
    return { commit: head, flows: [describe(selected, 'manual', head)], retirements: [] };
  }

  requireValue(commitId.test(base ?? ''), 'No previous commit is available for this event. Select one flow in a manual run.');
  // Compare older base commits at their original path so the rename deploys nothing.
  const previous = listFlows(base, [directory, previousDirectory]);
  const flows = [];
  for (const [key, item] of current) {
    const original = previous.get(key);
    if (original?.digest === item.digest || (original &&
      JSON.stringify(canonicalize(original.flow)) === JSON.stringify(canonicalize(item.flow)))) continue;
    flows.push(describe(item, original ? 'changed' : 'new', head, base));
  }
  const retirements = Array.from(previous)
    .filter(([key]) => !current.has(key))
    .map(([, { name, file }]) => ({ name, file }));
  return { commit: head, flows, retirements };
}

export function selectedFlows(serializedPlan) {
  if (serializedPlan === undefined) {
    const entries = new Map();
    const files = new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', directory).split('\0'));
    for (const file of files) {
      if (!file.endsWith('.flow.json')) continue;
      const path = join(repoRoot, file);
      const stats = lstatSync(path, { throwIfNoEntry: false });
      if (!stats) continue;
      requireValue(stats.isFile(), `Flow ${JSON.stringify(file)} must be a regular file.`);
      addEntry(entries, parseFlow(readFileSync(path, 'utf8'), file));
    }
    return [...entries.values()];
  }
  const head = git('rev-parse', 'HEAD').trim();
  const current = listFlows(head);

  const plan = JSON.parse(serializedPlan);
  requireValue(plan?.commit === head && Array.isArray(plan.flows), 'The flow plan must match the checked out commit.');
  const seen = new Set();
  return plan.flows.map((entry) => {
    const match = current.get(entry.name.toLowerCase());
    requireValue(match?.name === entry.name && match.file === entry.file && match.digest === entry.digest && !seen.has(entry.name),
      `The flow plan did not match a unique file for ${entry.name}.`);
    requireValue(typeof entry.publishNote === 'string' && entry.publishNote.trim(), `The flow plan has no publish note for ${entry.name}.`);
    seen.add(entry.name);
    return { ...match, publishNote: entry.publishNote };
  });
}

export function recordPlan(plan) {
  const lines = plan.flows.map(({ name, file, change, publishNote }) =>
    `${change}: ${name} (${JSON.stringify(file)})\n  Publish note: ${JSON.stringify(publishNote)}`);
  const result = lines.length ? lines.join('\n') : 'No new or changed flow definitions.';
  const retirements = plan.retirements.map(({ name, file }) =>
    `Retirement requested: ${name} (${JSON.stringify(file)})`).join('\n');
  console.log(result);
  if (retirements) console.log(retirements);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `flow_plan=${JSON.stringify(plan)}\nhas_flows=${plan.flows.length > 0}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const retirementSummary = retirements
      ? `\n### Flow retirements\n\nThese flows were removed from Git. Tenant deletion requires a separate action in Webex Control Hub.\n\n\`\`\`text\n${retirements}\n\`\`\`\n`
      : '';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Flow release plan\n\n\`\`\`text\n${result}\n\`\`\`\n${retirementSummary}`);
  }
}
