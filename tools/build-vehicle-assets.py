"""Build the marine vehicle shells with Blender. Coordinates are metres (X forward, Z up)."""
import math
import re
import sys
from pathlib import Path
import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from piccard_blender import build_piccard

DEST = Path(__file__).resolve().parents[1] / "viewer/assets"


# Pack more texels into the aft quarter and the upper outboard hull flanks.
HOBIE_U = ((0,.35,1), (0,.65,1))
HOBIE_V = ((0,3/14,7/14,10/14,1), (0,.37,.45,.82,1))


def polygon_contains(x, y, vertices):
    inside = np.zeros(x.shape, dtype=bool)
    for (ax,ay),(bx,by) in zip(vertices, (*vertices[1:], vertices[0])):
        if ay != by:
            inside ^= ((ay>y) != (by>y)) & (x < ax + (y-ay)*(bx-ax)/(by-ay))
    return inside


def hobie_paint(width, height, rgb):
    """Rasterize the aft graphic and mask for the separate vinyl roughness."""
    y, x = np.ogrid[:height, :width]
    color = np.zeros((height,width,3), dtype=np.float32)
    vinyl = np.zeros((height,width), dtype=np.float32)
    stripes = ((0,.240,(.086,.091,.102)), (.250,.280,(.50,.52,.55)),
               (.291,.326,(.67,.70,.73)))
    one = ((.07,.30),(.225,.092),(.336,.092),(.336,.910),(.215,.910),
           (.215,.274),(.137,.381))
    six = ((.938,.212),(.909,.133),(.842,.084),(.677,.084),(.587,.120),(.522,.194),
           (.489,.31),(.486,.728),(.516,.842),(.589,.910),(.682,.927),(.808,.927),
           (.89,.893),(.948,.828),(.968,.727),(.965,.615),(.939,.518),(.87,.466),
           (.771,.455),(.638,.475),(.608,.510),(.610,.348),(.637,.247),(.689,.212),
           (.802,.212),(.833,.239),(.845,.290),(.949,.263))
    counter = ((.616,.610),(.65,.581),(.789,.572),(.830,.592),(.848,.638),
               (.848,.755),(.818,.795),(.781,.807),(.672,.807),(.632,.782),(.616,.734))
    for dy in (.25,.75):
        v = np.interp((y+dy)/height, *HOBIE_V[::-1])
        depth = np.interp(np.minimum(v,10/14-v), np.arange(6)/14, [0,.16,.47,.77,.94,1])
        for dx in (.25,.75):
            u = np.interp((x+dx)/width, *HOBIE_U[::-1])
            pigment = np.empty_like(color)
            pigment[:] = rgb
            taper = np.sqrt(np.clip((u-.022)/.278, 0, 1))
            stern_edge = .022 + .13*np.maximum(0, depth-.24)
            flank = (depth > .18-.025*taper) & (depth < .51+.25*taper) & (u > stern_edge)
            # The stripe's upper edge reaches farther forward on both hulls.
            stripe = u + .064*(depth-.16)
            mask = np.zeros_like(flank)
            for lo,hi,ink in stripes:
                fill = flank & (stripe>=lo) & (stripe<=hi)
                pigment[fill] = ink
                mask |= fill

            # Expose the gelcoat between the two graphite ends.
            center = .137 - .011*(depth-.42)
            window = flank & (np.abs(u-center)<.038-.023*np.abs(depth-.42))
            pigment[window] = rgb
            mask &= ~window
            text_y = (depth-.205)/.45
            # Positive hull X is to the left when viewed from port.
            text_x = .5 + np.where(v>5/14,-1,1)*(u-.137)/.061 - .072*(1-text_y)
            rows, cols = np.nonzero(window & (text_y>.075) & (text_y<.94))
            lettering_x = text_x[rows,cols]
            lettering_y = text_y[rows,0]
            ink = polygon_contains(lettering_x,lettering_y,one) | (
                polygon_contains(lettering_x,lettering_y,six) &
                ~polygon_contains(lettering_x,lettering_y,counter))
            pigment[rows[ink],cols[ink]] = (.016,.019,.023)
            mask[rows[ink],cols[ink]] = True
            color += .25*pigment
            vinyl += .25*mask
    return color, vinyl


