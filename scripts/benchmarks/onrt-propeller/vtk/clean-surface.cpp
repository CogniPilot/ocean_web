#include <vtkCleanPolyData.h>
#include <vtkFlyingEdges3D.h>
#include <vtkGenericCell.h>
#include <vtkImageData.h>
#include <vtkNew.h>
#include <vtkPolyData.h>
#include <vtkSTLReader.h>
#include <vtkSTLWriter.h>
#include <vtkStaticCellLocator.h>
#include <vtkWindowedSincPolyDataFilter.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string>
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
        auto *hull = reader->GetOutput();
        std::cerr << "Source surface: " << hull->GetNumberOfPolys() << " triangles\n";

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

        // The smallest distance magnitude stored, and the value given to filled and removed nodes.
        const float snap=static_cast<float>(pitch*0.025);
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
                                std::max<double>(std::abs(signedDistance), snap), signedDistance);
                            distance[(static_cast<size_t>(k)*size[1]+j)*size[0]+i]=static_cast<float>(regularized);
                        }
                    }
                });
            }
        }

        // Water is what a flood fill from the domain boundary reaches. Everything else is hull.
        const int nx=size[0], ny=size[1], nz=size[2];
        const auto index=[&](int i,int j,int k){return (static_cast<size_t>(k)*ny+j)*nx+i;};
        // seed: one voxel of the region. sealed: the nodes of a hull piece that were sealed water.
        struct Region { size_t nodes=0, seed=0, sealed=0; double centre[3]={0,0,0}; int low[3], high[3]; };
        const auto measure=[&](Region &region,size_t n){
            const int at[3]={static_cast<int>(n%nx),static_cast<int>(n/nx%ny),static_cast<int>(n/nx/ny)};
            for(int axis=0;axis<3;axis++){
                if(!region.nodes||at[axis]<region.low[axis]) region.low[axis]=at[axis];
                if(!region.nodes||at[axis]>region.high[axis]) region.high[axis]=at[axis];
                region.centre[axis]+=at[axis];
            }
            region.nodes++;
        };
        const auto describe=[&](const char *label,const Region &region){
            std::cerr<<label<<": "<<(region.nodes-region.sealed)*pitch*pitch*pitch<<" m3, size";
            for(int axis=0;axis<3;axis++) std::cerr<<' '<<(region.high[axis]-region.low[axis]+1)*pitch;
            std::cerr<<" m, centre";
            for(int axis=0;axis<3;axis++) std::cerr<<' '<<lower[axis]+pitch*region.centre[axis]/region.nodes;
            std::cerr<<" m\n";
        };
        // Water and hull each join through voxel faces only. That does not guarantee a single
        // closed boundary where they meet at a diagonal, so check-wreck-surface verifies the wall.
        constexpr int open_water=0, pocket=1, first_piece=2;
        std::vector<int> label(voxels,-1);
        std::vector<size_t> stack;
        const auto spread=[&](int mark,bool wet,Region *region){
            while(!stack.empty()){
                const size_t n=stack.back();
                stack.pop_back();
                if(region) measure(*region,n);
                const int at[3]={static_cast<int>(n%nx),static_cast<int>(n/nx%ny),static_cast<int>(n/nx/ny)};
                for(int axis=0;axis<3;axis++)for(int step=-1;step<=1;step+=2){
                    int next[3]={at[0],at[1],at[2]};
                    next[axis]+=step;
                    if(next[axis]<0||next[axis]>=size[axis]) continue;
                    const size_t m=index(next[0],next[1],next[2]);
                    if(label[m]<0&&(distance[m]>0)==wet){label[m]=mark;stack.push_back(m);}
                }
            }
        };
        for(int k=0;k<nz;k++)for(int j=0;j<ny;j++)for(int i=0;i<nx;i++){
            if(i&&j&&k&&i<nx-1&&j<ny-1&&k<nz-1) continue;
            const size_t n=index(i,j,k);
            if(distance[n]<=0) throw std::runtime_error("The hull reaches the edge of the voxel domain");
            label[n]=open_water;
            stack.push_back(n);
        }
        spread(open_water,true,nullptr);

        // Water the flood cannot reach is sealed inside the thickened hull. Fill it and report it,
        // so a flooded compartment closed by the wall thickness shows up here.
        std::vector<Region> pockets;
        for(size_t n=0;n<voxels;n++){
            if(label[n]>=0||distance[n]<=0) continue;
            label[n]=pocket;
            stack.push_back(n);
            pockets.emplace_back().seed=n;
            spread(pocket,true,&pockets.back());
        }
        for(size_t n=0;n<voxels;n++) if(label[n]==pocket){distance[n]=-snap;label[n]=-1;}
        const auto volume=[&](const std::vector<Region> &regions){
            size_t nodes=0;
            for(const auto &region:regions) nodes+=region.nodes-region.sealed;
            return nodes*pitch*pitch*pitch;
        };
        const auto larger=[](const Region &a,const Region &b){return a.nodes>b.nodes;};

        // Keep the largest hull piece. Pieces that reach it through no voxel face become water.
        std::vector<Region> pieces;
        size_t largest=0;
        for(size_t n=0;n<voxels;n++){
            if(label[n]>=0) continue;
            label[n]=first_piece+static_cast<int>(pieces.size());
            stack.push_back(n);
            spread(label[n],false,&pieces.emplace_back());
            if(pieces.back().nodes>pieces[largest].nodes) largest=pieces.size()-1;
        }
        if(pieces.empty()) throw std::runtime_error("No hull volume at this spacing");
        const int kept=first_piece+static_cast<int>(largest);
        for(size_t n=0;n<voxels;n++) if(label[n]>=first_piece&&label[n]!=kept) distance[n]=snap;
        // A pocket inside a removed piece is water again. Count it there, and not as filled, so
        // that the totals below do not overlap.
        std::vector<Region> filled, reopened;
        for(const auto &region:pockets){
            if(label[region.seed]==kept) filled.push_back(region);
            else {
                pieces[label[region.seed]-first_piece].sealed+=region.nodes;
                reopened.push_back(region);
            }
        }
        std::sort(filled.begin(),filled.end(),larger);
        const auto pocketCount=[](size_t count){return std::to_string(count)+(count==1?" pocket, ":" pockets, ");};
        std::cerr<<"Sealed water filled: "<<pocketCount(filled.size())<<volume(filled)<<" m3\n";
        for(size_t n=0;n<filled.size()&&n<8;n++) describe("  pocket",filled[n]);
        const Region keptPiece=pieces[largest];
        pieces.erase(pieces.begin()+static_cast<std::ptrdiff_t>(largest));
        std::sort(pieces.begin(),pieces.end(),larger);
        describe("Hull",keptPiece);
        std::cerr<<"Detached pieces removed: "<<pieces.size()<<", "<<volume(pieces)<<" m3\n";
        for(size_t n=0;n<pieces.size()&&n<8;n++) describe("  piece",pieces[n]);
        if(!reopened.empty()){
            std::sort(reopened.begin(),reopened.end(),larger);
            std::cerr<<"Sealed water inside removed pieces, open again: "<<pocketCount(reopened.size())<<volume(reopened)<<" m3\n";
            for(size_t n=0;n<reopened.size()&&n<8;n++) describe("  pocket",reopened[n]);
        }

        vtkNew<vtkFlyingEdges3D> envelope;
        envelope->SetInputData(field);
        envelope->SetValue(0,0);
        envelope->ComputeNormalsOff();
        envelope->ComputeScalarsOff();
        vtkNew<vtkCleanPolyData> cleaned;
        cleaned->SetInputConnection(envelope->GetOutputPort());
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
