"""Prepare a small public street backdrop from an explicitly selected OSM extract."""
import argparse
from pathlib import Path

from road_matrix import LocalGraph, NoDirectedPath, read, valid_point, write_json_atomic


def backdrop(source, extra=()):
    dates, roads, existing = [], [], set()
    for path in (source, *extra):
        data = read(path)
        stamp = dated(data)
        dates.append(stamp)
        points = {e["id"]: [e["lon"], e["lat"]] for e in data["elements"] if e["type"] == "node"}
        for way in data["elements"]:
            tags = way.get("tags", {})
            if way["type"] != "way" or "highway" not in tags or way["id"] in existing:
                continue
            coords = [points.get(n) for n in way["nodes"]]
            if len(coords) >= 2 and all(map(valid_point, coords)):
                existing.add(way["id"])
                roads.append([tags["highway"], tags.get("name:ru", tags.get("name", "")), coords])
    if not roads:
        raise ValueError("No streets in selected extract")
    return {"timestamp": dates[0], "roads": roads, "additional_dates": dates[1:],
            "source": "© OpenStreetMap contributors · https://www.openstreetmap.org/copyright"}


def dated(data):
    stamp = data.get("osm3s", {}).get("timestamp_osm_base")
    if data.get("remark") or not stamp:
        raise ValueError("Expected complete dated Overpass JSON")
    return stamp


def reference(data):
    """External OSM candidates only. Preserve way boundaries and reported names."""
    stamp = dated(data)
    nodes = {e["id"]: [e["lon"], e["lat"]] for e in data["elements"] if e["type"] == "node"}
    ways = {e["id"]: e["nodes"] for e in data["elements"] if e["type"] == "way"}

    def points(ids):
        coords = [nodes.get(n) for n in ids]
        if not coords or not all(map(valid_point, coords)):
            raise ValueError("Missing or invalid OSM coordinates")
        return coords

    places, routes = [], []
    for e in data["elements"]:
        tags = e.get("tags", {})
        name = tags.get("name:ru") or tags.get("name")
        if e["type"] == "relation" and tags.get("route") == "bus" and tags.get("ref") and name:
            refs = [m["ref"] for m in e["members"] if m["type"] == "way"
                    and m["role"] in ("", "forward", "backward")]
            segments = [ways.get(i, []) for i in refs]
            if not segments or any(len(s) < 2 for s in segments):
                raise ValueError("Missing OSM bus route member")
            routes.append({"id": e["id"], "name": name, "ref": tags["ref"], "date": stamp,
                           "gaps": sum(set(a).isdisjoint(b) for a, b in zip(segments, segments[1:])),
                           "segments": [points(s) for s in segments]})
            continue
        if e["type"] not in ("node", "way"):
            continue
        address = " ".join(tags[k] for k in ("addr:street", "addr:housenumber") if k in tags)
        is_stop = tags.get("highway") == "bus_stop" or tags.get("public_transport") in ("stop_position", "platform")
        if not (is_stop or "building" in tags or address) or not (name or address):
            continue
        names = list(dict.fromkeys(x for x in [name, tags.get("name"), tags.get("name:be"), address] if x))
        ids = [e["id"]] if e["type"] == "node" else e["nodes"]
        places.append({"id": f"{e['type']}/{e['id']}", "kind": "stop" if is_stop else "building",
                       "name": " · ".join(names), "date": stamp, "points": points(ids)})
    return places, routes