def coating(name, rgb, metal=0, rough=.38, stripes=False):
    """Embed original UV paint and roughness maps. Shared small textures suit mobile GPUs."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Metallic"].default_value = metal
    rng = np.random.default_rng(320)
    if not stripes:
        grain = rng.normal(0,.008,(128,512))
    for channel in ("Base Color", "Roughness"):
        height = 128
        width = 1024 if stripes and channel == "Base Color" else 512
        y, x = np.ogrid[:height, :width]
        scuff = ((x+4*y)%197<2) & (y%37<6)
        image = bpy.data.images.new(name + " " + channel, width, height)
        data = np.ones((height,width,4), dtype=np.float32)
        if stripes:
            paint, vinyl = hobie_paint(width, height, rgb)
            if channel == "Base Color":
                data[:, :, :3] = paint
            else:
                image.colorspace_settings.name = 'Non-Color'
                # The dielectric gelcoat is smoother than the vinyl and scuffs.
                variation = rng.normal(0,.002,(height,width)) + .025*scuff
                data[:, :, :3] = (rough + .11*vinyl + variation)[:, :, None]
        elif channel == "Base Color":
            data[:, :, :3] = np.asarray(rgb) * (1 + grain[:, :, None]) + .05*scuff[:, :, None]
        else:
            image.colorspace_settings.name = 'Non-Color'
            data[:, :, :3] = (rough + 2*grain + .15*scuff)[:, :, None]
        image.pixels.foreach_set(np.clip(data, 0, 1).ravel())
        image.pack()
        tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = image
        mat.node_tree.links.new(tex.outputs["Color"], shader.inputs[channel])
    return mat


def fair_pontoon(stations):
    """Interpolate the measured stations with monotone tangents for a smooth silhouette."""
    points = np.asarray(stations)
    x, values = points[:, 0], points[:, 1:]
    spacing = np.diff(x)
    secants = np.diff(values, axis=0) / spacing[:, None]
    tangent = np.zeros_like(values)
    tangent[0], tangent[-1] = secants[0], secants[-1]
    for i in range(1, len(x)-1):
        a, b = secants[i-1], secants[i]
        keep = a*b > 0
        tangent[i, keep] = 2*a[keep]*b[keep]/(a[keep]+b[keep])
    rings = []
    for i, length in enumerate(spacing):
        count = max(3, math.ceil(length/.12))
        for j in range(count):
            t = j/count
            shape = ((1+2*t)*(1-t)**2*values[i] + t*t*(3-2*t)*values[i+1]
                     + length*t*(1-t)*((1-t)*tangent[i]-t*tangent[i+1]))
            rings.append((x[i]+length*t, *shape))
    return rings + [stations[-1]]


def hobie_deck_joint(contour, width, depth):
    """Roll the glass deck edge over the hull flange inside the measured beam."""
    # Photo estimates. Blend out at the narrow stem, keeping the overall beam
    # and the crown height. The third coordinate follows the original paint UV.
    overhang = min(.015, .18*width)
    height = min(.017, .09*depth, .28*width)
    def edge(sign):
        return [(sign*(width-inset*overhang), -drop*height,
                 (u if sign<0 else 10-u)/14)
                for inset,drop,u in ((.25,0,0), (.04,.10,.03), (0,.36,.07),
                                     (.13,.71,.12), (1,.86,.17), (1.02,1,.21))]
    belly = [(y*width,z*depth,u) for y,z,u in contour[1:10]]
    for i in (0,-1):
        y,z,u = belly[i]
        belly[i] = (math.copysign(min(abs(y),width-overhang),y),z,u)
    return edge(-1) + belly + edge(1)[::-1] + [
        (y*width,z*depth,u) for y,z,u in contour[11:]]


def hull(name, stations, section, material, side=1, center=0, deck_joint=False):
    verts, faces = [], []
    contour = [(y,z,i/len(section)) for i,(y,z) in enumerate(section)]
    for x, width, draft, sheer in stations:
        ring = (hobie_deck_joint(contour,width,draft) if deck_joint else
                [(width*y,draft*z,u) for y,z,u in contour])
        verts.extend((x, center+side*y, sheer+z) for y,z,u in ring)
    n = len(ring)
    keel_index = next(i for i,(_,_,v) in enumerate(ring) if v == 5/14) if deck_joint else 0
    for i in range(len(stations)-1):
        for j in range(n):
            k=(j+1)%n
            faces.append((i*n+j,i*n+k,(i+1)*n+k,(i+1)*n+j))
    faces.extend((tuple(reversed(range(n))),tuple(range(len(verts)-n,len(verts)))))
    mesh=bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj=bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material)
    uv=mesh.uv_layers.new()
    for poly in mesh.polygons:
        poly.use_smooth=len(poly.vertices)==4
        j=poly.index % n
        for loop in poly.loop_indices:
            v=mesh.loops[loop].vertex_index
            along = (verts[v][0]-stations[0][0])/(stations[-1][0]-stations[0][0]) if deck_joint else v//n/(len(stations)-1)
            around = 1 if j==n-1 and v%n==0 else ring[v%n][2]
            if deck_joint:
                along = np.interp(along, *HOBIE_U)
                if j < keel_index:
                    # Keep the inboard face in the plain gelcoat part of the atlas.
                    around = .88 + .07*around/(5/14)
                else:
                    if side<0:
                        around = 10/14-around
                    tile = math.floor(around)
                    around = tile + np.interp(around-tile, *HOBIE_V)
            uv.data[loop].uv=(along, around)
    # Section traces port-deck edge through the keel and around the deck crown.
    import bmesh
    bm=bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()


def hobie_frame(stations):
    """Four deck pylons and the raised perimeter frame, baked as one opaque mesh."""
    vertices, faces, colors, smooth = [], [], [], []
    alloy, casting, socket, steel = (.22,.24,.25), (.13,.14,.15), (.89,.91,.88), (.68,.71,.72)

    def loft(rings, u, v, tint, count=12, caps=(True,True)):
        start = len(vertices)
        outward = np.dot(np.cross(u,v),np.subtract(rings[-1][:3],rings[0][:3])) > 0

        def face(corners, shade):
            faces.append(corners if outward else corners[::-1])
            smooth.append(shade)

        for x,y,z,ru,rv in rings:
            for j in range(count):
                a = j*math.tau/count
                du,dv = ru*math.cos(a),rv*math.sin(a)
                vertices.append(tuple(c+du*ui+dv*vi for c,ui,vi in zip((x,y,z),u,v)))
                colors.append(tint)
        for k in range(len(rings)-1):
            for j in range(count):
                a,b = start+k*count+j,start+k*count+(j+1)%count
                face((a,b,b+count,a+count),True)
        end = start+(len(rings)-1)*count
        if caps[0]:
            face(tuple(reversed(range(start,start+count))),False)
        if caps[1]:
            face(tuple(range(end,end+count)),False)

    # Match the seating profiles in viewer/board/trampoline.mjs. The rail
    # grooves are level along the sides, with both crossbeams crowned inboard.
    corner_z = .375

    def fore_beam(y):
        crown = max(0,1-(y/1.02)**2)
        return .405+.035*crown,corner_z+.068*crown

    def aft_beam(y):
        return -1.40,corner_z+.035*max(0,1-(y/1.02)**2)

    for side in (-1,1):
        rail_y = side*1.02
        loft([(x,rail_y,corner_z,.042,.034) for x in (-1.315,.320)],
             (0,1,0),(0,0,1),alloy,16,caps=(False,False))
        for x,direction in ((-1.40,-1),(.405,1)):
            # The socket meets the extrusion with the same section at the seam.
            loft([(x+direction*dx,rail_y,corner_z,ry,rz)
                  for dx,ry,rz in ((-.085,.042,.034),(-.066,.044,.036),
                                  (-.044,.050,.043),(-.017,.053,.046),(.022,.050,.045))],
                 (0,1,0),(0,0,1),casting,16,caps=(False,True))
    for beam,beam_x in ((aft_beam,-1.40),(fore_beam,.405)):
        bow = beam_x > 0
        rings = []
        for y in np.linspace(-1.02,1.02,53):
            x,z = beam(y)
            rings.append((x,y,z,.057,.050))
        loft(rings,(1,0,0),(0,0,1),alloy,16,caps=(False,False))
        if bow:
            for side in (-1,1):
                track,web = [],[]
                for y in np.linspace(.16,.90,17):
                    x,z = fore_beam(y)
                    crown = 1-(y/1.02)**2
                    rail_z = .460+.033*crown
                    # Seat the track on a narrow web above the constant-section beam.
                    bottom,top = z+.043,rail_z-.004
                    web.append((x,side*y,(bottom+top)/2,.014,(top-bottom)/2))
                    track.append((x,side*y,rail_z,.014,.007))
                loft(web,(1,0,0),(0,0,1),alloy,8)
                loft(track,(1,0,0),(0,0,1),steel,8)
        else:
            # A contoured mounting web seats the straight mainsheet track.
            rings = []
            for y in np.linspace(-.94,.94,25):
                _,z = aft_beam(y)
                bottom,top = z+.04,.458
                rings.append((beam_x,y,(bottom+top)/2,.024,(top-bottom)/2))
            loft(rings,(1,0,0),(0,0,1),alloy,8)
        for side in (-1,1):
            crown = float(np.interp(beam_x,[s[0] for s in stations],
                                    [sheer+.036*depth for _,_,depth,sheer in stations]))
            pylon_y = side*1.02
            loft([(beam_x,pylon_y,crown-.017,.178,.122),
                  (beam_x,pylon_y,crown+.002,.158,.105),
                  (beam_x,pylon_y,crown+.020,.114,.083),
                  (beam_x,pylon_y,crown+.042,.079,.059),
                  (beam_x,pylon_y,crown+.063,.057,.044),
                  (beam_x,pylon_y,crown+.070,.054,.041)],
                 (1,0,0),(0,1,0),socket,24)
            loft([(beam_x,pylon_y,crown+.024,.053,.039),
                  (beam_x,pylon_y,.350,.054,.040)],(1,0,0),(0,1,0),alloy,16)
            loft([(beam_x,pylon_y,.327,.055,.042),(beam_x,pylon_y,.344,.067,.055),
                  (beam_x,pylon_y,.367,.078,.062),(beam_x,pylon_y,.393,.077,.060)],
                 (1,0,0),(0,1,0),casting,16)
            loft([(beam_x,side*y,corner_z,rx,rz)
                  for y,rx,rz in ((1.02,.057,.050),(1.036,.066,.051),(1.063,.068,.047),
                                  (1.087,.056,.036),(1.103,.028,.019),(1.107,.013,.010))],
                 (1,0,0),(0,0,1),casting,16,caps=(False,True))
            loft([(beam_x,pylon_y+side*d,.357,.009,.009) for d in (.056,.067)],
                 (1,0,0),(0,0,1),steel,8)
    # Dolphin striker on the underside of the forward beam, on the mast axis.
    # The post bottoms in a saddle that carries the bent transverse tension rod.
    mast_x = .44
    loft([(mast_x,0,z,r,r) for z,r in ((.475,.051),(.493,.056),(.506,.047))],
         (1,0,0),(0,1,0),casting)
    loft([(mast_x,0,z,r,r) for z,r in ((.112,.014),(.129,.014),(.134,.0095),
                                         (.385,.0095),(.391,.020),(.400,.020))],
         (1,0,0),(0,1,0),steel)
    loft([(mast_x-.035*abs(y)/1.02,y,z,.0055,.0055) for y,z in ((-.995,.363),(-.94,.333),
          (-.035,.122),(0,.118),(.035,.122),(.94,.333),(.995,.363))],
         (1,0,0),(0,0,1),steel)
    mesh=bpy.data.meshes.new('Hobie trampoline frame')
    mesh.from_pydata(vertices,[],faces)
    mesh.update()
    for poly,shade in zip(mesh.polygons,smooth):
        poly.use_smooth=shade
    color=mesh.color_attributes.new(name='Finish',type='BYTE_COLOR',domain='POINT')
    for vertex,tint in zip(color.data,colors):
        vertex.color_srgb=(*tint,1)
    material=bpy.data.materials.new('Frame finishes')
    material.use_nodes=True
    shader=material.node_tree.nodes.get('Principled BSDF')
    attr=material.node_tree.nodes.new('ShaderNodeVertexColor')
    attr.layer_name=color.name
    material.node_tree.links.new(attr.outputs['Color'],shader.inputs['Base Color'])
    shader.inputs['Metallic'].default_value=.26
    shader.inputs['Roughness'].default_value=.48
    mesh.materials.append(material)
    bpy.context.collection.objects.link(bpy.data.objects.new(mesh.name,mesh))


def export(name):
    bpy.ops.export_scene.gltf(filepath=str(DEST/(name+'.glb')),export_format='GLB',export_yup=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)


bpy.ops.wm.read_factory_settings(use_empty=True)
section=[(-1,0),(-.99,-.16),(-.90,-.47),(-.69,-.77),(-.37,-.94),(0,-1),
         (.37,-.94),(.69,-.77),(.9,-.47),(.99,-.16),(1,0),(.82,.018),(0,.036),(-.82,.018)]
white=coating('Ivory fiberglass gelcoat',(.89,.91,.88),rough=.27,stripes=True)
# Loft the visual hull from the same offsets used for shore contact.
shore = (DEST.parents[1]/'viewer/board/Shore.mo').read_text()
table = re.search(r'constant Real pontoon\[12,4\]=\[(.*?)\];', shore, re.S)[1]
offsets = [list(map(float,row.split(','))) for row in table.split(';')]
stations = [(x,w,sheer-keel,sheer) for x,w,sheer,keel in fair_pontoon(offsets)]
for side in (-1,1):
    hull('Port hull' if side==1 else 'Starboard hull',stations,section,white,side,side*1.02,deck_joint=True)
hobie_frame(stations)
export('hobie-hulls')
if '--hobie-only' in sys.argv:
    sys.exit(0)
red=coating('Vermilion gelcoat',(.80,.105,.08))
stations=[(x,w,(.077+.19*(.48+1.55*w)),.077) for x,w in
          [(-1.1,.22),(-.82,.29),(-.3,.335),(.18,.32),(.63,.235),(.98,.12),(1.22,.01)]]
hull('Sloop hull',stations,section,red)
deck=coating('Ivory deck',(.88,.90,.87),rough=.48)
mesh=bpy.data.meshes['Sloop hull']
mesh.materials.append(deck)
for face in mesh.polygons:
    if face.normal.z>.8:
        face.material_index=1
export('sloop-hull')

build_piccard()
