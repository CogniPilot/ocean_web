#include <vtkCellArray.h>
#include <vtkCellData.h>
#include <vtkCutter.h>
#include <vtkDataArray.h>
#include <vtkDoubleArray.h>
#include <vtkExtractEdges.h>
#include <vtkMultiBlockDataSet.h>
#include <vtkNew.h>
#include <vtkOpenFOAMReader.h>
#include <vtkPlane.h>
#include <vtkPolyData.h>
#include <vtkStaticCellLocator.h>
#include <vtkUnstructuredGrid.h>

#include <bit>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string_view>

namespace {
void write_u32(std::ostream &stream, uint32_t value) {
    for (unsigned shift = 0; shift < 32; shift += 8)
        stream.put(static_cast<char>((value >> shift) & 0xff));
}

uint32_t as_u32(vtkIdType value) {
    if (value < 0 || static_cast<uint64_t>(value) > std::numeric_limits<uint32_t>::max())
        throw std::runtime_error("mesh index exceeds the output format");
    return static_cast<uint32_t>(value);
}

vtkUnstructuredGrid *read(vtkOpenFOAMReader &reader, const char *path, bool initial) {
    reader.SetFileName(path);
    if (initial)
        reader.SkipZeroTimeOff();
    reader.UpdateInformation();
    reader.DisableAllPatchArrays();
    reader.SetPatchArrayStatus("internalMesh", 1);
    if (!initial) {
        auto *times = reader.GetTimeValues();
        if (!times || !times->GetNumberOfValues())
            throw std::runtime_error("OpenFOAM case has no recorded times");
        reader.DisableAllCellArrays();
        reader.SetCellArrayStatus("U", 1);
        reader.UpdateTimeStep(times->GetRange()[1]);
    } else {
        reader.DisableAllCellArrays();
        reader.UpdateTimeStep(0);
    }
    auto *mesh = vtkUnstructuredGrid::SafeDownCast(reader.GetOutput()->GetBlock(0));
    if (!mesh || !mesh->GetNumberOfCells())
        throw std::runtime_error("no OpenFOAM volume mesh at the requested time");
    return mesh;
}

void write_edges(vtkDataSet *mesh, vtkIdType cells, float diameter, const std::filesystem::path &path) {
    vtkNew<vtkExtractEdges> edges;
    edges->SetInputData(mesh);
    edges->Update();
    auto *geometry = edges->GetOutput();
    auto *lines = geometry->GetLines();
    auto *offsets = lines->GetOffsetsArray();
    auto *connectivity = lines->GetConnectivityArray();
    if (!geometry->GetPoints() || !offsets || !connectivity)
        throw std::runtime_error("empty OpenFOAM mesh edge set");
    for (vtkIdType i = 1; i < offsets->GetNumberOfTuples(); ++i) {
        if (offsets->GetVariantValue(i).ToLongLong() - offsets->GetVariantValue(i - 1).ToLongLong() != 2)
            throw std::runtime_error("expected two vertices per edge");
    }
    std::ofstream stream(path, std::ios::binary | std::ios::trunc);
    stream.exceptions(std::ios::failbit | std::ios::badbit);
    write_u32(stream, as_u32(geometry->GetNumberOfPoints()));
    write_u32(stream, as_u32(connectivity->GetNumberOfTuples()));
    for (vtkIdType i = 0; i < geometry->GetNumberOfPoints(); ++i) {
        double point[3];
        geometry->GetPoint(i, point);
        for (double coordinate : point)
            write_u32(stream, std::bit_cast<uint32_t>(static_cast<float>(coordinate) / diameter));
    }
    for (vtkIdType i = 0; i < connectivity->GetNumberOfTuples(); ++i)
        write_u32(stream, as_u32(connectivity->GetVariantValue(i).ToLongLong()));
    stream.close();
    std::cout << path.stem().string() << ' ' << cells << " cells, "
              << connectivity->GetNumberOfTuples() / 2 << " edges\n";
}

void export_mesh(const char *foam, const char *output, float diameter) {
    if (!(diameter > 0) || !std::isfinite(diameter))
        throw std::runtime_error("invalid propeller diameter");
    vtkNew<vtkOpenFOAMReader> reader;
    auto *mesh = read(*reader, foam, true);
    vtkNew<vtkPlane> plane;
    plane->SetOrigin(0, 0, 0);
    plane->SetNormal(0, 0, 1);
    vtkNew<vtkCutter> section;
    section->SetInputData(mesh);
    section->SetCutFunction(plane);
    section->GenerateTrianglesOff();
    section->Update();
    std::filesystem::path path(output);
    write_edges(section->GetOutput(), mesh->GetNumberOfCells(), diameter, path / "section.bin");
    write_edges(mesh, mesh->GetNumberOfCells(), diameter, path / "volume.bin");
}

void sample(const char *foam, const char *positions, const char *output) {
    vtkNew<vtkOpenFOAMReader> reader;
    auto *mesh = read(*reader, foam, false);
    auto *velocity = mesh->GetCellData()->GetArray("U");
    if (!velocity || velocity->GetNumberOfComponents() != 3)
        throw std::runtime_error("OpenFOAM cell velocity U is missing");
    vtkNew<vtkStaticCellLocator> locator;
    locator->SetDataSet(mesh);
    locator->BuildLocator();
    std::ifstream points(positions);
    std::ofstream results(output);
    if (!points || !results)
        throw std::runtime_error("cannot open probe files");
    results.exceptions(std::ios::failbit | std::ios::badbit);
    results << std::setprecision(17);
    double point[3];
    while (points >> point[0] >> point[1] >> point[2]) {
        const auto cell = locator->FindCell(point);
        if (cell < 0)
            throw std::runtime_error("wake probe outside the water mesh");
        double value[3];
        velocity->GetTuple(cell, value);
        results << value[0] << ' ' << value[1] << ' ' << value[2] << '\n';
    }
    if (!points.eof())
        throw std::runtime_error("invalid probe position");
    results.close();
}
}

int main(int argc, char **argv) {
    try {
        if (argc == 5 && std::string_view(argv[1]) == "mesh") {
            export_mesh(argv[2], argv[3], std::stof(argv[4]));
        } else if (argc == 5 && std::string_view(argv[1]) == "sample") {
            sample(argv[2], argv[3], argv[4]);
        } else {
            throw std::runtime_error("expected mesh CASE.foam OUTPUT DIAMETER or sample CASE.foam POSITIONS OUTPUT");
        }
    } catch (const std::exception &error) {
        std::cerr << "OpenFOAM VTK: " << error.what() << '\n';
        return 1;
    }
    return 0;
}
