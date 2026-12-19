"""Prepare a small public street backdrop from an explicitly selected OSM extract."""
import argparse
import json
from pathlib import Path

from road_matrix import read, valid_point


def backdrop(source):
    data = read(source)
    if data.get("remark") or not data.get("osm3s", {}).get("timestamp_osm_base"):
        raise ValueError("Expected complete dated Overpass JSON")
    nodes = {e["id"]: [e["lon"], e["lat"]] for e in data["elements"] if e["type"] == "node"}
    roads = []
    for way in data["elements"]:
        tags = way.get("tags", {})
        if way["type"] != "way" or "highway" not in tags:
            continue
        coords = [nodes.get(n) for n in way["nodes"]]
        if len(coords) >= 2 and all(map(valid_point, coords)):
            roads.append([tags["highway"], tags.get("name:ru", tags.get("name", "")), coords])
    if not roads:
        raise ValueError("No streets in selected extract")
    return {"timestamp": data["osm3s"]["timestamp_osm_base"], "roads": roads,
            "source": "© OpenStreetMap contributors · https://www.openstreetmap.org/copyright"}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    layer = backdrop(args.source)
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(layer, file, ensure_ascii=False, separators=(",", ":"))
    print(layer["timestamp"], len(layer["roads"]), "streets")
