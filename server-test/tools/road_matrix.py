"""Build a reviewable matrix import from a small Overpass graph or offline provider responses."""
import argparse
import heapq
import json
import math
import os
import tempfile
from collections import defaultdict, deque
from pathlib import Path


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write_json_atomic(target, payload, **options):
    """Publish a complete file exclusively, on the same filesystem (NTFS or POSIX)."""
    target = Path(target)
    # Private staging directory, normal file mode filtered by the process umask.
    with tempfile.TemporaryDirectory(dir=target.parent) as directory:
        path = Path(directory) / "output"
        with path.open("x", encoding="utf-8") as file:
            json.dump(payload, file, ensure_ascii=False, allow_nan=False, **options)
            file.flush()
            os.fsync(file.fileno())
        os.link(path, target)


def distance(a, b):
    # Length of one mapped road segment, never an origin/destination fallback.
    x, y = map(math.radians, a)
    u, v = map(math.radians, b)
    h = math.sin((y - v) / 2) ** 2 + math.cos(y) * math.cos(v) * math.sin((x - u) / 2) ** 2
    return 12_742_000 * math.asin(math.sqrt(min(1, h)))


def permits(tags):
    for key in ("bus", "psv", "motor_vehicle", "vehicle", "access"):
        if key in tags:
            return tags[key] in ("yes", "designated", "permissive", "official")
    return True


def fits(tags, parameters):
    for key in ("maxheight", "maxwidth", "maxweight", "maxlength", "maxaxleload"):
        if key in tags:
            try:
                if key not in parameters or not 0 < parameters[key] <= float(tags[key]):
                    return False
            except ValueError:
                return False
        if any(tag.startswith(key + ":") for tag in tags):
            return False
    return True


def measurement(points, metres, seconds):
    if len(points) > 2000:
        raise ValueError("Geometry exceeds the importer limit of 2000 coordinates")
    if not (len(points) >= 2 and all(map(valid_point, points)) and any(p != points[0] for p in points)
            and 0 < metres <= 1000000 and 0 < seconds <= 172800):
        raise ValueError("Empty route or duration")
    return {"geometry": {"type": "LineString", "coordinates": points},
            "meters": max(1, round(metres)), "seconds": math.ceil(seconds), "time_basis": "model"}


def valid_point(p):
    return (isinstance(p, (list, tuple)) and len(p) == 2 and
            all(type(x) in (float, int) and math.isfinite(x) and abs(x) <= bound
                for x, bound in zip(p, (180, 90))))


def restriction_for_bus(tags):
    if {"bus", "psv", "motor_vehicle", "vehicle"} & {v.strip() for v in tags.get("except", "").split(";")}:
        return None
    for category in ("bus", "psv", "motor_vehicle", "vehicle", ""):
        key = "restriction" + (":" + category if category else "")
        if key + ":conditional" in tags:
            return "conditional"
        if key in tags:
            return tags[key]
    # An untagged relation is ambiguous. Explicitly unrelated vehicle classes are irrelevant.
    return None if any(k.startswith("restriction:") for k in tags) else "unknown"


def node_access(tags, parameters):
    return permits(tags) and fits(tags, parameters) and not any(k.endswith(":conditional") for k in tags)


def address_index(data):
    """Match exact address tags locally. A building is evidence, never a road endpoint."""
    if data.get("remark"):
        raise ValueError("Incomplete address source")
    nodes = {e["id"]: [e.get("lon"), e.get("lat")] for e in data["elements"] if e["type"] == "node"}
    matches = defaultdict(list)
    for e in data["elements"]:
        tags = e.get("tags", {})
        key = (tags.get("addr:street"), tags.get("addr:housenumber"))
        if not all(isinstance(part, str) and part.strip() for part in key):
            continue
        ids = [e["id"]] if e["type"] == "node" else e.get("nodes", [])
        if ids and all(n in nodes and valid_point(nodes[n]) for n in ids):
            matches[key].append({"object": f"{e['type']}/{e['id']}", "points": [nodes[n] for n in ids]})
    return matches


class NoDirectedPath(ValueError):
    """Exhausted the directed search without reaching a permitted arrival."""


