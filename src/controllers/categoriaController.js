const Categoria = require('../models/Categoria');

// Crear categoría
exports.crearCategoria = async (req, res) => {
  try {
    const cat = new Categoria(req.body);
    await cat.save();
    res.status(201).json(cat);
  } catch (e) {
    res.status(400).json({ error: 'Error al crear categoría' });
  }
};

// Listar categorías. Sin ?page devuelve el arreglo completo.
// Con ?page devuelve una página, cada una con su ruta ya armada.
exports.obtenerCategorias = async (req, res) => {
  const categorias = await Categoria.find();
  if (req.query.page === undefined) {
    return res.json(categorias);
  }

  const mapa = Object.fromEntries(categorias.map(cat => [String(cat._id), cat]));
  const rutaDe = (cat) => {
    const nombres = [];
    const vistos = new Set();
    let actual = cat;
    while (actual && !vistos.has(String(actual._id))) {
      vistos.add(String(actual._id));
      nombres.unshift(actual.nombre);
      actual = actual.padre ? mapa[String(actual.padre)] : null;
    }
    return nombres;
  };

  const conRuta = categorias
    .map(cat => ({ ...cat.toObject(), path: rutaDe(cat) }))
    .sort((a, b) => a.path.join(' > ').localeCompare(b.path.join(' > '), 'es'));

  const pagina = Math.max(1, parseInt(req.query.page, 10) || 1);
  const porPagina = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const total = conRuta.length;
  const inicio = (pagina - 1) * porPagina;

  res.json({
    categorias: conRuta.slice(inicio, inicio + porPagina),
    total,
    page: pagina,
    limit: porPagina,
    pages: Math.max(1, Math.ceil(total / porPagina) || 1),
  });
};

// Desactivar/activar categoría
exports.cambiarEstadoCategoria = async (req, res) => {
  const { id } = req.params;
  const { activa } = req.body;
  const cat = await Categoria.findByIdAndUpdate(id, { activa }, { new: true });
  if (!cat) return res.status(404).json({ error: 'No encontrada' });
  res.json(cat);
};

// ...existing code...

// Editar categoría
exports.editarCategoria = async (req, res) => {
  const { id } = req.params;
  const { nombre, padre } = req.body;
  const cat = await Categoria.findByIdAndUpdate(id, { nombre, padre }, { new: true });
  if (!cat) return res.status(404).json({ error: 'No encontrada' });
  res.json(cat);
};

// Eliminar categoría
exports.eliminarCategoria = async (req, res) => {
  const { id } = req.params;
  const cat = await Categoria.findByIdAndDelete(id);
  if (!cat) return res.status(404).json({ error: 'No encontrada' });
  res.json({ ok: true });
};