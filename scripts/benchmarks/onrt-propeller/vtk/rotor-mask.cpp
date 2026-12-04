// Rasterize the port propeller at six subcells per axis for a quarter revolution.
#include <vtkCellData.h>
#include <vtkCompositeDataIterator.h>
#include <vtkDataArray.h>
#include <vtkImageData.h>
#include <vtkImageStencilToImage.h>
#include <vtkInformation.h>
#include <vtkMultiBlockDataSet.h>
#include <vtkNew.h>
#include <vtkOpenFOAMReader.h>
#include <vtkPolyData.h>
#include <vtkPolyDataNormals.h>
#include <vtkPolyDataToImageStencil.h>
#include <vtkSTLReader.h>
#include <vtkStaticCellLocator.h>
#include <vtkTriangleFilter.h>

#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <numbers>
#include <stdexcept>
#include <vector>

namespace {
vtkSmartPointer<vtkPolyData> load_surface(const std::filesystem::path &path) {
    if (path.extension() == ".stl") {
        vtkNew<vtkSTLReader> cad;
        cad->SetFileName(path.c_str());
        cad->Update();
        return cad->GetOutput();
    }
    if (path.extension() != ".foam") throw std::runtime_error("expected shaft-aligned .stl or .foam");
    vtkNew<vtkOpenFOAMReader> foam;
    foam->SetFileName(path.c_str());
    foam->UpdateInformation();
    foam->EnableAllPatchArrays();
    foam->Update();
    auto it = vtkSmartPointer<vtkCompositeDataIterator>::Take(foam->GetOutput()->NewIterator());
    for (it->InitTraversal(); !it->IsDoneWithTraversal(); it->GoToNextItem()) {
        auto *name = it->GetCurrentMetaData()->Get(vtkCompositeDataSet::NAME());
        if (name && std::string_view(name) == "propeller") {
            vtkNew<vtkTriangleFilter> triangles;
            triangles->SetInputData(it->GetCurrentDataObject());
            triangles->Update();
            return triangles->GetOutput();
        }
    }
    throw std::runtime_error("OpenFOAM case has no propeller wall");
}

template<class T> void write(std::ofstream &out, const T *data, size_t count) {
    static_assert(std::endian::native == std::endian::little);
    out.write(reinterpret_cast<const char *>(data), count * sizeof(T));
}

void generate(int argc, char **argv) {
    if (argc != 4 && argc != 5) throw std::runtime_error("usage: rotor-mask SURFACE OUTPUT CELLS_PER_DIAMETER [NORMAL_TENSORS]");
    const int resolution = std::stoi(argv[3]);
    if (resolution < 8 || resolution > 64) throw std::runtime_error("resolution must be in [8,64]");
    const int width = 2 * static_cast<int>(std::ceil(0.62 * resolution));
    constexpr int frames = 120, sub = 6;
    const int size = width * sub, cells = width * width * width;
    const double dx = 0.1066 / resolution, voxel = dx / sub, origin = -(width/2)*dx+voxel/2;
    auto surface = load_surface(argv[1]);
    if (!surface || !surface->GetNumberOfCells()) throw std::runtime_error("empty blade geometry");
    vtkNew<vtkPolyDataToImageStencil> stencil;
    stencil->SetInputData(surface);
    stencil->SetOutputOrigin(origin,origin,origin);
    stencil->SetOutputSpacing(voxel,voxel,voxel);
    stencil->SetOutputWholeExtent(0,size-1,0,size-1,0,size-1);
    vtkNew<vtkImageStencilToImage> image;
    image->SetInputConnection(stencil->GetOutputPort());
    image->SetInsideValue(1);
    image->SetOutsideValue(0);
    image->SetOutputScalarTypeToUnsignedChar();
    image->Update();
    auto *solid = static_cast<unsigned char *>(image->GetOutput()->GetScalarPointer());
    vtkNew<vtkPolyDataNormals> normals;
    vtkNew<vtkStaticCellLocator> locator;
    vtkDataArray *directions = nullptr;
    std::ofstream mask, tensors;
    mask.exceptions(std::ios::badbit | std::ios::failbit);
    mask.open(argv[2], std::ios::binary);
    const int32_t header[] = {resolution, width, frames};
    write(mask,header,3);
    if (argc == 5) {
        if (std::filesystem::path(argv[2]) == argv[4]) throw std::runtime_error("supply separate mask and tensor destinations");
        tensors.exceptions(std::ios::badbit | std::ios::failbit);
        tensors.open(argv[4], std::ios::binary);
        write(tensors,header,3);
        normals->SetInputData(surface);
        normals->ComputeCellNormalsOn(); normals->ComputePointNormalsOff(); normals->SplittingOff();
        normals->Update();
        directions = normals->GetOutput()->GetCellData()->GetNormals();
        locator->SetDataSet(normals->GetOutput());
        locator->BuildLocator();
    }
    for (int phase = 0; phase < frames; ++phase) {
        const double angle = phase * std::numbers::pi / (2*frames);
        const double c = std::cos(angle), s = std::sin(angle);
        std::vector<unsigned char> counts(cells);
        for (int z=0; z<size; ++z) for (int y=0; y<size; ++y) {
            const double yy = (y+0.5-size/2.)*voxel, zz = (z+0.5-size/2.)*voxel;
            const int iy=std::floor((yy*c+zz*s)/voxel+size/2.);
            const int iz=std::floor((-yy*s+zz*c)/voxel+size/2.);
            if (iy<0 || iz<0 || iy>=size || iz>=size) continue;
            auto *row = solid + (iz*size+iy)*size;
            auto *coarse = counts.data() + (z/sub*width+y/sub)*width;
            for (int x=0; x<size; ++x) coarse[x/sub] += row[x];
        }
        for (auto &n : counts) n=static_cast<unsigned char>(std::nearbyint((static_cast<double>(n) / (sub*sub*sub)) * 255.));
        write(mask,counts.data(),cells);
        if (!directions) continue;
        std::vector<std::array<float,6>> projectors(cells);
        for (int i=0; i<cells; ++i) {
            if (counts[i] == 255) {projectors[i] = {1,1,1,0,0,0}; continue;}
            if (!counts[i]) continue;
            const double x=(i%width+.5-width/2.)*dx, y=(i/width%width+.5-width/2.)*dx, z=(i/width/width+.5-width/2.)*dx;
            const double point[]={x,y*c+z*s,-y*s+z*c};
            double closest[3], dist2, n[3];
            int subId;
            vtkIdType face;
            locator->FindClosestPoint(point,closest,face,subId,dist2);
            directions->GetTuple(face,n);
            const double nx=n[0], ny=c*n[1]-s*n[2], nz=s*n[1]+c*n[2];
            projectors[i] = {float(nx*nx),float(ny*ny),float(nz*nz),float(nx*ny),float(nx*nz),float(ny*nz)};
        }
        write(tensors,projectors.data(),cells);
    }
    mask.close();
    if (directions) tensors.close();
}
}

int main(int argc, char **argv) {
    try {generate(argc,argv);}
    catch (const std::exception &error) {std::cerr << error.what() << '\n'; return 1;}
}
