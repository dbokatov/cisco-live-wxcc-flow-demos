#!/usr/bin/env python3
"""Export a published FlowV2 definition and optionally open a draft PR."""

import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import tempfile
import warnings
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID, uuid4

from flow_pr_diagrams import graph_diff


DEMO = Path('demos/wxcc-flows-ci-cd')
CATALOG = DEMO / 'flows'
PROJECT_ID = '5e5c9ad6d61f870d6d778c1b'
OBJECT_ID = re.compile(r'[0-9a-f]{24}', re.IGNORECASE)
REGIONS = {'us1', 'ca1', 'eu1', 'eu2', 'anz1', 'jp1', 'sg1'}
EXPORT_METADATA = {
    'id', 'flowId', 'orgId', 'projectId', 'version', 'versionId', 'status',
    'createdBy', 'createdDate', 'lastModifiedBy', 'lastModifiedDate', 'comment',
}
REVIEW_FIELDS = {
    'destination', 'fallbackQueue', 'mediaDestinationId', 'subflowId', 'subflowVersion',
    'callerId', 'connectorId', 'httpRequestUrl', 'httpRequestBody', 'httpRequestHeaders',
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """Keep the bearer token on the configured Webex gateway by rejecting redirects."""
        return None


def webex_config(settings):
    """Validate the authoring tenant settings and return its project URL and token."""
    token = settings.get('WXCC_AUTHOR_ACCESS_TOKEN', '').strip()
    if not token or any(char in token for char in '\r\n'):
        raise ValueError('Set WXCC_AUTHOR_ACCESS_TOKEN to an authoring tenant token with cjp:config_read.')
    try:
        org = str(UUID(settings.get('WXCC_AUTHOR_ORG_ID', '')))
    except ValueError:
        raise ValueError('Set WXCC_AUTHOR_ORG_ID to the Webex organization UUID.') from None

    root = settings.get('WXCC_AUTHOR_API_ROOT', '').strip().rstrip('/')
    if not root:
        dc = settings.get('WXCC_AUTHOR_DC', '').strip().lower()
        if dc not in REGIONS:
            raise ValueError('Set WXCC_AUTHOR_DC to a supported region such as us1 or eu2, or set WXCC_AUTHOR_API_ROOT.')
        root = f'https://api.wxcc-{dc}.cisco.com'
    parsed = urlsplit(root)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Use an HTTPS API root without credentials, query parameters, or a fragment.')
    return f'{root}/{org}/project/{PROJECT_ID}', token


def prompt_webex_settings():
    """Collect tenant settings for this run and require hidden input for the token."""
    api_root = input('Webex CC API root: ').strip()
    org_id = input('Webex CC organization ID: ').strip()
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        try:
            token = getpass.getpass('Webex CC access token: ')
        except getpass.GetPassWarning:
            raise ValueError('Use an interactive terminal that can hide the access token.') from None
    return {
        'WXCC_AUTHOR_API_ROOT': api_root,
        'WXCC_AUTHOR_ORG_ID': org_id,
        'WXCC_AUTHOR_ACCESS_TOKEN': token,
    }


def webex_get(project, token, path, operation):
    """Read JSON from Webex and report failures without printing the response body."""
    request = Request(project + path, headers={'Authorization': f'Bearer {token}', 'Accept': 'application/json'})
    try:
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        raise ValueError(f'Webex {operation} returned HTTP {error.code}. Check the token, API root, and org.') from None
    except (URLError, TimeoutError, json.JSONDecodeError):
        raise ValueError(f'Webex {operation} did not return a usable response.') from None


def find_flow(project, token, name):
    """Search the paged flow list for an exact name match."""
    for page in range(100):
        query = urlencode(dict(flowType='FLOW', partialNameSearch=name, includePagination='true', page=page, size=50))
        result = webex_get(project, token, f'/flows?{query}', 'flow lookup')
        items = result if isinstance(result, list) else result.get('data') if isinstance(result, dict) else None
        if not isinstance(items, list):
            raise ValueError('Webex returned an unexpected flow list shape.')
        matches = [item for item in items if isinstance(item, dict) and item.get('name') == name]
        if len(matches) > 1:
            raise ValueError(f'Multiple flows have the exact name {name!r}.')
        if matches:
            return matches[0]
        total_pages = result.get('totalPages') if isinstance(result, dict) else None
        if isinstance(result, dict) and not isinstance(total_pages, int):
            pagination = result.get('pagination')
            total_pages = pagination.get('totalPages') if isinstance(pagination, dict) else None
        last_page = page + 1 >= total_pages if isinstance(total_pages, int) else len(items) < 50
        if last_page:
            break
    raise ValueError(f'No exact flow named {name!r} found. Check the name and authoring tenant.')


def export_flow(name, label, version_id, settings):
    """Resolve the requested label or version ID and download that published flow."""
    project, token = webex_config(settings)
    metadata = find_flow(project, token, name)
    flow_id = metadata.get('id')
    if not isinstance(flow_id, str) or not OBJECT_ID.fullmatch(flow_id):
        raise ValueError('Webex did not return a valid flow ID.')
    if version_id is None:
        tags = metadata.get('tags') or []
        versions = [tag.get('flowVersionId') for tag in tags if isinstance(tag, dict) and tag.get('id') == label]
        if len(versions) != 1 or not isinstance(versions[0], str) or not OBJECT_ID.fullmatch(versions[0]):
            raise ValueError(f'No published version with the {label} label. Publish the tested version or pass --version-id.')
        version_id = versions[0]
    query = urlencode({'version': version_id})
    flow = webex_get(project, token, f'/v2/flows/{flow_id}:export?{query}', 'FlowV2 export')
    return flow, version_id


def normalize(flow, name):
    """Check the FlowV2 export and remove server metadata while preserving the flow definition."""
    if not isinstance(flow, dict) or flow.get('flowType') != 'FLOW' or not all(
        isinstance(flow.get(key), list) for key in ('nodes', 'edges')
    ):
        raise ValueError('Expected a FlowV2 FLOW export with top-level nodes and edges.')
    export_name = flow.get('flowName')
    if export_name is None:
        export_name = flow.get('name')
    if export_name != name or flow.get('name', name) != name:
        raise ValueError('The export name does not match the requested Webex flow name.')
    if flow.get('status') == 'Draft':
        raise ValueError('Export the published version you tested before opening a PR.')
    return {key: value for key, value in flow.items() if key not in EXPORT_METADATA}


def fields_to_review(value):
    """Find populated fields that may need a resource mapping or privacy review."""
    found = set()
    if isinstance(value, dict):
        for key, child in value.items():
            if key in REVIEW_FIELDS and child not in (None, '', [], {}):
                found.add(key)
            found.update(fields_to_review(child))
    elif isinstance(value, list):
        for child in value:
            found.update(fields_to_review(child))
    return found


def command(*args, cwd=None, stdin=None):
    """Run a local command without passing along the Webex access token."""
    child_env = dict(os.environ, GIT_TERMINAL_PROMPT='0')
    child_env.pop('WXCC_AUTHOR_ACCESS_TOKEN', None)
    result = subprocess.run(args, cwd=cwd, input=stdin, text=True, capture_output=True, env=child_env, timeout=120)
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        raise ValueError(f'{args[0]} {args[1]} failed. {detail}')
    return result.stdout.strip()


def origin_repo(root):
    """Confirm that Git fetch and push use the same GitHub repository."""
    fetch = command('git', 'remote', 'get-url', 'origin', cwd=root)
    push = command('git', 'remote', 'get-url', '--push', 'origin', cwd=root)

    def parse(remote):
        """Extract the GitHub owner and repo from a supported remote URL."""
        match = re.fullmatch(r'(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+/[\w.-]+?)(?:\.git)?/?', remote)
        if not match:
            raise ValueError('Set origin to your target github.com repository using a standard HTTPS or SSH URL.')
        return match.group(1)

    repo = parse(fetch)
    if repo.lower() != parse(push).lower():
        raise ValueError('Use the same GitHub repository for the origin fetch and push URLs.')
    return repo


def repository_path(worktree, name, slug):
    """Reuse the file for an existing flow name or choose a path for a new flow."""
    catalog = worktree / CATALOG
    if not catalog.is_dir():
        raise ValueError(f'The target main branch does not contain {CATALOG}.')
    matches = []
    for file in catalog.rglob('*.flow.json'):
        with file.open(encoding='utf-8') as source:
            flow = json.load(source)
        if not isinstance(flow, dict):
            raise ValueError(f'{file.name} must contain a FlowV2 object.')
        current = flow.get('flowName') or flow.get('name')
        if isinstance(current, str) and current.casefold() == name.casefold():
            if current != name:
                raise ValueError(f'A different spelling of this flow name already exists in {file.name}.')
            matches.append(file)
    if len(matches) > 1:
        raise ValueError('Multiple files already define this flow in the repository.')
    if matches:
        return matches[0]
    target = catalog / f'{slug}.flow.json'
    if target.exists():
        raise ValueError(f'{target.name} already defines a different flow.')
    return target


def create_pr(root, repo, name, slug, content, message, fields):
    """Check and commit the flow in a temporary worktree, then push and open a draft PR."""
    flow = json.loads(content)
    branch = f'flow/{slug}-{uuid4().hex[:8]}'
    command('git', 'fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main', cwd=root)
    description = f'Exported FlowV2 definition for `{name}`.\n\nAdd the tested Webex version and call results before merging.'
    if fields:
        description += f'\n\nReview DEV and PROD bindings for: {", ".join(sorted(fields))}.'
    with tempfile.TemporaryDirectory(prefix='wxcc-flow-pr-') as temp:
        worktree = Path(temp) / 'repo'
        command('git', 'worktree', 'add', '--detach', str(worktree), 'origin/main', cwd=root)
        try:
            file = repository_path(worktree, name, slug)
            existing = json.loads(file.read_text(encoding='utf-8')) if file.exists() else None
            if json.dumps(existing, sort_keys=True) == json.dumps(flow, sort_keys=True):
                print(f'{name} already matches main. No PR to create.')
                return
            file.write_text(content, encoding='utf-8')
            print(command('node', str(DEMO / 'scripts/flow.mjs'), 'check', cwd=worktree))
            description += f'\n\n{graph_diff(existing, flow)}'
            command('git', 'switch', '-c', branch, cwd=worktree)
            command('git', 'add', '--', str(file.relative_to(worktree)), cwd=worktree)
            command('git', 'commit', '-m', message, cwd=worktree)
            command('git', 'push', '-u', 'origin', branch, cwd=worktree)
            print(f'Pushed branch {branch} to {repo}.')
            print(command('gh', 'pr', 'create', '--repo', repo, '--base', 'main', '--head', branch,
                          '--draft', '--title', message, '--body-file', '-', cwd=worktree, stdin=description))
        finally:
            command('git', 'worktree', 'remove', '--force', str(worktree), cwd=root)


def main():
    """Save a local preview and open a draft PR when requested."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('flow_name', nargs='?', help='exact Webex CC flow name (omit for interactive prompts)')
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--label', choices=['Test', 'Dev', 'Live', 'Latest'],
                        help='published label to export (default: Latest interactively, otherwise Test)')
    source.add_argument('--version-id', help='export a specific published version ID')
    source.add_argument('--from-file', type=Path, help='use a reviewed local FlowV2 file')
    parser.add_argument('--create-pr', action='store_true', help='push the flow on a branch and open a draft PR')
    parser.add_argument('--message', help='commit message, PR title, and Webex publish note (prompts during interactive PR creation if omitted)')
    args = parser.parse_args()

    if args.version_id is not None and not OBJECT_ID.fullmatch(args.version_id):
        raise ValueError('--version-id must be the 24-character Webex version object ID.')

    interactive = args.flow_name is None
    settings = os.environ
    name = args.flow_name
    if interactive:
        if not sys.stdin.isatty():
            parser.error('pass the flow name when running without an interactive terminal')
        if not args.from_file:
            settings = prompt_webex_settings()
        name = input('Webex CC flow name: ').strip()

    slug = re.sub(r'[^A-Za-z0-9_-]+', '-', name).lower().strip('-_')[:80]
    if not slug or name != name.strip() or any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise ValueError('Use a valid Webex flow name that can be represented as a filename.')
    message = args.message or f'Export Webex flow {name}'
    if not message.strip() or any(char in message for char in '\r\n'):
        raise ValueError('Use a nonempty single line for --message.')

    if args.from_file:
        flow = json.loads(args.from_file.read_text(encoding='utf-8'))
    else:
        label = args.label or ('Latest' if interactive else 'Test')
        flow, version = export_flow(name, label, args.version_id, settings)
        print(f'Exported {name} from Webex version {version}.')
    flow = normalize(flow, name)
    content = json.dumps(flow, indent=2, ensure_ascii=False) + '\n'
    fields = fields_to_review(flow)
    preview = Path(tempfile.mkdtemp(prefix='wxcc-flow-export-')) / f'{slug}.flow.json'
    preview.write_text(content, encoding='utf-8')
    print(f'FlowV2 preview: {preview}')
    if fields:
        print(f'Check tenant-specific or sensitive values in: {", ".join(sorted(fields))}.')
    if args.create_pr:
        root = Path(command('git', 'rev-parse', '--show-toplevel'))
        repo = origin_repo(root)
        print(f'Draft PR target: {repo}, base branch main.')
        in_terminal = sys.stdin.isatty()
        if not args.from_file:
            print('Review the preview before pushing it. A draft PR in a public repo is visible.')
        if args.message is None and in_terminal:
            message = input(f'Commit message (Webex publish note) [{message}]: ').strip() or message
        if not args.from_file and (not in_terminal or input('Type push to continue: ').strip() != 'push'):
            print('Preview saved. To submit it later, use --from-file with --create-pr.')
            return
        create_pr(root, repo, name, slug, content, message, fields)


if __name__ == '__main__':
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        print('\nExport cancelled.', file=sys.stderr)
        sys.exit(1)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(f'Export stopped: {error}', file=sys.stderr)
        sys.exit(1)
