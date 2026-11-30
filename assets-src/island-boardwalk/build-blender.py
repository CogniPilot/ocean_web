"""Generate the island boardwalk and share its surveyed deck outline with the viewer."""

import json
import math
from pathlib import Path
from random import Random

import bpy
import numpy as np
from mathutils import Vector

source = Path(__file__).resolve().parent
output = source.parent.parent / "viewer/assets/island"
random = Random(6597)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(output / "harbor-island.glb"))
terrain = bpy.data.objects["Harbor terrain"]
to_terrain = terrain.matrix_world.inverted()
to_scene = terrain.matrix_world.copy()


def ground(x, y):
    hit, point, _, _ = terrain.ray_cast(to_terrain @ Vector((x, y, 25)), Vector((0, 0, -1)))
    if not hit:
        raise ValueError(f"Boardwalk lies outside the island survey at {x}, {y}")
    return (to_scene @ point).z


def center(angle):
    return Vector((36 + 6.7 * math.cos(angle), 40 + 3.1 * math.sin(angle), 0))


def outward(angle):
    return Vector((math.cos(angle) / 6.7, math.sin(angle) / 3.1, 0)).normalized()


half_width = .66
angles = [-math.pi / 2 + math.tau * i / 184 for i in range(184)]
points = [center(a) for a in angles]
top = max(ground(*(p + j * half_width * outward(a))[:2])
          for p, a in zip(points, angles) for j in (-1, -.5, 0, .5, 1)) + .06


def deck_height(angle):
    height = top
    for centre, half_span, rise in ((.18, 1.04, .24), (2.18, 1.16, .32)):
        distance = abs(math.remainder(angle - centre, math.tau))
        if distance < half_span:
            height += rise * (.5 + .5 * math.cos(math.pi * distance / half_span))
    return height


spur_x = 36
spur_west, spur_east = spur_x - .425, spur_x + .425
spur_south = 34 + .725  # North edge of the island helipad roof.
mouth = sorted((p + half_width * outward(a) for p, a in zip(points, angles)
                if abs(p.x - spur_x) < .9 and p.y < 37), key=lambda p: p.x)


def mouth_at(x):
    for a, b in zip(mouth, mouth[1:]):
        if a.x <= x <= b.x:
            return a.lerp(b, (x - a.x) / (b.x - a.x))
    raise ValueError("Bridge edge is outside the boardwalk opening")


spur_join = [mouth_at(spur_west), *(p for p in mouth if spur_west < p.x < spur_east),
             mouth_at(spur_east)]
spur_north = min(p.y for p in spur_join)
spur_supports = [(x, y, ground(x, y))
                 for x in (spur_west + .09, spur_east - .09)
                 for y in (spur_south + .35, spur_north - .38)]
support = {}
for i in range(0, len(angles), 8):
    for side in (-1, 1):
        p = points[i] + side * (half_width + .055) * outward(angles[i])
        support[i, side] = (p, ground(*p[:2]))
def pbr_maps(image, strength, roughness):
    # Derive a shallow surface texture from the diffuse grain. The source
    # scan is stored separately and the generated maps travel in the GLB.
    width, height = image.size
    pixels = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    luma = pixels.reshape(height, width, 4)[:, :, :3] @ np.array([.24,.68,.08], dtype=np.float32)
    dx = -.5 * (np.roll(luma, -1, axis=1) - np.roll(luma, 1, axis=1)) * strength
    dy = -.5 * (np.roll(luma, -1, axis=0) - np.roll(luma, 1, axis=0)) * strength
    normal = np.stack((dx, dy, np.ones_like(luma)), axis=-1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    matte = np.clip(roughness + .13 * (luma - np.median(luma)), .53, .98)
    for suffix, rgb in (("normal", .5*normal+.5), ("roughness", np.repeat(matte[:,:,None], 3, axis=2))):
        generated = bpy.data.images.new(image.name + "-" + suffix, width=width, height=height)
        generated.colorspace_settings.name = "Non-Color"
        generated.pixels.foreach_set(np.concatenate((rgb,np.ones((height,width,1))), axis=-1).astype(np.float32).ravel())
        generated.pack()
        yield suffix, generated


def material(name, color, roughness, texture=None, strength=.7):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1)
    if bpy.app.version < (5, 0, 0):
        result.use_nodes = True
    nodes = result.node_tree.nodes
    links = result.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = roughness
    if texture and texture.is_file():
        image = bpy.data.images.load(str(texture))
        image.pack()
        albedo = nodes.new("ShaderNodeTexImage")
        albedo.image = image
        links.new(albedo.outputs["Color"], bsdf.inputs["Base Color"])
        for suffix, generated in pbr_maps(image, strength, roughness):
            map_node = nodes.new("ShaderNodeTexImage")
            map_node.image = generated
            socket = map_node.outputs["Color"]
            if suffix == "normal":
                normal = nodes.new("ShaderNodeNormalMap")
                normal.inputs["Strength"].default_value = .65
                links.new(socket, normal.inputs["Color"])
                links.new(normal.outputs["Normal"], bsdf.inputs["Normal"])
            else:
                links.new(socket, bsdf.inputs["Roughness"])
    return result


