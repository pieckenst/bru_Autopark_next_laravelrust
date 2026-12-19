"""Build a reviewable matrix import from a small Overpass graph or offline provider responses."""
import argparse
import heapq
import json
import math
from collections import defaultdict
from pathlib import Path


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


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
    if not (len(points) >= 2 and metres > 0 and seconds > 0):
        raise ValueError("Empty route or duration")
    return {"geometry": {"type": "LineString", "coordinates": points},
            "meters": round(metres), "seconds": math.ceil(seconds), "time_basis": "model"}


class LocalGraph:
    """Directed OSM segments, node turn restrictions, no implicit U-turns or gap filling."""

    def __init__(self, path, parameters):
        data = read(path)
        if data.get("remark") or not 0 < parameters["speed_kmh"] <= 120:
            raise ValueError("Incomplete graph or invalid model speed")
        self.edges = defaultdict(list)
        self.only = defaultdict(set)
        self.denied = defaultdict(set)
        nodes = {e["id"]: e for e in data["elements"] if e["type"] == "node"}
        self.xy = {n: [x["lon"], x["lat"]] for n, x in nodes.items()}
        self.blocked = {n for n, x in nodes.items() if not permits(x.get("tags", {}))
                        or x.get("tags", {}).get("barrier") not in (None, "toll_booth", "border_control")}
        # A clipped or incomplete turn relation cannot grant permission. Quarantine its ways.
        self.excluded_ways = set()
        for relation in data["elements"]:
            if relation["type"] != "relation" or relation.get("tags", {}).get("type") != "restriction":
                continue
            members = relation["members"]
            if not {"from", "to", "via"} <= {m["role"] for m in members}:
                self.excluded_ways.update(m["ref"] for m in members if m["type"] == "way")
        for e in data["elements"]:
            tags = e.get("tags", {})
            if e["type"] == "relation" and tags.get("type") == "restriction":
                if {"bus", "psv"} & set(tags.get("except", "").split(";")):
                    continue
                via = [m for m in e["members"] if m["role"] == "via"]
                if not via:
                    continue
                if len(via) != 1 or via[0]["type"] != "node":
                    raise ValueError("Via-way restriction needs a full routing engine")
                restriction = tags.get("restriction:bus", tags.get("restriction", ""))
                if not restriction.startswith(("only_", "no_")):
                    raise ValueError("Unsupported turn restriction")
                table = self.only if restriction.startswith("only_") else self.denied
                for m in e["members"]:
                    if m["role"] == "from":
                        table[via[0]["ref"], m["ref"]].update(
                            x["ref"] for x in e["members"] if x["role"] == "to")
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
            one = tags.get("oneway:bus", tags.get("oneway", "yes" if tags.get("junction") == "roundabout"
                                                  or tags["highway"] == "motorway" else "no"))
            for a, b in zip(e["nodes"], e["nodes"][1:]):
                if a not in nodes or b not in nodes:
                    continue
                metres = distance(self.xy[a], self.xy[b])
                if one in ("yes", "true", "1", "no", "false", "0"):
                    self.edges[a].append((b, e["id"], metres, metres * 3.6 / speed))
                if one in ("-1", "no", "false", "0"):
                    self.edges[b].append((a, e["id"], metres, metres * 3.6 / speed))

    def route(self, pair):
        start, end = pair["nodes"]
        queue = [(0.0, 0.0, (start, -1, -1))]
        parent = {}
        best = {queue[0][2]: 0.0}
        while queue:
            metres, seconds, state = heapq.heappop(queue)
            node, previous, incoming = state
            if metres != best[state]:
                continue
            if node == end:
                path = [state]
                while path[-1] in parent:
                    path.append(parent[path[-1]])
                path.reverse()
                result = measurement([self.xy[s[0]] for s in path], metres, seconds)
                result["ways"] = [s[2] for i, s in enumerate(path) if i and s[2] != path[i-1][2]]
                return result
            if node != start and node in self.blocked:
                continue
            only = self.only.get((node, incoming))
            forbidden = self.denied.get((node, incoming), ())
            for dest, way, length, duration in self.edges[node]:
                if dest == previous or (only and way not in only) or way in forbidden:
                    continue
                nxt = dest, node, way
                total = metres + length
                if total < best.get(nxt, math.inf):
                    best[nxt], parent[nxt] = total, state
                    heapq.heappush(queue, (total, seconds + duration, nxt))
        raise ValueError(f"No directed path {start} -> {end}")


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


def build(config, source):
    meta = config["manifest"]
    params = meta["routing"]
    if meta["kind"] != "matrix" or params["profile"] != "bus":
        raise ValueError("Expected a bus deadhead matrix")
    provider = LocalGraph(source, params) if params["provider"] == "osm-local" else ResponseFiles(source, params)
    features = []
    for pair in config["pairs"]:
        route = provider.route(pair)
        features.append({k: pair[k] for k in ("id", "from", "to")} | route)
    # Neither road data nor bus access is confirmed by a routing algorithm.
    return {"manifest": meta | {"quality": "estimate"}, "features": features}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    bundle = build(read(args.config), args.source)
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(bundle, file, ensure_ascii=False, indent=2)
    for feature in bundle["features"]:
        print(feature["id"], feature["meters"], "m", feature["seconds"], "s")
