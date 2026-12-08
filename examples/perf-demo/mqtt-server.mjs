import http from 'node:http';
import net from 'node:net';

const httpPort = Number(process.argv[2] ?? 5215);
const mqttPort = Number(process.argv[3] ?? 5217);
const stats = {
  requests: 0,
  errors: 0,
  mqttConnections: 0,
  mqttMessages: 0,
  mqttBytes: 0,
};

function readVarint(buffer, offset) {
  let multiplier = 1;
  let value = 0;
  let index = offset;
  let digit = 0;
  do {
    if (index >= buffer.length) return null;
    digit = buffer[index];
    value += (digit & 0x7f) * multiplier;
    multiplier *= 128;
    index += 1;
    if (multiplier > 128 * 128 * 128) return null;
  } while ((digit & 0x80) !== 0);
  return { value, offset: index };
}

function encodeRemainingLength(length) {
  const bytes = [];
  let remaining = length;
  do {
    let digit = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) digit |= 0x80;
    bytes.push(digit);
  } while (remaining > 0);
  return Buffer.from(bytes);
}

function packet(header, body) {
  return Buffer.concat([Buffer.from([header]), encodeRemainingLength(body.length), body]);
}

const httpServer = http.createServer((req, res) => {
  stats.requests += 1;
  if (req.url === '/metrics') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      requests: stats.requests,
      errors: stats.errors,
      mqttConnections: stats.mqttConnections,
      mqttMessages: stats.mqttMessages,
      mqttBytes: stats.mqttBytes,
    }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, transport: 'mqtt' }));
});

const broker = net.createServer((socket) => {
  stats.mqttConnections += 1;
  let buffer = Buffer.alloc(0);
  socket.on('error', () => {
    stats.errors += 1;
  });
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const lengthInfo = readVarint(buffer, 1);
      if (!lengthInfo) return;
      const total = lengthInfo.offset + lengthInfo.value;
      if (buffer.length < total) return;
      const header = buffer[0];
      const type = (header >> 4) & 0x0f;
      const body = buffer.subarray(lengthInfo.offset, total);
      buffer = buffer.subarray(total);
      if (type === 1) {
        socket.write(packet(0x20, Buffer.from([0x00, 0x00])));
      } else if (type === 3) {
        const qos = (header >> 1) & 0x03;
        let offset = 2 + body.readUInt16BE(0);
        let packetId;
        if (qos > 0) {
          packetId = body.readUInt16BE(offset);
          offset += 2;
        }
        const payload = body.subarray(offset);
        stats.mqttMessages += 1;
        stats.mqttBytes += payload.length;
        if (qos === 1 && packetId !== undefined) {
          const ack = Buffer.alloc(2);
          ack.writeUInt16BE(packetId, 0);
          socket.write(packet(0x40, ack));
        }
      } else if (type === 12) {
        socket.write(Buffer.from([0xd0, 0x00]));
      } else if (type === 14) {
        socket.end();
        return;
      }
    }
  });
});

httpServer.listen(httpPort, '127.0.0.1');
broker.listen(mqttPort, '127.0.0.1', () => {
  console.log(`perf-demo MQTT broker listening on 127.0.0.1:${mqttPort} (metrics http://127.0.0.1:${httpPort}/metrics)`);
});

function stop() {
  broker.close();
  httpServer.close(() => process.exit(0));
}

process.on('SIGTERM', stop);
process.on('SIGINT', stop);