class Batch:
    def __init__(self):
        self.vertices, self.faces, self.uvs = [], [], []

    def polygon(self, points, uv):
        first = len(self.vertices)
        self.vertices.extend(points)
        self.faces.append(tuple(range(first, first + len(points))))
        self.uvs.append(uv)

    def box(self, corners, bottom, upper, upright=False, pixel_shift=0, face_uv=None):
        if upper is None:
            ceiling = corners
            lower = [(*p[:2], p.z + bottom) for p in corners]
        else:
            lower = [(*p[:2], bottom) for p in corners]
            ceiling = [(*p[:2], upper) for p in corners]
        end = pixel_shift + 1.1
        deck_uv = face_uv or [(pixel_shift, 0), (end, 0), (end, .12), (pixel_shift, .12)]
        self.polygon(ceiling, deck_uv)
        self.polygon(list(reversed(lower)), list(reversed(deck_uv)))
        for i in range(len(corners)):
            j = (i + 1) % len(corners)
            uv = ([(0, .25), (0, .38), (end, .38), (end, .25)] if upright else
                  [(pixel_shift, 0), (end, 0), (end, .12), (pixel_shift, .12)])
            self.polygon([lower[i], lower[j], ceiling[j], ceiling[i]], uv)

    def object(self, name, mat, smooth=False):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.vertices, [], self.faces)
        mesh.update()
        coordinates = mesh.uv_layers.new(name="UVMap")
        for polygon, uv in zip(mesh.polygons, self.uvs):
            polygon.use_smooth = smooth
            for i, value in zip(polygon.loop_indices, uv):
                coordinates.data[i].uv = value
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(mat)
        return obj


planks, posts, ropes, vegetation, spur = Batch(), Batch(), Batch(), Batch(), Batch()
for i, a in enumerate(angles):
    b = a + math.tau / len(angles)
    a += .0008
    b -= .0008
    extent = half_width + random.uniform(-.013, .009)
    if i < 3 or i >= len(angles) - 3:
        extent = half_width  # Meet the bridge's cut ends along the outer edge.
    corners = [center(a) + extent * outward(a), center(a) - extent * outward(a),
               center(b) - extent * outward(b), center(b) + extent * outward(b)]
    for point, angle in zip(corners, (a, a, b, b)):
        point.z = deck_height(angle)
    if (corners[1] - corners[0]).cross(corners[2] - corners[0]).z < 0:
        corners.reverse()
    planks.box(corners, -.05, None, pixel_shift=random.random())

rope_endpoints = {}
post_boxes = []


def add_post(batch, corners, bottom, top, pixel_shift):
    batch.box(corners, bottom, top, upright=True, pixel_shift=pixel_shift)
    west, east = min(p[0] for p in corners), max(p[0] for p in corners)
    south, north = min(p[1] for p in corners), max(p[1] for p in corners)
    post_boxes.append([(west + east) / 2, (south + north) / 2, (bottom + top) / 2,
                       (east - west) / 2, (north - south) / 2, (top - bottom) / 2, 0])


for (i, side), (p, base) in support.items():
    half_post = random.uniform(.053, .066)
    height = random.uniform(.34, .48)
    pixel_shift = random.random()
    corners = [p + Vector((x * half_post, y * half_post, 0))
               for x, y in [(-1, -1), (1, -1), (1, 1), (-1, 1)]]
    if (i, side) != (0, 1):
        cap = deck_height(angles[i]) + height
        add_post(posts, corners, base - .09, cap, pixel_shift)
        rope_endpoints[i, side] = Vector((p.x, p.y, cap - .073))
    for _ in range(4):
        q = p + side * random.uniform(.18, .6) * outward(angles[i])
        q.x += random.uniform(-.15, .15)
        q.y += random.uniform(-.15, .15)
        soil = ground(q.x, q.y) - .013
        for _ in range(13):
            theta = random.random() * math.tau
            dx, dy = math.cos(theta), math.sin(theta)
            reach = random.uniform(.055, .15)
            leaf = random.uniform(.14, .46)
            width = random.uniform(.012, .022)
            stem = q + Vector((0, 0, soil))
            middle = stem + Vector((dx * reach * .36, dy * reach * .36, leaf * .68))
            cross = Vector((-dy * width, dx * width, 0))
            tip = stem + Vector((dx * reach, dy * reach, leaf))
            if not (spur_west - .08 <= q.x <= spur_east + .08 and spur_south <= q.y <= spur_north):
                vegetation.polygon([stem, middle-cross, tip, middle+cross], [(0,0),(0,1),(1,1),(1,0)])

