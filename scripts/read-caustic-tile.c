/* Read one Modelica render result through the generated FMI interface. */
#include "model.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 4) return EXIT_FAILURE;
    const fmi3ValueReference reference = (fmi3ValueReference)strtoul(argv[2], NULL, 10);
    const size_t count = strtoul(argv[3], NULL, 10);
    if (!count || count > 1024 * 1024) return EXIT_FAILURE;
    double *pixels = malloc(count * sizeof(*pixels));
    unsigned char *bytes = malloc(count);
    fmi3Instance instance = fmi3InstantiateCoSimulation(
        "caustic_bake", argv[1], NULL, false, false, false, false, NULL, 0, NULL, NULL, NULL);
    int status = EXIT_FAILURE;
    if (!instance || !pixels || !bytes) goto done;
    if (fmi3EnterInitializationMode(instance, false, 0, 0, false, 0) > fmi3Warning ||
        fmi3ExitInitializationMode(instance) > fmi3Warning ||
        fmi3GetFloat64(instance, &reference, 1, pixels, count) > fmi3Warning) goto done;
    for (size_t i = 0; i < count; ++i) {
        if (!isfinite(pixels[i]) || pixels[i] < 0 || pixels[i] > 255 || floor(pixels[i]) != pixels[i]) goto done;
        bytes[i] = (unsigned char)pixels[i];
    }
    if (fwrite(bytes, 1, count, stdout) == count) status = EXIT_SUCCESS;
done:
    if (instance) fmi3FreeInstance(instance);
    free(bytes);
    free(pixels);
    return status;
}
