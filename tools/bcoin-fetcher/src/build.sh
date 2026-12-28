#!/bin/sh
# 重建 shim 与假依赖库（需要 gcc；bin/libns_patched.so 由 prepare_lib.py 生成）
set -e
cd "$(dirname "$0")"
mkdir -p ../bin/libs
for n in libloQ.so lQbm.so libdQ.so lQbc.so; do
  gcc -shared -fPIC -Wl,-soname,$n -o ../bin/libs/$n empty.c
done
python3 prepare_lib.py libns.so ../bin/libns_patched.so
gcc -O2 -g -rdynamic -I. shim.c -o ../bin/shim -ldl
echo built