for side in (-1, 1):
    for i in range(0, len(angles), 8):
        if (side, i) in {(-1, 0), (1, 88), (1, 152)}:
            continue
        begin = rope_endpoints.get((i, side))
        end = rope_endpoints.get(((i + 8) % len(angles), side))
        if begin is None or end is None:
            continue
        distance = (end - begin).length
        sag = min(.15, distance * .16)
        rings = []
        for j in range(13):
            t = j / 12
            location = begin.lerp(end, t) - Vector((0, 0, 4 * sag * t * (1-t)))
            tangent = end - begin + Vector((0, 0, -4 * sag * (1-2*t)))
            horizontal = tangent.cross(Vector((0,0,1))).normalized()
            vertical = horizontal.cross(tangent).normalized()
            rings.append([location + .014 * (math.cos(k*math.tau/8)*horizontal +
                                               math.sin(k*math.tau/8)*vertical) for k in range(8)])
        for j in range(12):
            u, v = distance*j/2, distance*(j+1)/2
            for k in range(8):
                l = (k+1)%8
                ropes.polygon([rings[j][k],rings[j][l],rings[j+1][l],rings[j+1][k]],
                              [(u,k/8),(u,(k+1)/8),(v,(k+1)/8),(v,k/8)])


def rectangle(west, east, south, north):
    return [(west, south), (east, south), (east, north), (west, north)]


count = math.ceil((spur_north - spur_south) / .13)
plank_depth = (spur_north - spur_south) / count
for i in range(count):
    south = spur_south + i * plank_depth
    north = south + plank_depth - .003
    corners = (rectangle(spur_west, spur_east, south, north) if i < count - 1 else
               [(spur_west, south), (spur_east, south), *(p[:2] for p in reversed(spur_join))])
    offset = random.random()
    uv = [(offset + 1.1 * (x - spur_west) / (spur_east - spur_west),
           .12 * (y - south) / plank_depth) for x, y in corners]
    spur.box(corners, top - .05, top, pixel_shift=offset, face_uv=uv)

for x in (spur_west + .09, spur_east - .09):
    spur.box(rectangle(x - .035, x + .035, spur_south + .012, spur_north),
             top - .16, top - .049, pixel_shift=random.random())
for x, y, base in spur_supports:
    add_post(spur, rectangle(x - .043, x + .043, y - .043, y + .043),
             min(base - .07, top - .19), top - .149, random.random())

for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)

wood = material("Salt-weathered wood", (.48,.36,.23), .85, source / "weathered-wood.png")
rope = material("Braided hemp", (.11,.055,.031), .96, source / "weathered-rope.png")
grass = material("Dune grass", (.28,.32,.12), .94)
root = bpy.data.objects.new("Island boardwalk", None)
bpy.context.collection.objects.link(root)
root["deckHeight"] = top
root["centerline"] = json.dumps([[*p[:2], deck_height(a)] for p, a in zip(points, angles)], separators=(",", ":"))
root["deckNormals"] = json.dumps([list(outward(a)[:2]) for a in angles], separators=(",", ":"))
root["halfWidth"] = half_width
root["helipadSpurBounds"] = [spur_west, spur_east, spur_south, max(p.y for p in spur_join)]
root["postBoxes"] = json.dumps(post_boxes, separators=(",", ":"))
for obj in [planks.object("Walkable planks", wood), posts.object("Dune rope posts", wood),
            ropes.object("Sagging hemp lines", rope), vegetation.object("Dune grasses", grass),
            spur.object("Helipad footbridge", wood)]:
    obj.parent = root
# Save an editable scene and an export with survey coordinates and surface metadata.
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(source / "IslandBoardwalk.blend"))
bpy.ops.export_scene.gltf(filepath=str(output / "boardwalk.glb"), export_extras=True,
                          export_format="GLB", export_image_format="WEBP", export_image_quality=92)
print("Island boardwalk deck height", top, "and entrance", list(points[0][:2]))
