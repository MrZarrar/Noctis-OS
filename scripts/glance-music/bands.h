#pragma once
#include <algorithm>
#include <cmath>

// Butterworth crossover at 180 Hz and 4 kHz for 44.1 kHz sound.
struct Filter {
    float b0, b1, b2, a1, a2, x1{}, x2{}, y1{}, y2{};
    Filter(float hz, bool high) {
        const float omega = 6.2831853f * hz / 44100;
        const float alpha = std::sin(omega) * .70710678f;
        const float c = std::cos(omega);
        b0 = b2 = (1 + (high ? c : -c)) / (2 * (1 + alpha));
        b1 = (high ? -2 : 2) * b0;
        a1 = -2 * c / (1 + alpha);
        a2 = (1 - alpha) / (1 + alpha);
    }
    float process(float x) {
        const float y = b0*x + b1*x1 + b2*x2 - a1*y1 - a2*y2;
        x2=x1; x1=x; y2=y1; y1=y;
        return y;
    }
};

struct Bands {
    Filter low{180,false}, body{180,true}, mid{4000,false}, high{4000,true};
    float level[3]{}, kick{}, sum[3]{}, previous{}, average{};
    // The loudest each band has been lately, so a low volume still fills the range. The floor
    // keeps hiss from being turned up, and the slow fall keeps a quiet passage quiet.
    float peak[3]{.03f, .02f, .006f};
    int frames{}, hold{};
    bool push(float x) {
        float samples[] = {low.process(x), mid.process(body.process(x)), high.process(x)};
        for (int i=0; i<3; ++i) sum[i] += samples[i]*samples[i];
        if (++frames < 1470) return false;
        // A band far below the loudest one is mostly its leakage, so it cannot fill the range either.
        const float floor[] = {.03f, .02f, .006f}, share[] = {.35f, .25f, .12f};
        const float loudest = *std::max_element(peak, peak+3);
        for (int i=0; i<3; ++i) {
            const float rms = std::sqrt(sum[i]/frames);
            peak[i] = std::max({rms, floor[i], loudest*share[i], peak[i]*.9985f});
            const float value = rms/peak[i];
            level[i] += (value > level[i] ? .78f : .22f) * (value-level[i]);
            sum[i] = 0;
        }
        frames=0;
        kick *= .72f;
        if (hold>0) --hold;
        if (!hold && level[0] > average*1.28f + .055f && level[0] > previous + .07f) {
            kick = 1;
            hold = 6;
        }
        previous=level[0];
        average += .09f * (previous-average);
        return true;
    }
};
