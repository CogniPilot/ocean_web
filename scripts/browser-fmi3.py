"""Build a browser module from a Rumoca FMI 3 source FMU's unpacked directory."""
import json
import math
from pathlib import Path
import subprocess
import sys
from xml.etree import ElementTree as ET

source, destination = map(Path, sys.argv[1:3])
microduck = sys.argv[3:] == ['--microduck']
xml = ET.parse(source / 'modelDescription.xml').getroot()
co_simulation = xml.find('CoSimulation')
if (xml.get('generationTool') != 'Rumoca' or xml.get('fmiVersion') != '3.0'
        or co_simulation is None or not co_simulation.get('modelIdentifier')):
    raise ValueError('Expected a Rumoca FMI 3 Co-Simulation model')
destination.mkdir(parents=True, exist_ok=True)
name = xml.attrib['modelName']
headers = Path('.deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers')
c = source / 'sources'
# Binaryen's -O2 pass expands the spectral FMU's large array initialization.
if name in ('OnrtWake', 'WakeSpectrum', 'SwimmerWake', 'Wreck_SurveySLAM', 'Wreck_PiccardPositionHold'):
    optimization = '-O1'
elif name in ('HarborTraffic', 'HerringGull'):
    optimization = '-O3'
else:
    optimization = '-O2'
# The spectral event solves several 64×64 tensors in nested C calls.
# Use the same stack budget as the integrated World for this model.
stack_size = 8388608 if name in ('WakeSpectrum','OnrtWake') else 4194304
exports = '_create_instance,_initialize,_set_real,_set_reals,_read_real,_read_integer,_advance,_buffer,_reference_buffer,_read_batch'
runtime = 'ccall,HEAPF64'
flags = []
if microduck:
    exports += ',_set_boolean,_read_boolean,_free_current_instance'
    runtime += ',HEAPU32'
    flags.append('-sALLOW_MEMORY_GROWTH=1')
subprocess.run(['emcc',optimization, '-I'+str(headers), '-I'+str(c),
                *map(str, sorted(c.glob('*.c'))), 'scripts/browser-fmi3.c',
                f'-sSTACK_SIZE={stack_size}','-sMODULARIZE=1','-sEXPORT_ES6=1','-sENVIRONMENT=web,worker,node',
                *flags, '-sEXPORTED_FUNCTIONS='+exports, '-sEXPORTED_RUNTIME_METHODS='+runtime,
                '-o', str(destination / (name+'.mjs'))],check=True)
entries = xml.find('ModelVariables')
starts = {v.attrib['valueReference']: v.get('start') for v in entries}
def dimensions(variable):
    return [int(d.get('start') or starts[d.attrib['valueReference']]) for d in variable.findall('Dimension')]
variables = {v.attrib['name']: [int(v.attrib['valueReference']), v.tag,
              dimensions(v) if microduck else math.prod(dimensions(v))] for v in entries}
(destination / (name+'.json')).write_text(json.dumps(dict(profile='fmi3-co-simulation',token=xml.attrib['instantiationToken'],variables=variables)))
