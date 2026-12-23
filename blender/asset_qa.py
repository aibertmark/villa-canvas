"""
Pre-bake asset QA for Villa Canvas.

Builds the scene in memory from a project snapshot, the same way bake_walk.py does, and looks
for problems that waste a bake: missing or unreadable textures, image textures on meshes without
UVs, objects without materials, closed meshes with inward normals, coplanar overlapping faces
(z-fighting) and very heavy models.

Usage:
  Blender -b --factory-startup --python-exit-code 1 -P blender/asset_qa.py -- snapshot.json
Prints one line: RC_QA_RESULT:{...}
"""
import json
import math
import os
from pathlib import Path
import sys
import time

import bpy
import bmesh

sys.path.insert(0, str(Path(__file__).parent))
from build_scene import build_from_project  # noqa: E402

AXIS_TOL = 0.9998       # about 1.1 degrees off an axis
PLANE_TOL = 0.0015      # faces closer than 1.5 mm count as coplanar
MIN_FACE = 0.004        # m², ignore tiny faces for z-fighting
MIN_OVERLAP = 0.01      # m², report overlaps from 10 cm × 10 cm
WALL_GAP = 0.05         # faces looking into a wall this close behind them are out of sight
HEAVY_TRIS = 400_000
MAX_ISSUES = 60


def bl_to_rc(v):
    return [round(v[0], 3), round(v[2], 3), round(-v[1], 3)]


def owner(obj, room_ids):
    """Map a Blender object back to its project item and room."""
    anchor = obj
    while anchor.parent:
        anchor = anchor.parent
    item = anchor.get("rc_item_id")
    room = anchor.get("rc_room_id")
    if not room:
        name = obj.name
        for prefix in ("RC_FloatingCeiling_", "RC_Floor_", "RC_Ceiling_", "RC_Wall_", "RC_Light_", "RC_Slab_", "RC_CoveLED_"):
            if name.startswith(prefix):
                rest = name[len(prefix):]
                match = [r for r in room_ids if rest == r or rest.startswith(r + "_") or rest.startswith(r + ".")]
                if match:
                    room = max(match, key=len)
                break
    return (str(item) if item else None), (str(room) if room else None)


def material_needs_uv(mat):
    if not mat or not mat.use_nodes or not mat.node_tree:
        return False
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image and node.projection == "FLAT":
            vec = node.inputs.get("Vector")
            if vec is not None and not vec.is_linked:
                return True
    return False


def image_users(mat_to_objects):
    users = {}
    for mat, objs in mat_to_objects.items():
        if not mat.use_nodes or not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "TEX_IMAGE" and node.image:
                users.setdefault(node.image.name, set()).update(objs)
    return users


def image_problem(img):
    if img.source not in ("FILE", "TILED"):
        return None
    if img.packed_file:
        return None
    path = bpy.path.abspath(img.filepath)
    if not path or not os.path.isfile(path):
        return "missing"
    try:
        if not img.has_data:
            img.reload()
        if img.size[0] == 0 or img.size[1] == 0:
            return "unreadable"
    except Exception:
        return "unreadable"
    return None


def clip_area(a, b):
    """Area of the intersection of two convex 2D polygons (Sutherland–Hodgman)."""
    def cross(o, p, q):
        return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])

    def ccw(poly):
        area = sum(poly[i][0] * poly[i - 1][1] - poly[i - 1][0] * poly[i][1] for i in range(len(poly)))
        return poly if area < 0 else poly[::-1]

    out = ccw(list(a))
    clip = ccw(list(b))
    for i in range(len(clip)):
        c0, c1 = clip[i - 1], clip[i]
        src, out = out, []
        if not src:
            return 0.0
        for j in range(len(src)):
            p, q = src[j - 1], src[j]
            pin, qin = cross(c0, c1, p) >= 0, cross(c0, c1, q) >= 0
            if qin:
                if not pin:
                    out.append(intersect(p, q, c0, c1))
                out.append(q)
            elif pin:
                out.append(intersect(p, q, c0, c1))
    if len(out) < 3:
        return 0.0
    return abs(sum(out[i][0] * out[i - 1][1] - out[i - 1][0] * out[i][1] for i in range(len(out)))) * 0.5


def intersect(p, q, a, b):
    d1 = (q[0] - p[0], q[1] - p[1])
    d2 = (b[0] - a[0], b[1] - a[1])
    den = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(den) < 1e-15:
        return q
    t = ((a[0] - p[0]) * d2[1] - (a[1] - p[1]) * d2[0]) / den
    return (p[0] + t * d1[0], p[1] + t * d1[1])


