// Loopback of the default output: whatever this PC is playing. It only ever opens a render
// endpoint, so no microphone is involved. Prints band levels; no sound leaves this process.
#define NOMINMAX
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <cstdio>
#include <cwchar>
#include "bands.h"

using Microsoft::WRL::ComPtr;

#define CHECK(expr) do { HRESULT hr_ = (expr); if (FAILED(hr_)) return hr_; } while (false)

static bool print(const Bands& bands) {
    return std::printf(R"({"type":"levels","low":%.4f,"mid":%.4f,"high":%.4f,"beat":%.4f})" "\n",
                       bands.level[0], bands.level[1], bands.level[2], bands.kick) >= 0 &&
           std::fflush(stdout) == 0;
}

// Runs until the default output changes or goes away. S_FALSE: nobody is reading any more.
static HRESULT capture(IMMDeviceEnumerator* devices) {
    ComPtr<IMMDevice> device;
    CHECK(devices->GetDefaultAudioEndpoint(eRender, eMultimedia, &device));
    LPWSTR id = nullptr;
    CHECK(device->GetId(&id));
    struct Free { LPWSTR text; ~Free() { CoTaskMemFree(text); } } owned{id};
    ComPtr<IAudioClient> client;
    CHECK(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client));
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 2, 44100, 176400, 4, 16, 0};
    CHECK(client->Initialize(AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
            AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        2000000, 0, &format, nullptr));
    ComPtr<IAudioCaptureClient> stream;
    CHECK(client->GetService(IID_PPV_ARGS(&stream)));
    CHECK(client->Start());
    Bands bands;
    for (int looks = 1;; ++looks) {
        Sleep(10);
        if (looks % 200 == 0) {
            ComPtr<IMMDevice> now;
            CHECK(devices->GetDefaultAudioEndpoint(eRender, eMultimedia, &now));
            LPWSTR other = nullptr;
            CHECK(now->GetId(&other));
            const bool moved = std::wcscmp(id, other) != 0;
            CoTaskMemFree(other);
            if (moved) return S_OK;
        }
        UINT32 frames = 0;
        CHECK(stream->GetNextPacketSize(&frames));
        while (frames) {
            BYTE* data = nullptr;
            DWORD flags = 0;
            CHECK(stream->GetBuffer(&data, &frames, &flags, nullptr, nullptr));
            const auto* pcm = reinterpret_cast<const short*>(data);
            for (UINT32 i = 0; i < frames; ++i) {
                const float sample = (flags & AUDCLNT_BUFFERFLAGS_SILENT) ? 0.f :
                    (pcm[i * 2] + pcm[i * 2 + 1]) / 65536.f;
                if (bands.push(sample) && !print(bands)) return S_FALSE;
            }
            CHECK(stream->ReleaseBuffer(frames));
            CHECK(stream->GetNextPacketSize(&frames));
        }
    }
}

int main() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
    ComPtr<IMMDeviceEnumerator> devices;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                IID_PPV_ARGS(&devices)))) return 1;
    HRESULT said = S_OK;
    for (;;) {
        const HRESULT status = capture(devices.Get());
        if (status == S_FALSE) return 0;
        if (FAILED(status) && status != said)
            std::fprintf(stderr, "No output to listen to (%08lx); still trying\n", status);
        said = status;
        Sleep(1000);
    }
}
