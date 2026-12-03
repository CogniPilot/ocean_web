// Read the subset emitted by the Rumoca FMI 3 source exporter.
const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
function unescapeXml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, value) =>
    value[0] === '#' ? String.fromCodePoint(value[1] === 'x' ? Number.parseInt(value.slice(2), 16) : Number(value.slice(1))) : entities[value]);
}
function attributes(text) {
  return Object.fromEntries([...text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, key, a, b]) =>
    [key, unescapeXml(a ?? b)]));
}

export function sourceDescription(xml) {
  const start = xml.match(/<fmiModelDescription\b([^>]*)>/);
  const coSimulation = xml.match(/<CoSimulation\b([^>]*)>/);
  const root = attributes(start?.[1] ?? '');
  const {modelIdentifier} = attributes(coSimulation?.[1] ?? '');
  const {modelName, instantiationToken: token} = root;
  if (root.generationTool !== 'Rumoca' || root.fmiVersion !== '3.0' ||
      !modelIdentifier || !modelName || !token) throw new Error('Expected a Rumoca FMI 3 Co-Simulation model');
  const body = xml.match(/<ModelVariables>([\s\S]*?)<\/ModelVariables>/)?.[1];
  if (!body) throw new Error('Missing FMI model variables');
  const rows = [...body.matchAll(/<(Float32|Float64|Int8|UInt8|Int16|UInt16|Int32|UInt32|Int64|UInt64|Boolean|String|Binary|Enumeration|Clock)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)]
    .map(([, kind, text, children = '']) => ({kind, ...attributes(text), children}));
  const starts = new Map(rows.map(row => [row.valueReference, row.start]));
  const variables = Object.fromEntries(rows.map(row => {
    if (!row.name || !/^\d+$/.test(row.valueReference ?? '')) throw new Error('Invalid FMI variable');
    const shape = [...row.children.matchAll(/<Dimension\b([^>]*?)\/>/g)].map(([, text]) => {
      const dimension = attributes(text);
      const size = Number(dimension.start ?? starts.get(dimension.valueReference));
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid FMI dimension for ' + row.name);
      return size;
    });
    return [row.name, [Number(row.valueReference), row.kind, shape]];
  }));
  return {modelName, modelIdentifier, token, variables};
}