def axis_faces(obj):
    """Yield axis-aligned faces in world space: (axis, sign, plane, rect, area, triangles2d)."""
    mw = obj.matrix_world
    nmat = mw.inverted_safe().transposed().to_3x3()
    mesh = obj.data
    mesh.calc_loop_triangles()
    tris = {}
    for tri in mesh.loop_triangles:
        tris.setdefault(tri.polygon_index, []).append(tri.vertices)
    verts = mesh.vertices
    for poly in mesh.polygons:
        n = nmat @ poly.normal
        if n.length < 1e-9:
            continue
        n.normalize()
        axis = max(range(3), key=lambda i: abs(n[i]))
        if abs(n[axis]) < AXIS_TOL:
            continue
        others = [i for i in range(3) if i != axis]
        world = {i: mw @ verts[i].co for i in poly.vertices}
        pts = list(world.values())
        us = [p[others[0]] for p in pts]
        vs = [p[others[1]] for p in pts]
        flat = [[(world[i][others[0]], world[i][others[1]]) for i in t] for t in tris.get(poly.index, [])]
        area = sum(abs((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[2][0] - t[0][0]) * (t[1][1] - t[0][1])) * 0.5 for t in flat)
        if area < MIN_FACE:
            continue
        plane = sum(p[axis] for p in pts) / len(pts)
        yield axis, 1 if n[axis] > 0 else -1, plane, (min(us), min(vs), max(us), max(vs)), area, flat


ARCH = ("RC_Wall_", "RC_CustomWall_", "RC_Slab_", "RC_Floor_", "RC_Ceiling_", "RC_Facade_", "RC_Base_",
        "RC_Lintel_", "RC_Sill_")


def is_arch(obj):
    return obj.name.startswith(ARCH)


def hidden_pair(oa, ob, axis, sign, rect_overlap):
    """Coplanar faces nobody can see: end caps buried in a joint, undersides of things on the floor."""
    w, h = rect_overlap
    # Edge strips (frames, leaf edges, trims) are too thin to show stripes.
    if min(w, h) < 0.06:
        return True
    # Building pieces overlap at their joints: an end cap lies flush with the side of its neighbour.
    if is_arch(oa) and is_arch(ob) and min(w, h) <= 0.32 and not (
            oa.name.startswith(("RC_Floor_", "RC_Ceiling_")) or ob.name.startswith(("RC_Floor_", "RC_Ceiling_"))):
        return True
    if axis == 2:
        ceiling = any(o.name.startswith(("RC_Ceiling_", "RC_FloatingCeiling_")) for o in (oa, ob))
        # Blender Z is up. Undersides of things resting on a floor or rug are never seen,
        # and neither are tops pushed up into a ceiling void.
        if sign < 0 and not ceiling and not (is_arch(oa) and is_arch(ob)):
            return True
        if sign > 0 and ceiling:
            return True
    return False


def owner_key(obj, room_ids):
    item, _ = owner(obj, room_ids)
    return "item:" + item if item else obj.name


def find_z_fighting(objs, room_ids):
    buckets = {}
    for obj in objs:
        if len(obj.data.polygons) > 60_000:
            continue
        for axis, sign, plane, rect, area, flat in axis_faces(obj):
            key = (axis, sign, round(plane / PLANE_TOL))
            buckets.setdefault(key, []).append((obj, plane, rect, area, flat))
    def against_building(axis, sign, plane, ra, rb):
        """Both faces look into a building surface just behind them, e.g. a cabinet back on a wall."""
        lo = (max(ra[0], rb[0]), max(ra[1], rb[1]))
        hi = (min(ra[2], rb[2]), min(ra[3], rb[3]))
        first = round(plane / PLANE_TOL)
        for slot in range(first - sign, first + sign * (round(WALL_GAP / PLANE_TOL) + 1), sign):
            for oc, pc, rc, _, _ in buckets.get((axis, -sign, slot), []):
                if is_arch(oc) and -PLANE_TOL <= (pc - plane) * sign <= WALL_GAP and \
                        rc[0] <= lo[0] + .01 and rc[1] <= lo[1] + .01 and rc[2] >= hi[0] - .01 and rc[3] >= hi[1] - .01:
                    return True
        return False

    pairs = {}
    for key, faces in buckets.items():
        axis, sign, slot = key
        neighbours = faces + buckets.get((axis, sign, slot + 1), [])
        for i, (oa, pa, ra, aa, fa) in enumerate(faces):
            for ob, pb, rb, ab, fb in neighbours[i + 1:]:
                if oa is ob or abs(pa - pb) > PLANE_TOL:
                    continue
                w = min(ra[2], rb[2]) - max(ra[0], rb[0])
                h = min(ra[3], rb[3]) - max(ra[1], rb[1])
                if w <= 0.005 or h <= 0.005 or hidden_pair(oa, ob, axis, sign, (w, h)):
                    continue
                if not (is_arch(oa) or is_arch(ob)) and against_building(axis, sign, (pa + pb) / 2, ra, rb):
                    continue
                overlap = sum(clip_area(ta, tb) for ta in fa for tb in fb)
                if overlap < MIN_FACE:
                    continue
                ka, kb = owner_key(oa, room_ids), owner_key(ob, room_ids)
                if ka == kb and ka.startswith("item:"):
                    # Parts of one model: still worth a look, but grouped as one issue.
                    pass
                names = tuple(sorted((ka, kb)))
                row = pairs.setdefault(names, {"area": 0.0, "objs": (oa, ob), "center": None, "best": 0.0, "names": set()})
                row["names"].update((oa.name, ob.name))
                row["area"] += overlap
                if overlap > row["best"]:
                    row["best"] = overlap
                    u = (max(ra[0], rb[0]) + min(ra[2], rb[2])) / 2
                    v = (max(ra[1], rb[1]) + min(ra[3], rb[3])) / 2
                    c = [0.0, 0.0, 0.0]
                    others = [k for k in range(3) if k != axis]
                    c[axis], c[others[0]], c[others[1]] = pa, u, v
                    row["center"] = c
    issues = []
    for names, row in sorted(pairs.items(), key=lambda kv: -kv[1]["area"]):
        if row["area"] < MIN_OVERLAP:
            continue
        oa, ob = row["objs"]
        ia, ra_ = owner(oa, room_ids)
        ib, rb_ = owner(ob, room_ids)
        issues.append({
            "kind": "z_fighting",
            "severity": "warn",
            "objects": sorted(row["names"])[:6],
            "items": [i for i in dict.fromkeys((ia, ib)) if i],
            "room": ra_ or rb_,
            "areaM2": round(row["area"], 3),
            "at": bl_to_rc(row["center"]),
        })
    return issues


