#include <BRep_Builder.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
#include <TopoDS_Compound.hxx>
#include <TopExp_Explorer.hxx>
#include <iostream>

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    BRep_Builder builder;
    TopoDS_Compound model;
    builder.MakeCompound(model);
    const auto point = [](double x, double y, double z) { return gp_Pnt(1000*x, 1000*y, 1000*z); };
    const auto box = [&](double x, double y, double z, double length, double width, double height, double yaw, double tilt) {
        auto solid = BRepPrimAPI_MakeBox(point(x-length/2,y-width/2,z-height/2),1000*length,1000*width,1000*height).Shape();
        if (yaw != 0 || tilt != 0) {
            const auto center = point(x,y,z);
            gp_Trsf heading, lean;
            heading.SetRotation(gp_Ax1(center,gp_Dir(0,0,1)),yaw);
            lean.SetRotation(gp_Ax1(center,gp_Dir(1,0,0)),tilt);
            solid = BRepBuilderAPI_Transform(solid,heading * lean,true).Shape();
        }
        builder.Add(model,solid);
    };
    const auto tube = [&](double x, double y, double z, double u, double v, double w, double radius) {
        const auto start=point(x,y,z),end=point(u,v,w);
        const gp_Ax2 axis(start,gp_Dir(gp_Vec(start,end)));
        builder.Add(model,BRepPrimAPI_MakeCylinder(axis,1000*radius,start.Distance(end)).Shape());
    };
    const auto face = [&](double x,double y,double z,double u,double v,double w,double a,double b,double c) {
        BRepBuilderAPI_MakePolygon boundary(point(x,y,z),point(u,v,w),point(a,b,c),true);
        builder.Add(model,BRepBuilderAPI_MakeFace(boundary.Wire()).Shape());
    };
    #include "parts.inc"
    STEPControl_Writer writer;
    if (writer.Transfer(model,STEPControl_AsIs)!=IFSelect_RetDone || writer.Write(argv[1])!=IFSelect_RetDone) return 1;
    STEPControl_Reader check;
    if (check.ReadFile(argv[1])!=IFSelect_RetDone || check.TransferRoots()==0) return 1;
    std::size_t solids=0;
    for (TopExp_Explorer parts(check.OneShape(),TopAbs_SOLID); parts.More(); parts.Next()) ++solids;
    std::cout<<"STEP round trip preserved "<<solids<<" solids\n";
    return solids>0?0:1;
}
