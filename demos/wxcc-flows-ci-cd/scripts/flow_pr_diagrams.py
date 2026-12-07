"""Compare FlowV2 graphs and generate Mermaid diagrams for draft PRs."""

import json
import re
from collections import Counter


PORT_ALIASES = {'done': 'out', 'NewPhoneContact': 'out', 'defaultBranch': 'default'}
STYLES = {
    'added': 'stroke:#1a7f37,stroke-width:3px',
    'removed': 'stroke:#d1242f,stroke-width:3px,stroke-dasharray:5 3',
    'modified': 'stroke:#bf8700,stroke-width:3px',
}


def graph_parts(graph):
    """Index node settings by activity name and connections by their routing fields."""
    nodes = {}
    for node in graph['nodes']:
        settings = {key: value for key, value in node.items() if key not in ('id', 'position')}
        nodes[node['name']] = json.dumps(settings, sort_keys=True)
    edges = Counter()
    for edge in graph['edges']:
        source = edge.get('from') or edge['from_node']
        target = edge.get('to') or edge['to_node']
        condition = edge.get('condition') or edge['from_port']
        condition = PORT_ALIASES.get(condition, condition)
        settings = {key: value for key, value in edge.items() if key not in (
            'from', 'from_node', 'to', 'to_node', 'condition', 'from_port', 'id', 'key', 'position',
        )}
        if settings.get('properties') == {}:
            del settings['properties']
        # A separate source port can carry routing information alongside a condition.
        port = edge.get('from_port')
        if port and PORT_ALIASES.get(port, port) != condition:
            settings['from_port'] = PORT_ALIASES.get(port, port)
        edges[source, condition, target, json.dumps(settings, sort_keys=True)] += 1
    return nodes, edges


def escape_label(text, entity_prefix='#'):
    """Encode punctuation that could be interpreted as Mermaid or Markdown syntax."""
    return re.sub(r'[^\w .-]', lambda match: f'{entity_prefix}{ord(match[0])};', text)


def diagram(nodes, edges, other_nodes, other_edges, status):
    """Render one version with highlights only on changed activities and connections."""
    if not nodes:
        return '_No graph in this version._'
    if sum(edges.values()) > 500:
        return '_Diagram exceeds the Mermaid connection limit. See **Files changed** for details._'

    lines = ['flowchart TD']
    node_ids = {name: f'n{index}' for index, name in enumerate(sorted(nodes))}
    for name, node_id in node_ids.items():
        change = status if name not in other_nodes else ''
        if name in other_nodes and nodes[name] != other_nodes[name]:
            change = 'modified'
        label = escape_label(name)
        if change:
            label += f' - {change}'
        lines.append(f'  {node_id}["{label}"]')
        if change:
            lines.append(f'  style {node_id} {STYLES[change]}')

    unchanged_edges = edges & other_edges
    link_styles = []
    for index, edge in enumerate(sorted(edges.elements())):
        source, condition, target, _ = edge
        label = escape_label(condition)
        if unchanged_edges[edge]:
            unchanged_edges[edge] -= 1
        else:
            label += f' - {status}'
            link_styles.append(f'  linkStyle {index} {STYLES[status]}')
        lines.append(f'  {node_ids[source]} -->|"{label}"| {node_ids[target]}')
    return '\n'.join(['```mermaid', *lines, *link_styles, '```'])


def event_graphs(events):
    """Index documented event-handler graphs or signal an unfamiliar event format."""
    if events is None:
        return {}
    if isinstance(events, list) and all(
        isinstance(graph, dict) and isinstance(graph.get('event'), str) for graph in events
    ):
        return {graph['event']: graph for graph in events}
    return None


def graph_diff(before, after):
    """Describe the changes to the main flow and documented event-handler graphs."""
    empty = {'nodes': [], 'edges': []}
    old_events = (before or {}).get('eventFlows')
    new_events = after.get('eventFlows')
    graph_pairs = [('Main flow', before or empty, after)]
    old_event_graphs, new_event_graphs = event_graphs(old_events), event_graphs(new_events)
    if old_event_graphs is not None and new_event_graphs is not None:
        for event in sorted(old_event_graphs.keys() | new_event_graphs.keys()):
            graph_pairs.append((
                f'Event handler {escape_label(event, entity_prefix="&#")}',
                old_event_graphs.get(event, empty), new_event_graphs.get(event, empty),
            ))

    sections = []
    for title, old_graph, new_graph in graph_pairs:
        try:
            old_nodes, old_edges = graph_parts(old_graph)
            new_nodes, new_edges = graph_parts(new_graph)
            if old_nodes == new_nodes and old_edges == new_edges:
                continue
            old_picture = diagram(old_nodes, old_edges, new_nodes, new_edges, 'removed')
            new_picture = diagram(new_nodes, new_edges, old_nodes, old_edges, 'added')
        except (KeyError, TypeError, AttributeError):
            sections.extend([f'### {title}', 'This graph could not be diagrammed. See **Files changed**.'])
            continue
        sections.extend([
            f'### {title}',
            '**Before (main at export)**',
            old_picture,
            '**After (this PR)**',
            new_picture,
        ])

    if old_events != new_events and (old_event_graphs is None or new_event_graphs is None):
        sections.append('Review changes to the exported event configuration under **Files changed**.')
    if not sections:
        sections.append('No activity or routing changes to diagram. See **Files changed** for the JSON diff.')

    body = '\n\n'.join(['## Flow visual diff', *sections])
    # Leave room for the rest of the PR description and stay below Mermaid's text limit.
    if len(body) > 45000:
        return '## Flow visual diff\n\nDiagrams exceed the size limit. Review the flow under **Files changed**.'
    return body
