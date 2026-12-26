// SPDX-License-Identifier: GPL-3.0-or-later
// os_photo.h: a picture of the game handed to the app that hosts the runtime, which keeps it where the player's photos are (Android: the
// activity's savePhoto puts it into the phone's gallery). Desktop: no host app, nothing is kept.
#pragma once
#include <cstdint>

namespace nxrt::os::photo {

// RGBA8 rows, tightly packed; taken_ms: Unix time in milliseconds. Blocks until the app has written the file, so call it from a worker
// thread. False when it was not kept (the app has told the player why).
#if defined(__ANDROID__)
bool save(const uint8_t* rgba, uint32_t width, uint32_t height, int64_t taken_ms);
#else
inline bool save(const uint8_t*, uint32_t, uint32_t, int64_t) { return false; }
#endif

}  // namespace nxrt::os::photo
