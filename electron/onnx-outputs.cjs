// An ONNX model with other outputs: the same graph, answering with the named tensors (each float32) instead of its own
// outputs, and without the nodes and weights none of them needs (ONNX Runtime would run them all the same). So a network
// can be cut short: the native HTDemucs stops before its inverse STFT (infer.cjs), which the DirectML provider cannot
// run on every machine. Only the protobuf framing is read — ModelProto field 7 (graph); GraphProto fields 1 (node),
// 5 (initializer) and 12 (output); NodeProto 1, 2, 4 (inputs, outputs, op type); TensorProto 8 (name) — and every field
// kept is copied byte for byte. Part of Cadenza, AGPL-3.0-only (LICENSE, NOTICE.md).

const MODEL_GRAPH = 7;
const GRAPH_NODE = 1;
const GRAPH_INITIALIZER = 5;
const GRAPH_OUTPUT = 12;
const NODE_INPUT = 1;
const NODE_OUTPUT = 2;
const NODE_OP = 4;
const TENSOR_NAME = 8;
const FLOAT = 1;
/** ops whose subgraphs name tensors of the graph around them: not followed here */
const NESTED = new Set(['If', 'Loop', 'Scan']);

function varint(buf, pos) {
  let value = 0,
    shift = 0;
  for (;;) {
    if (pos >= buf.length) throw new Error('onnx: truncated varint');
    const byte = buf[pos++];
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, pos];
    shift += 7;
    if (shift > 63) throw new Error('onnx: bad varint');
  }
}
function encodeVarint(value) {
  const out = [];
  while (value >= 0x80) {
    out.push(value % 0x80 | 0x80);
    value = Math.floor(value / 0x80);
  }
  out.push(value);
  return Buffer.from(out);
}
/** The fields of one message: { field, start, end, body } (body: the payload of a length-delimited field). */
function fields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    let key;
    [key, pos] = varint(buf, pos);
    const field = Math.floor(key / 8),
      wire = key % 8;
    let body = null;
    if (wire === 0) [, pos] = varint(buf, pos);
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      let n;
      [n, pos] = varint(buf, pos);
      body = buf.subarray(pos, pos + n);
      pos += n;
    } else throw new Error(`onnx: wire type ${wire}`);
    if (pos > buf.length) throw new Error('onnx: truncated field');
    out.push({ field, start, end: pos, body });
  }
  return out;
}
const delimited = (field, body) => Buffer.concat([encodeVarint(field * 8 + 2), encodeVarint(body.length), body]);
const enumField = (field, value) => Buffer.concat([encodeVarint(field * 8), encodeVarint(value)]);
/** ValueInfoProto { name: 1, type: 2 { tensor_type: 1 { elem_type: 1 } } } of a float tensor of any shape. */
const floatOutput = (name) =>
  delimited(
    GRAPH_OUTPUT,
    Buffer.concat([delimited(1, Buffer.from(name, 'utf8')), delimited(2, delimited(1, enumField(1, FLOAT)))]),
  );

const text = (f) => f.body.toString('utf8');

/** The model `buf` (an ONNX ModelProto) answering with the float tensors `names`, in that order. */
function withOutputs(buf, names) {
  if (!names.length) throw new Error('onnx: no outputs asked for');
  const model = fields(buf),
    graphs = model.filter((f) => f.field === MODEL_GRAPH && f.body);
  if (graphs.length !== 1) throw new Error('onnx: no graph');
  const graph = graphs[0],
    parts = fields(graph.body);
  // (the nodes are in topological order: walked back from the outputs, each one kept if it makes a tensor needed)
  const needed = new Set(names),
    keep = new Set(),
    nodes = parts.filter((f) => f.field === GRAPH_NODE);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const own = fields(nodes[i].body);
    if (own.some((f) => f.field === NODE_OP && NESTED.has(text(f)))) throw new Error('onnx: nested graphs');
    if (!own.some((f) => f.field === NODE_OUTPUT && needed.has(text(f)))) continue;
    keep.add(nodes[i]);
    for (const f of own) if (f.field === NODE_INPUT && f.body.length) needed.add(text(f));
  }
  const produced = new Set();
  for (const node of keep) for (const f of fields(node.body)) if (f.field === NODE_OUTPUT) produced.add(text(f));
  const missing = names.filter((n) => !produced.has(n));
  if (missing.length) throw new Error(`onnx: no node makes ${missing.join(', ')}`);
  const kept = parts
    .filter((f) => {
      if (f.field === GRAPH_OUTPUT) return false;
      if (f.field === GRAPH_NODE) return keep.has(f);
      if (f.field === GRAPH_INITIALIZER) {
        const name = fields(f.body).find((g) => g.field === TENSOR_NAME);
        return !name || needed.has(text(name));
      }
      return true;
    })
    .map((f) => graph.body.subarray(f.start, f.end));
  const body = Buffer.concat([...kept, ...names.map(floatOutput)]);
  return Buffer.concat(model.map((f) => (f === graph ? delimited(MODEL_GRAPH, body) : buf.subarray(f.start, f.end))));
}

module.exports = { withOutputs };