class LocalGraph:
    """Directed OSM segments, no implicit U-turns or gap filling."""

    def __init__(self, path, parameters, address_source=None):
        data = path if isinstance(path, dict) else read(path)
        self.addresses = address_index(read(address_source) if address_source and address_source != path else data)
        if data.get("remark") or not 0 < parameters["speed_kmh"] <= 120:
            raise ValueError("Incomplete graph or invalid model speed")
        self.edges = defaultdict(list)
        self.only = defaultdict(set)
        self.denied = defaultdict(set)
        self.sequences = defaultdict(list)
        self.warnings = []
        self.excluded_ways = set()
        self.incomplete = []
        self.timestamp = data.get("osm3s", {}).get("timestamp_osm_base")
        nodes = {e["id"]: e for e in data["elements"] if e["type"] == "node"}
        self.xy = {n: [x.get("lon"), x.get("lat")] for n, x in nodes.items()}
        if not nodes or not all(map(valid_point, self.xy.values())):
            raise ValueError("Missing or invalid WGS84 positions")
        self.closed = {n for n, x in nodes.items() if not node_access(x.get("tags", {}), parameters)}
        self.blocked = {n for n, x in nodes.items() if x.get("tags", {}).get("barrier")
                        not in (None, "toll_booth", "border_control")}
        self.barriers = {n: nodes[n]["tags"]["barrier"] for n in self.blocked}
        self.gates = {n for n in self.blocked if nodes[n]["tags"]["barrier"] == "gate"}
        ways = {e["id"]: e.get("nodes", []) for e in data["elements"] if e["type"] == "way"}
        for e in data["elements"]:
            tags = e.get("tags", {})
            if e["type"] != "relation" or tags.get("type") != "restriction":
                continue
            rule = restriction_for_bus(tags)
            if rule is not None:
                self.restriction(e, rule, ways)
        self.quarantined = {w: set(ways[w]) for w in self.excluded_ways if w in ways}
        for e in data["elements"]:
            tags = e.get("tags", {})
            if e["type"] != "way" or e["id"] in self.excluded_ways or not permits(tags):
                continue
            if tags.get("highway", "").removesuffix("_link") not in {
                "primary", "secondary", "tertiary", "trunk", "motorway", "residential",
                "unclassified", "busway", "service", "living_street"
            } or tags.get("service") in ("parking_aisle", "driveway", "drive-through"):
                continue
            if any(k.endswith(":conditional") for k in tags) or not fits(tags, parameters):
                continue
            if tags.get("surface") in ("sand", "mud", "dirt", "ground", "grass"):
                continue
            speed = parameters["speed_kmh"]
            if tags.get("maxspeed", "").isdigit():
                speed = min(speed, int(tags["maxspeed"]))
            if not speed:
                continue
            implied = tags.get("junction") == "roundabout" or tags["highway"] == "motorway"
            keys = ("oneway:bus", "oneway:psv", "oneway:motor_vehicle", "oneway:vehicle", "oneway")
            one = next((tags[k] for k in keys if k in tags), "yes" if implied else "no")
            if len(e.get("nodes", [])) < 2 or any(n not in nodes for n in e["nodes"]):
                self.warnings.append({"way": e["id"], "reason": "missing nodes"})
                continue
            if one not in ("yes", "true", "1", "no", "false", "0", "-1"):
                self.warnings.append({"way": e["id"], "reason": "unknown oneway"})
                continue
            forward = {k.removesuffix(":forward"): v for k, v in tags.items() if k.endswith(":forward")}
            backward = {k.removesuffix(":backward"): v for k, v in tags.items() if k.endswith(":backward")}
            for a, b in zip(e["nodes"], e["nodes"][1:]):
                if a in self.closed or b in self.closed or a == b:
                    continue
                metres = distance(self.xy[a], self.xy[b])
                if permits(forward) and one in ("yes", "true", "1", "no", "false", "0"):
                    self.edges[a].append((b, e["id"], metres, metres * 3.6 / speed))
                if permits(backward) and one in ("-1", "no", "false", "0"):
                    self.edges[b].append((a, e["id"], metres, metres * 3.6 / speed))

    def restriction(self, relation, rule, ways):
        members = relation.get("members", [])
        via = [m for m in members if m["role"] == "via"]
        incoming = [m["ref"] for m in members if m["role"] == "from" and m["type"] == "way"]
        outgoing = [m["ref"] for m in members if m["role"] == "to" and m["type"] == "way"]
        refs = {m["ref"] for m in members if m["type"] == "way"}
        def exclude(reason):
            if not refs:
                nodes = {m["ref"] for m in via if m["type"] == "node"}
                if not nodes or not nodes.issubset(self.xy):
                    raise ValueError("Cannot locate a damaged bus restriction")
                # A located but incomplete turn cannot be interpreted as permission.
                self.closed.update(nodes)
                self.warnings.append({"relation": relation.get("id"), "reason": reason, "nodes": sorted(nodes)})
                return
            self.excluded_ways.update(refs)
            self.warnings.append({"relation": relation.get("id"), "reason": reason, "ways": sorted(refs)})
        if not via or not incoming or not outgoing or not all(ways.get(w) for w in refs):
            roles = {"from": incoming, "via": via, "to": outgoing}
            self.incomplete.append({"relation": relation.get("id"),
                                    "missing_roles": sorted(k for k, members in roles.items() if not members),
                                    "missing_ways": sorted(w for w in refs if not ways.get(w))})
            return exclude("incomplete")
        if rule not in {"no_left_turn", "no_right_turn", "no_u_turn", "no_straight_on", "no_entry",
                        "no_exit", "only_left_turn", "only_right_turn", "only_straight_on"}:
            return exclude("unsupported rule")
        if len(via) == 1 and via[0]["type"] == "node":
            node = via[0]["ref"]
            if node not in self.xy or not all(node in ways[w] for w in refs):
                return exclude("disconnected turn")
            if rule == "no_u_turn" and set(incoming) & set(outgoing):
                if len(incoming) != 1 or len(outgoing) != 1 or ways[incoming[0]].count(node) != 1:
                    return exclude("ambiguous U-turn")
                # On a single way only the reverse edge is forbidden. The search
                # already rejects dest == previous, including at the via node.
                return
            for way in incoming:
                if rule.startswith("only_"):
                    key = (node, way)
                    self.only[key] = self.only[key].intersection(outgoing) if key in self.only else set(outgoing)
                else:
                    self.denied[node, way].update(outgoing)
            return
        if (len(incoming) != 1 or len(outgoing) != 1 or rule.startswith("only_")
                or any(m["type"] != "way" for m in via)):
            return exclude("ambiguous via ways")
        sequence = incoming + [m["ref"] for m in via] + outgoing
        joints = [set(ways[a]).intersection(ways[b]) for a, b in zip(sequence, sequence[1:])]
        if any(len(j) != 1 for j in joints) or len(set(sequence)) != len(sequence):
            return exclude("ambiguous junction")
        # Each step records the exact junction and outgoing way. A different approach is unaffected.
        steps = tuple((next(iter(j)), w) for j, w in zip(joints, sequence[1:]))
        self.sequences[sequence[0]].append(steps)

    def advance(self, pending, node, incoming, way):
        if way == incoming:
            return pending
        result = []
        for steps in (*pending, *self.sequences.get(incoming, ())):
            if steps[0] == (node, way):
                if len(steps) == 1:
                    return None
                result.append(steps[1:])
        return tuple(sorted(result))

    def verify_access(self, pair, prefix, node):
        address = pair.get(prefix + "_address")
        if address is None:
            return
        candidates = self.addresses.get((address["street"], address["number"]), ())
        chosen = [x for x in candidates if x["object"] == address["object"]]
        if len(chosen) != 1 or not address.get("verification") or address.get("road_node") != node:
            raise ValueError("Unconfirmed address or access node")
        if min(distance(p, self.xy[node]) for p in chosen[0]["points"]) > 300:
            raise ValueError("Address and road access need manual verification")

    def barrier_cost(self, origin, edges):
        # 0–1 BFS counts only intermediate barriers. No predecessor or track is stored.
        costs, queue = {origin: 0}, deque([origin])
        while queue:
            node = queue.popleft()
            cost = int(node != origin and node in self.blocked)
            total = costs[node] + cost
            for other in edges[node]:
                if total < costs.get(other, math.inf):
                    costs[other] = total
                    if cost:
                        queue.append(other)
                    else:
                        queue.appendleft(other)
        return costs

    def obstruction(self, pair):
        return self.diagnosis(pair)["status"]

    def diagnosis(self, pair):
        """Identify field checks, without constructing a route through forbidden edges."""
        start, end = pair["nodes"]
        if start not in self.xy or end not in self.xy or start == end:
            return {"status": "invalid_endpoints"}
        if {start, end} & (self.blocked - self.gates):
            return {"status": "blocked_endpoint"}
        forward, reverse = defaultdict(set), defaultdict(set)
        for u, edges in self.edges.items():
            for v, *_ in edges:
                forward[u].add(v)
                reverse[v].add(u)
        if (("depart_to" in pair and pair["depart_to"] not in forward[start]) or
                ("arrive_from" in pair and pair["arrive_from"] not in reverse[end])):
            return {"status": "missing_approach_edge"}

        def weak_component(origin):
            reached, stack = {origin}, [origin]
            while stack:
                node = stack.pop()
                neighbours = forward[node] | reverse[node]
                for neighbour in neighbours - reached:
                    reached.add(neighbour)
                    stack.append(neighbour)
            return reached

        left = self.barrier_cost(start, forward)
        if left.get(end) == 0:
            return {"status": "check_turns_and_approaches"}
        if end in left:
            # Ignore turns only for this lower bound, never for a matrix entry.
            right = self.barrier_cost(end, reverse)
            candidates = sorted(n for n in (left.keys() & right.keys() & self.blocked) - {start, end}
                                if left[n] + 1 + right[n] == left[end])
            return {"status": "barrier_cut", "minimum_barriers": left[end],
                    "survey_barriers": [{"node": n, "type": self.barriers[n], "wgs84": self.xy[n]}
                                        for n in candidates]}
        component = weak_component(start)
        if end in component:
            return {"status": "directed_cut"}
        other = weak_component(end)
        def boundary(nodes):
            return sorted(w for w, ids in self.quarantined.items() if ids & nodes and ids - nodes)
        return {"status": "disconnected_filtered_graph",
                "origin_component": {"size": len(component), "boundary_ways": boundary(component)},
                "target_component": {"size": len(other), "boundary_ways": boundary(other)}}

    def steps(self, state):
        """Legal continuations shared by deadhead routing and passenger trace previews."""
        node, previous, incoming, pending = state
        only = self.only.get((node, incoming))
        forbidden = self.denied.get((node, incoming), ())
        for dest, way, length, duration in self.edges.get(node, ()):
            if dest == previous or (only is not None and way not in only) or way in forbidden:
                continue
            suffix = self.advance(pending, node, incoming, way)
            if suffix is not None:
                yield (dest, node, way, suffix), length, duration

    def route(self, pair, *, closed_edge=None):
        start, end = pair["nodes"]
        if start == end or start not in self.xy or end not in self.xy:
            raise ValueError("Invalid road endpoints")
        if {start, end} & (self.blocked - self.gates):
            raise ValueError("Blocked endpoint")
        self.verify_access(pair, "from", start)
        self.verify_access(pair, "to", end)
        queue = [(0.0, 0.0, (start, -1, -1, ()))]
        parent = {}
        best = {queue[0][2]: 0.0}
        while queue:
            metres, seconds, state = heapq.heappop(queue)
            node, previous, incoming, pending = state
            if metres != best[state]:
                continue
            if node == end and previous == pair.get("arrive_from", previous):
                path = [state]
                while path[-1] in parent:
                    path.append(parent[path[-1]])
                path.reverse()
                result = measurement([self.xy[s[0]] for s in path], metres, seconds)
                result["ways"] = [s[2] for i, s in enumerate(path) if i and s[2] != path[i-1][2]]
                result["nodes"] = [s[0] for s in path]
                if {start, end} & self.gates:
                    result["caution"] = "gate access requires confirmation"
                return result
            if node != start and node in self.blocked:
                continue
            for nxt, length, duration in self.steps(state):
                dest = nxt[0]
                if closed_edge == (node, dest) or dest == start:
                    continue
                if node == start and dest != pair.get("depart_to", dest):
                    continue
                total = metres + length
                if total < best.get(nxt, math.inf):
                    best[nxt], parent[nxt] = total, state
                    heapq.heappush(queue, (total, seconds + duration, nxt))
        raise NoDirectedPath(f"No directed path {start} -> {end}")


