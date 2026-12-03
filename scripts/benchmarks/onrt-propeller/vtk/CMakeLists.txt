cmake_minimum_required(VERSION 3.22)
project(onrt_vtk LANGUAGES CXX)

add_executable(onrt-vtk read.cpp)
target_compile_features(onrt-vtk PRIVATE cxx_std_20)
if(DEFINED VTK_STANDALONE_ROOT)
  # Nix exposes the desktop shared libraries under unversioned names.
  target_include_directories(onrt-vtk PRIVATE "${VTK_STANDALONE_ROOT}/include/vtk")
  target_link_directories(onrt-vtk PRIVATE "${VTK_STANDALONE_ROOT}/lib")
  target_link_libraries(onrt-vtk PRIVATE vtkIOGeometry vtkFiltersCore vtkCommonExecutionModel
    vtkCommonDataModel vtkCommonCore vtksys)
else()
  find_package(VTK 9.3 REQUIRED COMPONENTS CommonDataModel FiltersCore IOGeometry)
  target_link_libraries(onrt-vtk PRIVATE VTK::CommonDataModel VTK::FiltersCore VTK::IOGeometry)
endif()
install(TARGETS onrt-vtk RUNTIME DESTINATION bin)
