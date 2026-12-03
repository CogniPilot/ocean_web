"""Add terrain, island obstacles and self-contact to the pinned Microduck browser plant."""

import argparse
from pathlib import Path
import re

CONTACTS = (
    "leftSoleContact", "rightSoleContact", "trunkContact", "leftHipYawLinkContact",
    "leftHipRollLinkContact", "leftUpperLegContact", "leftLowerLegContact",
    "leftFootContact", "neckLinkContact", "headPitchLinkContact", "headYawLinkContact",
    "headContact", "rightHipYawLinkContact", "rightHipRollLinkContact",
    "rightUpperLegContact", "rightLowerLegContact", "rightFootContact",
)

# Centreline endpoints and radii fitted to the Pollen collision meshes in each
# component's own frame. Keep the limb proxies inside the housings so the
# knee/hip clearances and existing walking policy remain usable.
CAPSULES = {
    "trunk": ("{-.018,0,.015}", "{-.035,0,-.018}", ".022"),
    "leftUpperLeg": ("{.004,.003,.011}*plant.leftUpperLeg.lengthScale",
                     "{.015,.032,.012}*plant.leftUpperLeg.lengthScale", ".012*plant.leftUpperLeg.lengthScale"),
    "leftLowerLeg": ("{0,.008,-.011}*plant.leftLowerLeg.lengthScale",
                     "{0,.041,-.012}*plant.leftLowerLeg.lengthScale", ".011*plant.leftLowerLeg.lengthScale"),
    "leftFoot": ("{-.021,-.015,-.017}", "{.006,-.015,-.015}", ".013"),
    "neckLink": ("{0,-.011,.014}", "{0,-.043,.014}", ".012"),
    "head": ("{.008,0,-.009}", "{.011,0,-.051}", ".029"),
    "rightUpperLeg": ("{-.004,.003,.011}*plant.rightUpperLeg.lengthScale",
                      "{-.015,.032,.012}*plant.rightUpperLeg.lengthScale", ".012*plant.rightUpperLeg.lengthScale"),
    "rightLowerLeg": ("{-.008,0,-.011}*plant.rightLowerLeg.lengthScale",
                      "{-.041,0,-.012}*plant.rightLowerLeg.lengthScale", ".011*plant.rightLowerLeg.lengthScale"),
    "rightFoot": ("{.021,-.015,-.017}", "{-.006,-.015,-.015}", ".013"),
}

HEAD_MODEL = Path(__file__).resolve().parents[1] / "models/MicroduckHeadContact.mo"
WHEELS = (
    ("leftFrontWheel", "leftFoot", "{-.0395,-.0325,-.0147}", 0),
    ("leftRearWheel", "leftFoot", "{.0255,-.0325,-.0147}", 0),
    ("rightFrontWheel", "rightFoot", "{.0395,-.0325,-.0144819}", 180),
    ("rightRearWheel", "rightFoot", "{-.0255,-.0325,-.0144819}", 180),
)