class ResponseFiles:
    """OSRM Route (geojson, overview=full) or Valhalla Route (bus, shape_format=geojson, km)."""

    def __init__(self, directory, parameters):
        self.directory = directory
        self.provider = parameters["provider"]
        if self.provider not in ("osrm", "valhalla"):
            raise ValueError("Unknown provider")

    def route(self, pair):
        response = read(self.directory / pair["response"])
        if self.provider == "osrm":
            if response["code"] != "Ok":
                raise ValueError("No OSRM route")
            route = response["routes"][0]
            return measurement(route["geometry"]["coordinates"], route["distance"], route["duration"])
        trip = response["trip"]
        if trip["status"] != 0 or trip["units"] != "kilometers":
            raise ValueError("Expected Valhalla route in kilometres")
        points = []
        for leg in trip["legs"]:
            line = leg["shape"]["coordinates"]
            if points and points[-1] != line[0]:
                raise ValueError("Disconnected legs")
            points.extend(line[1:] if points else line)
        return measurement(points, 1000 * trip["summary"]["length"], trip["summary"]["time"])


def build(config, source, address_source=None):
    meta = config["manifest"]
    params = meta["routing"]
    if meta["kind"] != "matrix" or params["profile"] != "bus":
        raise ValueError("Expected a bus deadhead matrix")
    provider = LocalGraph(source, params, address_source) if params["provider"] == "osm-local" else ResponseFiles(source, params)
    features = []
    for pair in config["pairs"]:
        if pair.get("purpose", "transfer") not in ("transfer", "dispatch", "return"):
            raise ValueError("Passenger traces require the established itinerary")
        try:
            route = provider.route(pair)
        except ValueError as error:
            raise ValueError(f"{pair['id']}: {error}") from error
        route.update({k: pair[k] for k in ("purpose", "from_address", "to_address") if k in pair})
        features.append({k: pair[k] for k in ("id", "from", "to")} | route)
    if isinstance(provider, LocalGraph):
        meta = meta | {"routing": params | {"excluded": provider.warnings}}
    # Neither road data nor bus access is confirmed by a routing algorithm.
    return {"manifest": meta | {"quality": "estimate"}, "features": features}


