const Producto = require('../models/Producto');
const mongoose = require('mongoose');
const multer = require('multer');
const storage = multer.memoryStorage();
const upload = multer({ storage });
const { uploadFile } = require('../services/s3Service');

function textoFlexible(valor) {
  const mapa = { a: '[aáàäâ]', e: '[eéèëê]', i: '[iíìïî]', o: '[oóòöô]', u: '[uúùüû]', n: '[nñ]' };
  const limpio = String(valor || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patron = limpio.replace(/[aeiounáéíóúüñ]/gi, (ch) => {
    const base = ch.toLowerCase().normalize('NFD')[0];
    return mapa[base] || ch;
  });
  return new RegExp(patron, 'i');
}

// Listar productos. Sin ?page la tienda recibe el arreglo completo.
// Con ?page el admin recibe una página ya filtrada.
exports.obtenerProductos = async (req, res) => {
  try {
    const { page, limit, q, categoria, estado, oferta } = req.query;
    const filtro = {};

    if (q && String(q).trim()) {
      const rx = textoFlexible(q);
      filtro.$or = [{ nombre: rx }, { referencia: rx }, { descripcion: rx }];
    }
    if (categoria && mongoose.Types.ObjectId.isValid(categoria)) {
      filtro.categoria = categoria;
    }
    if (estado === 'activos') filtro.activa = true;
    if (estado === 'inactivos') filtro.activa = false;
    if (oferta === 'oferta') filtro.esOferta = true;
    if (oferta === 'sin') filtro.esOferta = false;

    const consulta = Producto.find(filtro).populate('categoria').sort({ createdAt: -1 });

    if (page === undefined) {
      const productos = await consulta;
      return res.json(productos);
    }

    const pagina = Math.max(1, parseInt(page, 10) || 1);
    const porPagina = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
    const [total, productos, totalGlobal, activos, enOferta] = await Promise.all([
      Producto.countDocuments(filtro),
      consulta.skip((pagina - 1) * porPagina).limit(porPagina),
      Producto.countDocuments(),
      Producto.countDocuments({ activa: true }),
      Producto.countDocuments({ esOferta: true }),
    ]);

    res.json({
      productos,
      total,
      page: pagina,
      limit: porPagina,
      pages: Math.max(1, Math.ceil(total / porPagina) || 1),
      resumen: { total: totalGlobal, activos, oferta: enOferta },
    });
  } catch (e) {
    console.error('Error al listar productos:', e);
    res.status(500).json({ error: 'Error al listar productos' });
  }
};

// Crear producto
exports.crearProducto = [
  upload.single('imagen'),
  async (req, res) => {
    try {
      console.log('Body recibido:', req.body);
      console.log('File recibido:', req.file);
      let imageUrl = '';
      if (req.file) {
        const result = await uploadFile(req.file);
        console.log('Resultado de uploadFile:', result);
        imageUrl = result.Location;
      }
      let variantes = req.body.variantes;
      if (typeof variantes === 'string') {
        try {
          variantes = JSON.parse(variantes);
        } catch (e) {
          variantes = [];
        }
      }
      const prod = new Producto({
        ...req.body,
        variantes,
        imagen: imageUrl
      });
      console.log('Producto a guardar:', prod);
      await prod.save();
      res.status(201).json(prod);
    } catch (e) {
      console.error('Error al crear producto:', e);
      res.status(400).json({ error: 'Error al crear producto', detalle: e.message });
    }
  }
];

// Obtener producto por ID
exports.obtenerProducto = async (req, res) => {
  try {
    const prod = await Producto.findById(req.params.id).populate('categoria');
    if (!prod) return res.status(404).json({ error: 'No encontrado' });
    res.json(prod);
  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
};

// Actualizar producto
// Actualizar producto
exports.actualizarProducto = [
  upload.single('imagen'),
  async (req, res) => {
    try {
      console.log('Body recibido en actualizar:', req.body);
      console.log('File recibido en actualizar:', req.file);
      
      let imageUrl = req.body.imagen; // Mantener imagen actual si no se sube nueva
      if (req.file) {
        const result = await uploadFile(req.file);
        console.log('Resultado de uploadFile en actualizar:', result);
        imageUrl = result.Location;
      }
      
      let variantes = req.body.variantes;
      if (typeof variantes === 'string') {
        try {
          variantes = JSON.parse(variantes);
        } catch (e) {
          variantes = [];
        }
      }
      
      const updateData = {
        ...req.body,
        variantes,
        imagen: imageUrl
      };
      
      console.log('Datos a actualizar:', updateData);
      
      const prod = await Producto.findByIdAndUpdate(
        req.params.id, 
        updateData, 
        { new: true }
      ).populate('categoria');
      
      if (!prod) return res.status(404).json({ error: 'No encontrado' });
      
      console.log('Producto actualizado:', prod);
      res.json(prod);
    } catch (e) {
      console.error('Error al actualizar producto:', e);
      res.status(400).json({ error: 'Error al actualizar producto', detalle: e.message });
    }
  }
];

// Eliminar producto
exports.eliminarProducto = async (req, res) => {
  const prod = await Producto.findByIdAndDelete(req.params.id);
  if (!prod) return res.status(404).json({ error: 'No encontrado' });
  res.json({ mensaje: 'Eliminado' });
};

// Desactivar/activar producto
exports.cambiarEstadoProducto = async (req, res) => {
  const { id } = req.params;
  const { activa } = req.body;
  const prod = await Producto.findByIdAndUpdate(id, { activa }, { new: true });
  if (!prod) return res.status(404).json({ error: 'No encontrado' });
  res.json(prod);
};

// Sumar stock a una variante
exports.sumarStock = async (req, res) => {
  const { id } = req.params; // producto
  const { color, talla, cantidad } = req.body;
  const prod = await Producto.findById(id);
  if (!prod) return res.status(404).json({ error: 'No encontrado' });

  const variante = prod.variantes.find(v => v.color === color && v.talla === talla);
  if (!variante) return res.status(404).json({ error: 'Variante no encontrada' });

  variante.stock += cantidad;
  await prod.save();
  res.json(prod);
};