def substitute(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Pinned Microduck source changed near {old}")
    return text.replace(old, new)


def internal_contacts(wrapper, rollers):
    names = list(CAPSULES)
    left = names[1:4]
    right = names[6:9]
    # Direct neighbours have designed-in overlap at their bearings. Test
    # surfaces across legs, between limbs and shells, and beyond each knee.
    pairs = (
        [(a, b) for a in left for b in right]
        + [("trunk", b) for b in (left[1], left[2], "head", right[1], right[2])]
        + [(a, b) for a in ("neckLink", "head") for b in left + right]
        + [(left[0], left[2]), (right[0], right[2])]
    )
    wheels = WHEELS if rollers else ()
    if rollers:
        left_wheels, right_wheels = ([row[0] for row in side] for side in (wheels[:2], wheels[2:]))
        pairs += [(a, b) for a in left_wheels for b in right_wheels]
        for name, foot, _, _ in wheels:
            opposite_leg = right if foot == "leftFoot" else left
            pairs += [(name, other) for other in opposite_leg + ["trunk", "head"]]
    names.extend(name for name, _, _, _ in wheels)
    size = len(names)
    sphere_count = 15 if rollers else 23
    pair_rows = ",".join("{%d,%d}" % (names.index(a) + 1, names.index(b) + 1) for a, b in pairs)
    wrapper = substitute(wrapper, "  MicroduckJawLocked plant(", f"""
  parameter Real selfContactStiffness(unit="N/m")=2600;
  output Real groundShapes[{sphere_count},4] "World ground-contact sphere centres and radii";
  output Real headGroundWire[MicroduckHeadContact.edgeCount,2,3] "Edges of the head's Modelica collision hull";
  output Real selfShapes[{size},7] "World self-contact capsule endpoints and radii";
  output Real selfContactStatus[3] "Contact count, maximum compression and load";
  input Real obstacleBoxes[MicroduckObstacleContact.slots,7]=zeros(MicroduckObstacleContact.slots,7);
  input Real obstacleCapsules[MicroduckObstacleContact.slots,7]=zeros(MicroduckObstacleContact.slots,7);
  output Real obstacleContactStatus[3] "Contact count, maximum compression and load from static island solids";
  final parameter Integer selfPairs[{len(pairs)},2]={{{pair_rows}}};
  Real selfWrenches[{size},6],selfOrigins[{size},3],selfVelocities[{size},3],selfAngularVelocities[{size},3];
  Real internalWrenches[{size},6],obstacleWrenches[{size},6];
  MicroduckJawLocked plant(""" + "".join(f"\n    {name}(selfWrench=selfWrenches[{i},:]),"
                                       for i, (name, _, _, _) in enumerate(wheels, len(CAPSULES) + 1)))
    equations = []
    for i, (name, (a, b, radius)) in enumerate(CAPSULES.items(), 1):
        contact = f"{name}Contact"
        old = f"{contact}(groundHeight="
        wrapper = substitute(wrapper, old, f"{contact}(selfWrench=selfWrenches[{i},:], groundHeight=")
        frame = f"plant.{contact}.frame_a"
        if contact == "trunkContact":
            a = f"plant.{contact}.centre[1,:]"
            b = f"plant.{contact}.centre[2,:]"
            radius = f"plant.{contact}.radius[1]"
        equations.extend([
            f"  selfOrigins[{i},:]={frame}.r_0;",
            f"  selfVelocities[{i},:]=plant.{contact}.v0;",
            f"  selfAngularVelocities[{i},:]=transpose({frame}.R.T)*{frame}.R.w;",
            f"  selfShapes[{i},1:3]=selfOrigins[{i},:]+transpose({frame}.R.T)*({a});",
            f"  selfShapes[{i},4:6]=selfOrigins[{i},:]+transpose({frame}.R.T)*({b});",
            f"  selfShapes[{i},7]={radius};",
        ])
    for i, (name, _, _, _) in enumerate(wheels, len(CAPSULES) + 1):
        wheel = f"plant.{name}"
        equations.extend([
            f"  selfOrigins[{i},:]={wheel}.pose[1:3];",
            f"  selfVelocities[{i},:]={wheel}.velocity;",
            f"  selfAngularVelocities[{i},:]={wheel}.angularVelocity;",
            f"  selfShapes[{i},1:3]=selfOrigins[{i},:]-{wheel}.halfWidth*{wheel}.axis;",
            f"  selfShapes[{i},4:6]=selfOrigins[{i},:]+{wheel}.halfWidth*{wheel}.axis;",
            f"  selfShapes[{i},7]={wheel}.radius;",
        ])
    equations.append("  (internalWrenches,selfContactStatus)=MicroduckSelfContact.loads(selfShapes,selfPairs,selfOrigins,"
                     "selfVelocities,selfAngularVelocities,selfContactStiffness);")
    equations.append("  (obstacleWrenches,obstacleContactStatus)=MicroduckObstacleContact.loads("
                     "selfShapes,selfOrigins,selfVelocities,selfAngularVelocities,obstacleBoxes,obstacleCapsules);")
    equations.append("  selfWrenches=internalWrenches+obstacleWrenches;")
    row = 1
    for name in CONTACTS:
        if rollers and "Sole" in name:
            continue
        if name == "headContact":
            equations.append("  headGroundWire=plant.headContact.wire;")
            continue
        count = 4 if "Sole" in name else 2 if name == "trunkContact" else 1
        equations.append(f"  groundShapes[{row}:{row + count - 1},:]=plant.{name}.worldSpheres;")
        row += count
    return substitute(wrapper, "equation\n  groundProbe=", "equation\n" + "\n".join(equations) + "\n  groundProbe=")


def add_rollers(parts):
    # Ankle inertials and passive joints from Pollen robot_allcollisions_rollers.xml.
    robot = parts["Microduck"]
    robot = substitute(robot, "protected\n  final parameter Real startHeight", """  input Real wheelGroundHeight[4]=zeros(4);
""" + "\n".join(
        f"  MicroduckRoller.Wheel {name}(axlePosition={centre},axleRotation={rotation},groundHeight=wheelGroundHeight[{i}]);"
        for i, (name, _, centre, rotation) in enumerate(WHEELS, 1)
    ) + "\nprotected\n  final parameter Real startHeight")
    experiment = "  annotation(experiment(StopTime=2,Interval=0.02,Tolerance=1e-5));"
    robot = substitute(robot, experiment, "\n".join(
        f"  connect({foot}.frame_a,{name}.ankle);" for name, foot, _, _ in WHEELS
    ) + "\n" + experiment)
    parts["Microduck"] = robot
    wrapper = parts["MicroduckWholeSystem"]
    wrapper = substitute(wrapper, "  MicroduckJawLocked plant(", """  input Real wheelGroundHeight[4](each unit="m")=zeros(4);
  output Real wheelProbe[4,3](each unit="m");
  output Real wheelPose[4,12];
  output Real wheelRate[4](each unit="rad/s");
  output Real wheelLoad[4](each unit="N");
  output Real wheelDimensions[4,2] "Radius and half-width of each tire's ground contact geometry, m";
  MicroduckJawLocked plant(
    wheelGroundHeight=wheelGroundHeight,
    leftFoot(m=.02087,r_CM={-.00680626,-.0143677,-.0151851},I_11=4.85529e-6,I_22=9.6767e-6,
      I_33=8.22681e-6,I_21=-3.18897e-7,I_31=5.6657e-8,I_32=1.31522e-7),
    rightFoot(m=.0208701,r_CM={.00680653,-.0143679,-.0149822},I_11=4.8595e-6,I_22=9.68066e-6,
      I_33=8.22663e-6,I_21=3.18865e-7,I_31=-6.7107e-8,I_32=1.66791e-7),""")
    for index, side in enumerate(("left", "right"), 1):
        binding = f"    {side}SoleContact(groundHeight=groundHeight[{index}], k="
        wrapper = substitute(wrapper, binding + "510", binding + "0")
    equations = "\n".join(
        f"  {output}[{i}{subscript}]=plant.{name}.{member};"
        for i, (name, _, _, _) in enumerate(WHEELS, 1)
        for output, subscript, member in (("wheelPose", ",:", "pose"), ("wheelProbe", ",:", "probe"),
                                          ("wheelRate", "", "axleRate"), ("wheelLoad", "", "normal"),
                                          ("wheelDimensions", ",1", "radius"), ("wheelDimensions", ",2", "halfWidth"))
    )
    parts["MicroduckWholeSystem"] = substitute(wrapper, experiment, equations + "\n" + experiment)
    parts["MicroduckRoller"] = (Path(__file__).resolve().parents[1] / "models/MicroduckRoller.mo").read_text()


def assemble(site, rollers=False):
    sources = site / "sources"
    files = sorted(sources.glob("*.mo"))
    files.append(site / "fmu-sources/MicroduckWholeSystem.mo")
    parts = {f.stem: re.sub(r"^within;\s*", "", f.read_text(), flags=re.MULTILINE) for f in files}
    # The pinned browser plant includes its own MultiBodyLie package, but uses shared LieGroups.
    parts = {name: re.sub(r"(?<![\w.])LieGroups\.", "Robotics.LieGroups.", source)
             for name, source in parts.items()}
    contact = parts["GroundContact"]
    contact = substitute(contact, "  MultiBodyLie.Interfaces.Frame_a frame_a;", """  input Real groundHeight=0;
  input Real selfWrench[6]=zeros(6);
  output Real worldSpheres[n,4];
  MultiBodyLie.Interfaces.Frame_a frame_a;""")
    contact = substitute(contact, "k, d, mu, eps, v_eps);", "k, d, mu, eps, v_eps, groundHeight);")
    contact = substitute(contact, "  input Real v_eps;", "  input Real v_eps;\n  input Real groundHeight;")
    contact = substitute(contact, "r0[3] + arm[3] - radius[i]", "r0[3] + arm[3] - radius[i] - groundHeight")
    contact = substitute(contact, "-(r0[3] + lowest[3])", "groundHeight - (r0[3] + lowest[3])")
    contact = substitute(contact, "  wrench.force = f;\n  wrench.torque = tau;", """  wrench.force = f + selfWrench[1:3];
  wrench.torque = tau + selfWrench[4:6];
  for i in 1:n loop
    worldSpheres[i,1:3] = frame_a.r_0 + transpose(frame_a.R.T)*centre[i,:];
    worldSpheres[i,4] = radius[i];
  end for;""")
    parts["GroundContact"] = contact
    parts["MultiBodyLie"] = substitute(parts["MultiBodyLie"],
        '      parameter String shapeType = "cylinder" "Ignored: no animation";\n', "")

    parts["MicroduckComponents"] = substitute(parts["MicroduckComponents"], "end MicroduckComponents;", """  model ShellContact
    parameter Real a[3];
    parameter Real b[3];
    parameter Real shellRadius;
    extends GroundContactBody(n=2, centre={a,b}, radius=fill(shellRadius,2), k=10000, mu=0.8);
  end ShellContact;
end MicroduckComponents;""")
    a, b, radius = CAPSULES["trunk"]
    parts["Microduck"] = substitute(parts["Microduck"],
        "C.BodyContact trunkContact(point=trunk.r_CM,radiusValue=0.012);",
        f"C.ShellContact trunkContact(a={a},b={b},shellRadius={radius});")
    parts["Microduck"] = substitute(parts["Microduck"],
        "C.BodyContact headContact(point=head.r_CM,radiusValue=0.012);",
        "MicroduckHeadContact.Ground headContact;")
    parts["MicroduckHeadContact"] = HEAD_MODEL.read_text()
    parts["MicroduckSelfContact"] = (Path(__file__).resolve().parents[1] / "models/MicroduckSelfContact.mo").read_text()
    parts["MicroduckObstacleContact"] = (Path(__file__).resolve().parents[1] / "models/MicroduckObstacleContact.mo").read_text()
    wrapper = parts["MicroduckWholeSystem"]
    wrapper = substitute(wrapper, "  MicroduckJawLocked plant(", """
  input Real groundHeight[17](each unit="m")=zeros(17) "Support elevation below each contact frame";
  output Real groundProbe[17,3](each unit="m") "Contact frame origins for terrain queries";
  MicroduckJawLocked plant(""")
    for i, name in enumerate(CONTACTS, 1):
        wrapper = substitute(wrapper, f"    {name}(k=510", f"    {name}(groundHeight=groundHeight[{i}], k=510")
    positions = ",\n    ".join(f"plant.{name}.frame_a.r_0" for name in CONTACTS)
    wrapper = substitute(wrapper, "equation\n  imageCentroid", f"equation\n  groundProbe={{\n    {positions}}};\n  imageCentroid")
    parts["MicroduckWholeSystem"] = internal_contacts(wrapper, rollers)
    if rollers:
        add_rollers(parts)
    return "\n\n".join(parts.values())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--rollers", action="store_true", help="Build the passive roller-skate variant")
    args = parser.parse_args()
    args.output.write_text(assemble(args.site, args.rollers), encoding="utf-8")
