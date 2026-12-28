#!/usr/bin/env python3
"""把 Android arm64 的 libns.so 处理成能在 glibc 下被 shim dlopen 的版本。

1. DT_NEEDED 里的 bionic 库名换成等长占位名（liblog.so -> libloQ.so 等），
   运行时由 bin/libs/ 里的空壳 .so 满足；真正的符号从 glibc 里解析。
2. .gnu.version 全部置 1，抹掉 bionic 的符号版本约束（否则 glibc 找不到 LIBC 版本符号）。
"""
import struct
import sys

from elftools.elf.elffile import ELFFile

src, dst = sys.argv[1], sys.argv[2]
b = open(src, "rb").read()
for k, v in {b"liblog.so": b"libloQ.so", b"libm.so": b"lQbm.so",
             b"libdl.so": b"libdQ.so", b"libc.so": b"lQbc.so"}.items():
    assert len(k) == len(v)
    b = b.replace(k, v)
e = ELFFile(open(src, "rb"))
off = size = None
for s in e.iter_sections():
    if s.name == ".gnu.version":
        off, size = s["sh_offset"], s["sh_size"]
        break
if off is not None:
    ba = bytearray(b)
    for i in range(size // 2):
        ba[off + 2 * i:off + 2 * i + 2] = struct.pack("<H", 1)
    b = bytes(ba)
open(dst, "wb").write(b)
print("wrote", dst)
