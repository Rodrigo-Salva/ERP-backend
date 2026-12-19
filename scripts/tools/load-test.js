#!/usr/bin/env node
/**
 * Prueba de carga simple contra un endpoint de lectura (sin dependencias).
 *
 *   node scripts/tools/load-test.js --url http://localhost:3000/api/v1/health \
 *     [--token <JWT>] [--concurrency 20] [--requests 500]
 *
 * Mide latencia (p50/p95/p99), errores y requests/s. Úsala contra un entorno
 * de prueba: no escribe datos, pero sí consume el límite de peticiones.
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const url = args.url;
if (!url) {
  console.error('Falta --url');
  process.exit(1);
}
const concurrency = Number(args.concurrency ?? 20);
const total = Number(args.requests ?? 500);
const headers = args.token ? { authorization: `Bearer ${args.token}` } : {};

const latencies = [];
const statuses = new Map();
let issued = 0;

async function worker() {
  while (issued < total) {
    issued += 1;
    const start = performance.now();
    let status = 'error';
    try {
      const res = await fetch(url, { headers });
      await res.arrayBuffer();
      status = String(res.status);
    } catch {
      /* cuenta como error de red */
    }
    latencies.push(performance.now() - start);
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
  }
}

const started = performance.now();
Promise.all(Array.from({ length: concurrency }, worker)).then(() => {
  const seconds = (performance.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  const at = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))].toFixed(1);
  console.log(`Peticiones: ${latencies.length} en ${seconds.toFixed(1)} s (${(latencies.length / seconds).toFixed(0)}/s)`);
  console.log(`Latencia ms  p50=${at(0.5)}  p95=${at(0.95)}  p99=${at(0.99)}`);
  console.log('Respuestas:', Object.fromEntries(statuses));
  console.log('Nota: respuestas 429 indican el límite de peticiones, no un fallo del servidor.');
});
