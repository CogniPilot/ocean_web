#include <vtkCleanPolyData.h>
#include <vtkFlyingEdges3D.h>
#include <vtkGenericCell.h>
#include <vtkImageData.h>
#include <vtkNew.h>
#include <vtkPolyData.h>
#include <vtkPolyDataConnectivityFilter.h>
#include <vtkSTLReader.h>
#include <vtkSTLWriter.h>
#include <vtkStaticCellLocator.h>
#include <vtkWindowedSincPolyDataFilter.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <thread>
#include <vector>

int main(int argc, char **argv) {
    try {
        if (argc != 5) throw std::runtime_error("Expected input STL, output STL, voxel spacing and half-thickness");
        const auto pitch = std::stod(argv[3]), radius = std::stod(argv[4]);
        if (!std::isfinite(pitch) || !std::isfinite(radius) || pitch <= 0 || radius < pitch)
            throw std::runtime_error("The half-thickness must be at least one voxel spacing");
        vtkNew<vtkSTLReader> reader;
        reader->SetFileName(argv[1]);
        reader->Update();
        if (!reader->GetOutput()->GetNumberOfCells()) throw std::runtime_error("Empty input surface");
        vtkNew<vtkCleanPolyData> weld;
        weld->SetInputConnection(reader->GetOutputPort());
        weld->ToleranceIsAbsoluteOn();
        weld->SetAbsoluteTolerance(pitch * 0.1);
        weld->ConvertPolysToLinesOff();
        weld->ConvertLinesToPointsOff();
        vtkNew<vtkPolyDataConnectivityFilter> connected;
        connected->SetInputConnection(weld->GetOutputPort());
        connected->SetExtractionModeToLargestRegion();
        vtkNew<vtkCleanPolyData> surface;
        surface->SetInputConnection(connected->GetOutputPort());
        surface->Update();
        auto *hull = surface->GetOutput();
        if (!hull->GetNumberOfPolys()) throw std::runtime_error("No connected hull faces");
        std::cerr << "Connected hull: " << hull->GetNumberOfPolys()
                  << " of " << reader->GetOutput()->GetNumberOfPolys() << " triangles\n";

        const auto *bounds = hull->GetBounds();
        const auto margin = radius + 2.173 * pitch;
        int size[3];
        double lower[3];
        size_t voxels=1;
        for (int axis=0; axis<3; axis++) {
            lower[axis]=bounds[2*axis]-margin;
            const double count=std::ceil((bounds[2*axis+1]+margin-lower[axis])/pitch)+1;
            if (count>14000000 || count*static_cast<double>(voxels)>14000000)
                throw std::runtime_error("Voxel budget exceeded. Increase the spacing or crop the input.");
            size[axis]=static_cast<int>(count);
            voxels*=size[axis];
        }
        vtkNew<vtkImageData> field;
        field->SetOrigin(lower);
        field->SetSpacing(pitch,pitch,pitch);
        field->SetDimensions(size);
        field->AllocateScalars(VTK_FLOAT,1);
        auto *distance=static_cast<float*>(field->GetScalarPointer());
        vtkNew<vtkStaticCellLocator> locator;
        locator->SetDataSet(hull);
        locator->BuildLocator();

        std::atomic<int> slice{0};
        {
            std::vector<std::jthread> workers;
            for (unsigned i=0;i<std::max(1u,std::min(8u,std::thread::hardware_concurrency()));i++){
                workers.emplace_back([&]{
                    vtkNew<vtkGenericCell> cell;
                    for(int k=slice++;k<size[2];k=slice++){
                        for(int j=0;j<size[1];j++)for(int i=0;i<size[0];i++){
                            const double point[3]={lower[0]+pitch*i,lower[1]+pitch*j,lower[2]+pitch*k};
                            double nearest[3],squared;
                            vtkIdType face;
                            int subId;
                            locator->FindClosestPoint(point,nearest,cell,face,subId,squared);
                            const double signedDistance = std::sqrt(squared) - radius;
                            // Avoid nearly coincident vertices when the isosurface grazes a
                            // voxel corner. Preserve its sign and bound the perturbation.
                            const double regularized = std::copysign(
                                std::max(std::abs(signedDistance), pitch * 0.025), signedDistance);
                            distance[(static_cast<size_t>(k)*size[1]+j)*size[0]+i]=static_cast<float>(regularized);
                        }
                    }
                });
            }
        }

        vtkNew<vtkFlyingEdges3D> envelope;
        envelope->SetInputData(field);
        envelope->SetValue(0,0);
        envelope->ComputeNormalsOff();
        envelope->ComputeScalarsOff();
        // A wall envelope can enclose isolated air pockets. The exterior water
        // and every passage open to it share the outer connected surface.
        vtkNew<vtkPolyDataConnectivityFilter> wetSurface;
        wetSurface->SetInputConnection(envelope->GetOutputPort());
        wetSurface->SetExtractionModeToLargestRegion();
        vtkNew<vtkCleanPolyData> cleaned;
        cleaned->SetInputConnection(wetSurface->GetOutputPort());
        cleaned->ConvertPolysToLinesOff();
        cleaned->ConvertLinesToPointsOff();
        cleaned->Update();
        vtkNew<vtkWindowedSincPolyDataFilter> smooth;
        smooth->SetInputConnection(cleaned->GetOutputPort());
        smooth->SetNumberOfIterations(12);
        smooth->SetPassBand(0.12);
        smooth->NormalizeCoordinatesOn();
        smooth->Update();
        auto *wall=smooth->GetOutput();
        if (!wall->GetNumberOfPolys()) throw std::runtime_error("No wall surface could be reconstructed");
        vtkNew<vtkSTLWriter> writer;
        writer->SetInputData(wall);
        writer->SetFileName(argv[2]);
        writer->SetFileTypeToBinary();
        if (!writer->Write()) throw std::runtime_error("Could not write cleaned wall surface");
        std::cerr<<"Cleaned wall: "<<wall->GetNumberOfPoints()<<" points, "<<wall->GetNumberOfPolys()
                 <<" triangles at "<<pitch<<" m spacing\n";
    } catch(const std::exception &e) {
        std::cerr<<"CFD surface cleanup: "<<e.what()<<'\n';
        return 1;
    }
}
