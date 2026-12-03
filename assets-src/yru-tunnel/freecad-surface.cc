// Tessellate one FreeCAD Shape.brp in its original millimetre coordinates.
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <iomanip>
#include <iostream>

int main(int argc, char** argv) {
    TopoDS_Shape shape;
    BRep_Builder builder;
    if (argc != 2 || !BRepTools::Read(shape, argv[1], builder)) return 1;
    BRepMesh_IncrementalMesh mesh(shape, 0.30, false, 0.09);
    std::cout << std::fixed << std::setprecision(3);
    for (TopExp_Explorer faces(shape, TopAbs_FACE); faces.More(); faces.Next()) {
        const auto face = TopoDS::Face(faces.Current());
        TopLoc_Location location;
        const auto surface = BRep_Tool::Triangulation(face, location);
        if (surface.IsNull()) return 2;
        for (int i = 1; i <= surface->NbNodes(); ++i) {
            const auto p = surface->Node(i).Transformed(location.Transformation());
            std::cout << "v " << p.X() << ' ' << p.Y() << ' ' << p.Z() << '\n';
        }
        for (int i = 1; i <= surface->NbTriangles(); ++i) {
            int a, b, c;
            surface->Triangle(i).Get(a,b,c);
            if (face.Orientation() == TopAbs_REVERSED) std::swap(b,c);
            std::cout << "f " << a << ' ' << b << ' ' << c << '\n';
        }
        // Each of the eight imported sail shapes has exactly one face.
        faces.Next();
        return faces.More() ? 3 : 0;
    }
    return 4;
}
