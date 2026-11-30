#pragma once

#include <algorithm>
#include <vector>

class LaunchShape {
    unsigned batchSize = 0;
    unsigned selected = 1;

public:
    template<class Measure>
    unsigned select(unsigned lanes, unsigned maxWidth, unsigned multiprocessors,
                    bool allowsPartialBlocks, Measure measure) {
        if (lanes == batchSize) return selected;
        struct Trial { unsigned width; float ms = 0; };
        std::vector<Trial> trials{{1}};
        for (unsigned width = 2; width <= maxWidth; width *= 2) {
            // Older modules require exact coverage. Leave enough blocks
            // to distribute even a short batch over the device.
            if ((allowsPartialBlocks || lanes % width == 0) && (lanes - 1) / width + 1 >= multiprocessors / 2)
                trials.push_back({width});
        }
        if (trials.size() > 1) {
            const auto faster = [](const Trial &a, const Trial &b) { return a.ms < b.ms; };
            for (auto &trial : trials) trial.ms = measure(trial.width);
            std::partial_sort(trials.begin(), trials.begin() + 2, trials.end(), faster);
            for (int i = 1; i >= 0; --i) trials[i].ms += measure(trials[i].width);
            if (faster(trials[1], trials[0])) std::swap(trials[0], trials[1]);
        }
        batchSize = lanes;
        return selected = trials.front().width;
    }
};