def closed_and_inward(obj):
    mesh = obj.data
    if len(mesh.polygons) > 100_000 or len(mesh.polygons) < 4:
        return False
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        if not bm.edges or any(not e.is_manifold for e in bm.edges):
            return False
        volume = bm.calc_volume(signed=True)
    finally:
        bm.free()
    if abs(volume) < 1e-7:
        return False
    return volume * (1 if obj.matrix_world.determinant() > 0 else -1) < 0


def run(snapshot):
    t0 = time.time()
    data = json.loads(Path(snapshot).read_text(encoding="utf-8"))
    room_ids = [r["id"] for r in data.get("rooms", [])]
    build_from_project(str(snapshot), str(Path(snapshot).with_suffix(".blend")))
    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == "MESH" and not o.hide_render and o.data.polygons]

    issues = []
    mat_objs = {}
    tris_by_owner = {}
    total_tris = 0
    no_uv = {}
    for obj in meshes:
        mesh = obj.data
        tris = sum(len(p.vertices) - 2 for p in mesh.polygons)
        total_tris += tris
        item, room = owner(obj, room_ids)
        key = ("item", item) if item else ("object", obj.name)
        row = tris_by_owner.setdefault(key, {"tris": 0, "room": room, "objects": []})
        row["tris"] += tris
        row["objects"].append(obj.name)

        mats = [s.material for s in obj.material_slots if s.material]
        if not mats:
            issues.append({"kind": "no_material", "severity": "warn", "objects": [obj.name],
                           "items": [item] if item else [], "room": room})
        for m in mats:
            mat_objs.setdefault(m, set()).add(obj.name)
            if not mesh.uv_layers and material_needs_uv(m):
                no_uv.setdefault((obj.name, item, room), []).append(m.name)
        if closed_and_inward(obj):
            issues.append({"kind": "inverted_normals", "severity": "warn", "objects": [obj.name],
                           "items": [item] if item else [], "room": room})

    for (name, item, room), mats in no_uv.items():
        issues.append({"kind": "no_uv", "severity": "warn", "objects": [name], "items": [item] if item else [],
                       "room": room, "materials": sorted(set(mats))[:4]})

    users = image_users(mat_objs)
    for img in bpy.data.images:
        if img.users == 0 or img.name not in users:
            continue
        problem = image_problem(img)
        if problem:
            objs = sorted(users[img.name])
            owners = [owner(bpy.data.objects[n], room_ids) for n in objs[:20] if n in bpy.data.objects]
            issues.append({
                "kind": "missing_texture" if problem == "missing" else "broken_texture",
                "severity": "error",
                "image": os.path.basename(bpy.path.abspath(img.filepath)) or img.name,
                "objects": objs[:8],
                "items": sorted({i for i, _ in owners if i}),
                "room": next((r for _, r in owners if r), None),
            })

    for (kind, ident), row in tris_by_owner.items():
        if row["tris"] >= HEAVY_TRIS:
            issues.append({"kind": "heavy_mesh", "severity": "warn", "triangles": row["tris"],
                           "objects": row["objects"][:6], "items": [ident] if kind == "item" else [],
                           "room": row["room"]})

    issues += find_z_fighting(meshes, room_ids)

    order = {"error": 0, "warn": 1}
    issues.sort(key=lambda i: (order.get(i["severity"], 2), i["kind"]))
    counts = {}
    for i in issues:
        counts[i["kind"]] = counts.get(i["kind"], 0) + 1
    return {
        "blenderVersion": bpy.app.version_string,
        "objects": len(meshes),
        "triangles": total_tris,
        "images": sum(1 for i in bpy.data.images if i.users),
        "counts": counts,
        "issues": issues[:MAX_ISSUES],
        "truncated": max(0, len(issues) - MAX_ISSUES),
        "elapsedSec": round(time.time() - t0, 2),
    }


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 1:
        raise SystemExit("usage: asset_qa.py -- snapshot.json")
    result = run(argv[0])
    print("RC_QA_RESULT:" + json.dumps(result, ensure_ascii=False), flush=True)