def diagnose(config, source, address_source=None, *, closed_edge=None):
    """For local bus pairs only. Results are diagnostics, never importable measurements."""
    params = config["manifest"]["routing"]
    if params["provider"] != "osm-local" or params["profile"] != "bus" or config["manifest"]["kind"] != "matrix":
        raise ValueError("Expected a local bus deadhead matrix")
    graph = LocalGraph(source, params, address_source)
    if closed_edge is not None:
        a, b = closed_edge
        if not any(edge[0] == b for edge in graph.edges.get(a, ())):
            raise ValueError("Closure must identify an existing directed road segment")
    rows = []
    users = defaultdict(list)
    for pair in config["pairs"]:
        if pair.get("purpose", "transfer") not in ("transfer", "dispatch", "return"):
            raise ValueError("Passenger traces require the established itinerary")
        try:
            route = graph.route(pair)
        except ValueError as exc:
            details = graph.diagnosis(pair) if isinstance(exc, NoDirectedPath) else {"status": "invalid_input_or_result"}
            rows.append({"id": pair["id"], "reason": str(exc), **details})
        else:
            nodes = route["nodes"]
            segments = set(zip(nodes, nodes[1:]))
            for segment in segments:
                users[segment].append(pair["id"])
            row = {"id": pair["id"], "status": "found"}
            if closed_edge in segments:
                try:
                    alternative = graph.route(pair, closed_edge=closed_edge)
                except NoDirectedPath:
                    row["closure"] = {"status": "no_directed_path"}
                except ValueError as exc:
                    row["closure"] = {"status": "invalid_result", "reason": str(exc)}
                else:
                    row["closure"] = {"status": "rerouted", "time_basis": "model",
                                      "delta_m": alternative["meters"] - route["meters"],
                                      "delta_s": alternative["seconds"] - route["seconds"]}
            rows.append(row)
    # Count distinct configured paths per directed segment, without weighting by frequency.
    shared = [{"edge": list(edge), "pairs": ids} for edge, ids in users.items() if len(ids) > 1]
    shared.sort(key=lambda item: (-len(item["pairs"]), item["edge"]))
    return {"pairs": rows, "shared_segments": shared, "closed_edge": closed_edge,
            "excluded": graph.warnings, "incomplete": graph.incomplete,
            "graph_timestamp": graph.timestamp, "routing": params,
            "source": config["manifest"].get("source"), "license": config["manifest"].get("license")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--addresses", type=Path)
    parser.add_argument("--diagnose", action="store_true", help="Only report local reachability and failures")
    parser.add_argument("--close-edge", nargs=2, type=int, metavar=("FROM", "TO"),
                        help="Recheck affected local bus paths after closing one directed segment")
    args = parser.parse_args()
    if args.close_edge and not args.diagnose:
        parser.error("--close-edge requires --diagnose")
    if args.diagnose:
        report = diagnose(read(args.config), args.source, args.addresses,
                          closed_edge=tuple(args.close_edge) if args.close_edge else None)
        write_json_atomic(args.output, report, indent=2)
        raise SystemExit(0)
    bundle = build(read(args.config), args.source, args.addresses)
    write_json_atomic(args.output, bundle, indent=2)
    for feature in bundle["features"]:
        print(feature["id"], feature["meters"], "m", feature["seconds"], "s")