def connections(config, source, addresses, *, private=False):
    """Only publicly shareable graph positions. No fleet ids, passenger data or arbitrary tags."""
    meta = config["manifest"]
    params = meta["routing"]
    if (meta["kind"], params["provider"], params["profile"]) != ("matrix", "osm-local", "bus"):
        raise ValueError("Expected a local bus deadhead matrix")
    if not private:
        raise ValueError("Service links require --private-depot and a protected map")
    graph = LocalGraph(source, params, addresses)
    links, labels, objects, seen = [], {}, {}, set()
    for pair in config["pairs"]:
        start, end = pair["nodes"]
        purpose = pair.get("purpose", "transfer")
        if purpose not in ("transfer", "dispatch", "return") or (start, end) in seen:
            raise ValueError("Ambiguous directed pair or passenger trace")
        seen.add((start, end))
        for key, node in (("from", start), ("to", end)):
            address = pair.get(key + "_address")
            if address:
                graph.verify_access(pair, key, node)
                if objects.setdefault(str(node), address["object"]) != address["object"]:
                    raise ValueError("Ambiguous building access node")
                labels[str(node)] = address["street"] + " " + address["number"]
        item = {"start": start, "end": end, "purpose": purpose}
        try:
            result = graph.route(pair)
        except NoDirectedPath:
            item["reason"] = graph.diagnosis(pair)["status"]
        else:
            item.update(points=result["geometry"]["coordinates"], meters=result["meters"],
                        seconds=result["seconds"])
        links.append(item)
    return {"links": links, "labels": labels, "objects": objects, "graph": dated(read(source)),
            "profile": {k: params[k] for k in ("speed_kmh", "maxweight", "maxaxleload", "maxwidth",
                                                "maxlength", "maxheight") if k in params},
            "nodes": {str(n): graph.xy[n] for pair in seen for n in pair}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    target = cli.add_mutually_exclusive_group(required=True)
    target.add_argument("output", nargs="?", type=Path)
    target.add_argument("--private-depot", type=int, help="Write an authenticated depot map outside public/")
    cli.add_argument("--relations", type=Path, help="Local dated OSM bus relations with all members")
    cli.add_argument("--addresses", type=Path, help="Private address verification layer")
    cli.add_argument("--connections", type=Path, help="Private directed pairs for bus path estimates")
    cli.add_argument("--streets", type=Path, help="Public named streets and stops for the map and passenger graph only")
    cli.add_argument("--facilities", type=Path, help="Supplementary public buildings")
    cli.add_argument("--restrictions", type=Path, help="Full turn relations for the selected streets")
    cli.add_argument("--profile", type=Path, help="Local bus routing profile without a matrix configuration")
    args = cli.parse_args()
    if (args.connections or args.addresses) and not args.private_depot:
        cli.error("--connections and --addresses require --private-depot")
    if args.private_depot is not None:
        if args.private_depot < 1:
            cli.error("A positive depot id is required")
        args.output = Path(__file__).resolve().parents[1] / "storage" / "road-maps" / f"depot-{args.private_depot}.json"
        args.output.parent.mkdir(exist_ok=True)
    layer = backdrop(args.source, [p for p in (args.relations, args.streets) if p])
    places = {}
    routes = {}
    for path in (args.addresses if args.private_depot else None, args.relations, args.streets, args.facilities):
        if path:
            locations, lines = reference(read(path))
            places.update({p["id"]: p for p in locations})
            routes.update({r["id"]: r for r in lines})
    if places or routes:
        layer.update(places=list(places.values()), routes=list(routes.values()))
    if args.connections:
        layer["routing"] = connections(read(args.connections), args.source, args.addresses, private=bool(args.private_depot))
    if args.restrictions:
        if not args.streets or not (args.connections or args.profile):
            cli.error("Directions require streets and a bus profile")
        from route_preview import previews
        profile = read(args.profile) if args.profile else layer["routing"]["profile"]
        if args.profile and (profile.get("profile") != "bus" or profile.get("provider") != "osm-local"):
            cli.error("Use an osm-local bus profile")
        passenger = previews(
            [p for p in (args.relations, args.source, args.streets, args.restrictions) if p],
            list(places.values()), profile)
        if passenger["edges"]:
            layer["passenger"] = passenger
    write_json_atomic(args.output, layer, separators=(",", ":"))
    print(layer["timestamp"], len(layer["roads"]), "streets")
