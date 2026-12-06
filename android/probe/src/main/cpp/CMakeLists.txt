# The probe's native part: a small library that starts Node (nodejs-mobile's libnode.so, prebuilt) with a script.
cmake_minimum_required(VERSION 3.22.1)
project(probe CXX)

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES IMPORTED_LOCATION ${NODE_MOBILE}/bin/${ANDROID_ABI}/libnode.so)

add_library(noderunner SHARED node-runner.cpp)
target_include_directories(noderunner PRIVATE ${NODE_MOBILE}/include/node)
target_link_libraries(noderunner node log)
