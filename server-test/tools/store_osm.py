"""Stage public OSM stop nodes in an explicitly selected PostgreSQL database and depot."""
import argparse
import csv
import re
import io
import json
import subprocess
import os
from pathlib import Path

from road_matrix import read


def publish_input(layer):
    if not isinstance(layer, dict) or not isinstance(layer.get("places", []), list):
        raise ValueError("Invalid map or places")
    places = []
    for p in layer.get("places", []):
        if (not isinstance(p, dict) or p.get("kind") not in ("stop", "building")
                or not isinstance(p.get("id"), str) or not re.fullmatch(r"(node|way)/[1-9][0-9]{0,18}", p["id"])):
            raise ValueError("Invalid OSM place")
        if p["kind"] == "stop" and p["id"].startswith("node/"):
            if not all(p.get(k) for k in ("name", "date", "points")):
                raise ValueError(f"Incomplete stop node {p['id']}")
            places.append(p)
    if not places:
        raise ValueError("No public stop nodes")
    data = io.StringIO()
    csv.writer(data, lineterminator="\n").writerow([json.dumps(places, ensure_ascii=False, allow_nan=False)])
    return data.getvalue()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("map", type=Path)
    cli.add_argument("--depot", type=int, required=True)
    cli.add_argument("--database", required=True)
    cli.add_argument("--psql", default="psql")
    args = cli.parse_args()
    if args.depot < 1 or not args.database.replace("_", "").isalnum():
        cli.error("Specify a database name and positive depot id")
    payload = publish_input(read(args.map))
    script = """BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TEMP TABLE candidates (payload jsonb) ON COMMIT DROP;
\\copy candidates(payload) FROM STDIN WITH (FORMAT csv)
""" + payload + """\\.
SELECT current_database(), :depot AS depot,geo_cache_osm_stops(:depot,payload) AS added FROM candidates;
COMMIT;
"""
    subprocess.run([args.psql, "-X", "-w", "-d", args.database, "-v", "ON_ERROR_STOP=1",
                    "-v", f"depot={args.depot}"], env={**os.environ, "PGCLIENTENCODING":"UTF8"}, input=script.encode("utf-8"), check=True)
