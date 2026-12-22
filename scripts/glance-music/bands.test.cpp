#undef NDEBUG
#include <cassert>
#include "bands.h"

static int kicks;
static void tone(Bands& bands, float hz, float volume, float seconds) {
    static double phase = 0;
    for (int i = 0; i < 44100 * seconds; ++i) {
        phase += 6.283185307 * hz / 44100;
        if (bands.push(volume * float(std::sin(phase))) && bands.kick == 1) ++kicks;
    }
}

int main() {
    // Each band answers to its own part of the range.
    const float hz[] = {60, 1000, 9000};
    for (int band = 0; band < 3; ++band) {
        Bands bands;
        tone(bands, hz[band], .4f, 1);
        for (int other = 0; other < 3; ++other)
            assert(other == band ? bands.level[other] > .9f : bands.level[other] < .7f);
    }
    // A low volume fills the range as well as a high one.
    Bands quiet;
    tone(quiet, 60, .06f, 1);
    assert(quiet.level[0] > .9f);
    // A quiet passage after a loud one stays quiet, and silence is silent.
    Bands song;
    tone(song, 60, .5f, 4);
    tone(song, 60, .08f, 4);
    assert(song.level[0] < .35f);
    tone(song, 60, 0, 2);
    assert(song.level[0] < .02f);
    // Eight separate thumps are eight kicks; a held note is one at most.
    Bands drum;
    kicks = 0;
    for (int i = 0; i < 8; ++i) { tone(drum, 60, .5f, .12f); tone(drum, 60, 0, .38f); }
    assert(kicks == 8);
    Bands held;
    kicks = 0;
    tone(held, 60, .5f, 3);
    assert(kicks <= 1);
}
