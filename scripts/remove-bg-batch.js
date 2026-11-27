/**
 * Migración local, de una sola vez: quita el fondo, pasa a WebP y actualiza la URL.
 * No borra las imágenes originales del bucket.
 *
 * Desde backendcalzaoro:
 *   node scripts/remove-bg-batch.js --limit=3
 *   node scripts/remove-bg-batch.js
 *
 * sharp y @imgly/background-removal-node se instalan solo en esta máquina.
 * No van en package.json: en Vercel onnxruntime-node rompe el deploy.
 *   npm install --no-save sharp@0.32.6 @imgly/background-removal-node@1.4.5
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const axios = require('axios');
const mongoose = require('mongoose');
const sharp = require('sharp');
const { removeBackground } = require('@imgly/background-removal-node');
const connectDB = require('../src/config/db');
const Producto = require('../src/models/Producto');
const { uploadFile } = require('../src/services/s3Service');

const LOG_PATH = path.join(__dirname, 'processed.json');
const MAX_LADO = 1200;

function leerLimite() {
  const conIgual = process.argv.find((arg) => arg.startsWith('--limit='));
  if (conIgual) return Number(conIgual.slice('--limit='.length));
  const indice = process.argv.indexOf('--limit');
  if (indice !== -1) return Number(process.argv[indice + 1]);
  return null;
}

function leerProcesados() {
  try {
    const data = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8'));
    return new Set(Array.isArray(data.procesados) ? data.procesados.map(String) : []);
  } catch {
    return new Set();
  }
}

function guardarProcesado(id, procesados) {
  procesados.add(String(id));
  fs.writeFileSync(LOG_PATH, JSON.stringify({ procesados: [...procesados] }, null, 2));
}

function esWebp(url) {
  if (!url) return false;
  const limpia = String(url).split('?')[0].split('#')[0];
  return limpia.toLowerCase().endsWith('.webp');
}

function nombreArchivo(producto) {
  const base = (producto.referencia || producto.nombre || 'producto')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'producto';
  return `${base}.webp`;
}

function rutaModelos() {
  const dist = path.join(__dirname, '..', 'node_modules', '@imgly', 'background-removal-node', 'dist');
  const href = pathToFileURL(dist).href;
  return href.endsWith('/') ? href : `${href}/`;
}

async function blobABuffer(blob) {
  if (Buffer.isBuffer(blob)) return blob;
  if (blob instanceof Uint8Array) return Buffer.from(blob);
  if (blob && typeof blob.arrayBuffer === 'function') return Buffer.from(await blob.arrayBuffer());
  throw new Error('El recorte de fondo no devolvió una imagen usable');
}

async function procesarImagen(producto) {
  const descarga = await axios.get(producto.imagen, {
    responseType: 'arraybuffer',
    timeout: 60000,
    maxContentLength: 30 * 1024 * 1024,
  });

  const original = Buffer.from(descarga.data);
  const pngEntrada = await sharp(original, { failOn: 'none' }).rotate().png().toBuffer();
  const sinFondo = await removeBackground(new Blob([pngEntrada], { type: 'image/png' }), {
    publicPath: rutaModelos(),
    model: 'medium',
    output: { format: 'image/png', type: 'foreground' },
  });
  const png = await blobABuffer(sinFondo);

  const webp = await sharp(png, { failOn: 'none' })
    .rotate()
    .resize({ width: MAX_LADO, height: MAX_LADO, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82, alphaQuality: 100 })
    .toBuffer();

  const subida = await uploadFile({
    buffer: webp,
    originalname: nombreArchivo(producto),
    mimetype: 'image/webp',
  });
  if (!subida.Location) throw new Error('S3 no devolvió la URL de la imagen nueva');

  await Producto.updateOne({ _id: producto._id }, { $set: { imagen: subida.Location } });
  return subida.Location;
}

async function main() {
  const limite = leerLimite();
  if (limite !== null && (!Number.isInteger(limite) || limite < 1)) {
    console.error('El parámetro --limit debe ser un entero mayor que 0. Ejemplo: --limit=3');
    process.exit(1);
  }
  if (!process.env.MONGO_URI || !process.env.AWS_S3_BUCKET) {
    console.error('Faltan MONGO_URI o AWS_S3_BUCKET en el .env del backend.');
    process.exit(1);
  }

  await connectDB();
  const procesados = leerProcesados();
  const productos = await Producto.find({ imagen: { $nin: [null, ''] } })
    .select('nombre referencia imagen')
    .sort({ _id: 1 })
    .lean();

  const pendientes = productos.filter((producto) => !esWebp(producto.imagen) && !procesados.has(String(producto._id)));
  const lote = limite ? pendientes.slice(0, limite) : pendientes;

  console.log(`Productos con imagen: ${productos.length}. Pendientes: ${pendientes.length}. Esta ejecución: ${lote.length}.`);
  if (limite) console.log(`Modo prueba: solo los primeros ${lote.length}.`);
  if (!lote.length) {
    console.log('No hay productos por procesar.');
    await mongoose.disconnect();
    return;
  }

  let ok = 0;
  let fallos = 0;
  for (let i = 0; i < lote.length; i += 1) {
    const producto = lote[i];
    const marca = `[${i + 1}/${lote.length}]`;
    const etiqueta = `${producto.nombre} Ref ${producto.referencia}`;
    try {
      await procesarImagen(producto);
      guardarProcesado(producto._id, procesados);
      ok += 1;
      console.log(`${marca} Procesado: ${etiqueta} (OK)`);
    } catch (error) {
      fallos += 1;
      console.error(`${marca} Error: ${etiqueta} — ${error.message}`);
    }
  }

  console.log(`Listo. Correctos: ${ok}. Con error: ${fallos}. Registro: ${LOG_PATH}`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
