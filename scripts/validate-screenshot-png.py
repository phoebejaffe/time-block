#!/usr/bin/env python3
"""Return success when a simulator PNG has meaningful central-screen content.

The App Store capture script uses this as a guard against the simulator's
occasional black/blank surface captures. It intentionally uses only Python's
standard library because capture hosts are often minimal CI machines.
"""

from __future__ import annotations

import math
import struct
import sys
import zlib
from collections import Counter

MIN_STDDEV = 5.0
MIN_UNIQUE_COLORS = 8


def fail(message: str) -> int:
    print(message, file=sys.stderr)
    return 1


def analyze(path: str) -> tuple[float, int]:
    data = open(path, "rb").read()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("not a PNG")

    pos = 8
    width = height = None
    bit_depth = color_type = interlace = None
    idat: list[bytes] = []
    while pos + 8 <= len(data):
        length, chunk_type = struct.unpack(">I4s", data[pos : pos + 8])
        pos += 8
        chunk = data[pos : pos + length]
        pos += length + 4
        if chunk_type == b"IHDR":
            width, height, bit_depth, color_type, _compression, _filter, interlace = struct.unpack(
                ">IIBBBBB", chunk
            )
        elif chunk_type == b"IDAT":
            idat.append(chunk)
        elif chunk_type == b"IEND":
            break

    if width is None or height is None or not idat:
        raise ValueError("missing PNG image data")
    if bit_depth != 8 or color_type != 6 or interlace != 0:
        raise ValueError(
            f"unsupported PNG format (bit depth {bit_depth}, color type {color_type}, interlace {interlace})"
        )

    bytes_per_pixel = 4
    stride = width * bytes_per_pixel
    raw = zlib.decompress(b"".join(idat))
    expected = (stride + 1) * height
    if len(raw) < expected:
        raise ValueError("truncated PNG image data")

    # Ignore the status bar/home indicator and sample the central app surface.
    # Sparse sampling keeps this fast enough while still catching blank/black
    # surfaces and the tiny boot spinner, which has very little luminance spread.
    x_start = int(width * 0.05)
    x_end = int(width * 0.95)
    y_start = int(height * 0.18)
    y_end = int(height * 0.88)
    x_step = 13
    y_step = 13

    luminance: list[int] = []
    colors: Counter[tuple[int, int, int]] = Counter()
    previous = bytearray(stride)
    offset = 0

    for y in range(height):
        filter_type = raw[offset]
        offset += 1
        scanline = raw[offset : offset + stride]
        offset += stride
        reconstructed = bytearray(stride)

        if filter_type == 0:
            reconstructed[:] = scanline
        else:
            for index, value in enumerate(scanline):
                left = reconstructed[index - bytes_per_pixel] if index >= bytes_per_pixel else 0
                up = previous[index]
                upper_left = previous[index - bytes_per_pixel] if index >= bytes_per_pixel else 0
                if filter_type == 1:
                    predictor = left
                elif filter_type == 2:
                    predictor = up
                elif filter_type == 3:
                    predictor = (left + up) // 2
                elif filter_type == 4:
                    estimate = left + up - upper_left
                    left_distance = abs(estimate - left)
                    up_distance = abs(estimate - up)
                    upper_left_distance = abs(estimate - upper_left)
                    if left_distance <= up_distance and left_distance <= upper_left_distance:
                        predictor = left
                    elif up_distance <= upper_left_distance:
                        predictor = up
                    else:
                        predictor = upper_left
                else:
                    raise ValueError(f"unsupported PNG filter {filter_type}")
                reconstructed[index] = (value + predictor) & 0xFF

        if y_start <= y < y_end and (y - y_start) % y_step == 0:
            for x in range(x_start, x_end, x_step):
                pixel = x * bytes_per_pixel
                red, green, blue = reconstructed[pixel : pixel + 3]
                luminance.append((299 * red + 587 * green + 114 * blue) // 1000)
                colors[(red, green, blue)] += 1

        previous = reconstructed

    if not luminance:
        raise ValueError("no pixels sampled")
    mean = sum(luminance) / len(luminance)
    variance = sum((value - mean) ** 2 for value in luminance) / len(luminance)
    return math.sqrt(variance), len(colors)


def main() -> int:
    if len(sys.argv) != 2:
        return fail(f"usage: {sys.argv[0]} SCREENSHOT.png")
    try:
        stddev, unique_colors = analyze(sys.argv[1])
    except (OSError, ValueError, zlib.error, struct.error) as error:
        return fail(f"invalid screenshot PNG: {error}")

    print(f"stddev={stddev:.2f} unique-colors={unique_colors}")
    if stddev < MIN_STDDEV or unique_colors < MIN_UNIQUE_COLORS:
        return fail(
            f"screenshot appears blank or still loading (stddev {stddev:.2f}, unique colors {unique_colors})"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
