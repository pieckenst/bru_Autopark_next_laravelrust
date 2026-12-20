"""Generate review-only bus traces along mapped roads, never timetable or matrix imports."""
import math
import re
from collections import defaultdict

from road_matrix import LocalGraph, distance, read


def key(name):
    words = re.sub(r"[\W_]+", " ", name.lower().replace("ё", "е")).split()
    words = [w for w in words if w not in {"ул", "улица", "вуліца", "остановка", "ост"}]
    return re.sub(r"\b(?:средняя )?школа\b", "сш", " ".join(words))


def projection(p, a, b):
    # Right-hand boarding only. Off-road distance is used for matching, never for a route length.
    scale = math.cos(math.radians(p[1]))
    x, y = (b[0] - a[0]) * scale, b[1] - a[1]
    u, v = (p[0] - a[0]) * scale, p[1] - a[1]
    if x * v > y * u or x * x + y * y == 0:
        return None
    t = (u * x + v * y) / (x * x + y * y)
    if not 0 <= t <= 1:
        return None
    q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    return distance(p, q), q


def anchors(graph, places):
    index = defaultdict(list)
    for position in places:
        if position["kind"] != "stop" or len(position["points"]) != 1:
            continue
        p = position["points"][0]
        index[math.floor(p[0] * 500), math.floor(p[1] * 500)].append(position)
    nearest = defaultdict(list)
    for start, edges in graph.edges.items():
        for end, way, _, _ in edges:
            if start in graph.blocked or end in graph.blocked:
                continue
            a, b = graph.xy[start], graph.xy[end]
            # Index the entire bounding box of each edge, not just its endpoints.
            x, y = sorted([math.floor(a[0] * 500), math.floor(b[0] * 500)])
            u, v = sorted([math.floor(a[1] * 500), math.floor(b[1] * 500)])
            for i in range(x - 1, y + 2):
                for j in range(u - 1, v + 2):
                    for place in index.get((i, j), ()):
                        hit = projection(place["points"][0], a, b)
                        if hit and hit[0] <= 25:
                            nearest[place["id"]].append((hit[0], (end, start, way), hit[1]))
    result = defaultdict(dict)
    for place in places:
        hits = sorted(nearest[place["id"]])
        for offset, edge, xy in hits:
            if offset > hits[0][0] + 1:
                break
            for name in place["name"].split(" · "):
                title = key(name)
                if title and title != "по требованию":
                    result[title][edge] = (xy, place["id"])
    return result


def topology(graph, places):
    """Expand directed edge states once, preserving turn history between stops."""
    indices, states, rows = {}, [], []

    def index(state):
        if state not in indices:
            indices[state] = len(states)
            states.append(state)
        return indices[state]

    matches = {}
    for name, options in anchors(graph, places).items():
        matches[name] = [[index((*edge, ())), xy, stop] for edge, (xy, stop) in options.items()]
    for state in states:
        # States discovered in this loop are processed in the same queue.
        if len(states) > 250000:
            raise ValueError("Use a smaller urban road extract")
        node, previous, way, pending = state
        next_states = [index(nxt) for nxt, _, _ in graph.steps(state) if nxt[0] not in graph.blocked]
        base = indices.get((node, previous, way, ()), -1)
        rows.append([graph.xy[node], base, next_states])
    return {"matches": matches, "edges": rows}


def previews(paths, places, params):
    elements, dates = {}, []
    for path in paths:
        data = read(path)
        if data.get("remark") or not data.get("osm3s", {}).get("timestamp_osm_base"):
            raise ValueError("Incomplete OSM input")
        dates.append(data["osm3s"]["timestamp_osm_base"])
        for e in data["elements"]:
            elements[e["type"], e["id"]] = e
    graph = LocalGraph({"elements": list(elements.values())}, params)
    return {**topology(graph, places), "dates": dates, "excluded": len(graph.warnings),
            "profile": {k: params[k] for k in ("speed_kmh", "maxweight", "maxaxleload", "maxwidth",
                                                "maxlength", "maxheight") if k in params}}
