import http from 'node:http';
import http2 from 'node:http2';

const httpPort = Number(process.argv[2] ?? 5216);
const grpcPort = Number(process.argv[3] ?? 5218);
const stats = {
  requests: 0,
  errors: 0,
  grpcCalls: 0,
  grpcMessages: 0,
  grpcBytes: 0,
};

function readVarint(buffer, offset) {
  let result = 0n;
  let shift = 0n;
  let index = offset;
  for (;;) {
    if (index >= buffer.length) throw new Error('varint truncated');
    const byte = buffer[index];
    index += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, offset: index };
    shift += 7n;
    if (shift > 63n) throw new Error('varint too long');
  }
}

function writeVarint(value) {
  const bytes = [];
  let remaining = BigInt.asUintN(64, BigInt(value));
  do {
    let digit = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining > 0n) digit |= 0x80;
    bytes.push(digit);
  } while (remaining > 0n);
  return Buffer.from(bytes);
}

function tag(field, wire) {
  return writeVarint(BigInt(field) * 8n + BigInt(wire));
}

function stringField(field, value) {
  const body = Buffer.from(value, 'utf8');
  return Buffer.concat([tag(field, 2), writeVarint(body.length), body]);
}

function intField(field, value) {
  return Buffer.concat([tag(field, 0), writeVarint(value)]);
}

function decodeRequest(buffer) {
  let offset = 0;
  let name = '';
  let count = 0;
  while (offset < buffer.length) {
    const parsed = readVarint(buffer, offset);
    const tagValue = Number(parsed.value);
    offset = parsed.offset;
    const field = Math.floor(tagValue / 8);
    const wire = tagValue & 7;
    if (field === 1 && wire === 2) {
      const lengthInfo = readVarint(buffer, offset);
      offset = lengthInfo.offset;
      name = buffer.subarray(offset, offset + Number(lengthInfo.value)).toString('utf8');
      offset += Number(lengthInfo.value);
    } else if (field === 2 && wire === 0) {
      const parsedCount = readVarint(buffer, offset);
      count = Number(parsedCount.value);
      offset = parsedCount.offset;
    } else if (wire === 0) {
      offset = readVarint(buffer, offset).offset;
    } else if (wire === 2) {
      const lengthInfo = readVarint(buffer, offset);
      offset = lengthInfo.offset + Number(lengthInfo.value);
    } else if (wire === 1) {
      offset += 8;
    } else if (wire === 5) {
      offset += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
  return { name, count };
}

function encodeReply(request) {
  const body = Buffer.concat([
    stringField(1, `hello ${request.name || 'anonymous'}`),
    intField(2, request.count + 1),
    stringField(3, 'grpc'),
    stringField(3, 'eyeguard'),
  ]);
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

const httpServer = http.createServer((req, res) => {
  stats.requests += 1;
  if (req.url === '/metrics') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      requests: stats.requests,
      errors: stats.errors,
      grpcCalls: stats.grpcCalls,
      grpcMessages: stats.grpcMessages,
      grpcBytes: stats.grpcBytes,
    }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, transport: 'grpc' }));
});

const grpcServer = http2.createServer();

grpcServer.on('stream', (stream, headers) => {
  const pathName = headers[':path'] ?? '';
  const chunks = [];
  stream.on('data', (chunk) => chunks.push(chunk));
  stream.on('error', () => {
    stats.errors += 1;
  });
  stream.on('end', () => {
    let responded = false;
    try {
      const frame = Buffer.concat(chunks);
      if (frame.length < 5) throw new Error('missing gRPC frame header');
      const length = frame.readUInt32BE(1);
      const payload = frame.subarray(5, 5 + length);
      const request = decodeRequest(payload);
      stats.grpcCalls += 1;
      stream.respond({
        ':status': 200,
        'content-type': 'application/grpc',
        'grpc-encoding': 'identity',
      }, { waitForTrailers: true });
      responded = true;
      stream.on('wantTrailers', () => {
        stream.sendTrailers({ 'grpc-status': '0' });
      });
      const reply = encodeReply(request);
      stream.write(reply);
      stats.grpcMessages += 1;
      stats.grpcBytes += reply.length;
      if (pathName.endsWith('/StreamHello')) {
        const second = encodeReply({ name: `${request.name}-again`, count: request.count });
        stream.write(second);
        stats.grpcMessages += 1;
        stats.grpcBytes += second.length;
      }
      stream.end();
    } catch (error) {
      stats.errors += 1;
      process.stderr.write(`grpc-server decode error: ${error.message ?? error}\n`);
      if (!responded) {
        stream.respond({
          ':status': 200,
          'content-type': 'application/grpc',
        }, { waitForTrailers: true });
        stream.on('wantTrailers', () => {
          stream.sendTrailers({
            'grpc-status': '13',
            'grpc-message': encodeURIComponent(String(error.message ?? error)),
          });
        });
      }
      stream.end();
    }
  });
});

httpServer.listen(httpPort, '127.0.0.1');
grpcServer.listen(grpcPort, '127.0.0.1', () => {
  console.log(`perf-demo gRPC server listening on 127.0.0.1:${grpcPort} (metrics http://127.0.0.1:${httpPort}/metrics)`);
});

function stop() {
  grpcServer.close();
  httpServer.close(() => process.exit(0));
}

process.on('SIGTERM', stop);
process.on('SIGINT', stop);
